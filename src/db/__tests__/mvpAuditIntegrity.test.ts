import { indexedDB, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CargoDatabase } from '../cargoDb';
import { upsertCategory, upsertProduct, upsertSupplier } from '../catalogRepo';
import {
  loadWorkspaceFromDexie,
  saveCbmEntriesToDexie,
  saveRatesToDexie,
  softDeleteShipmentFromArchive,
} from '../dexieWorkspaceRepo';
import { safeLogoutLocalSession, switchLocalProfile } from '../localProfile';
import { getShipmentDetails, listShipmentRevisions, upsertShipment } from '../shipmentsRepo';
import {
  enqueueOutboxMutation,
  getPendingOutboxItems,
  getUnresolvedConflicts,
  recordSyncConflict,
  resolveConflictRecord,
} from '../syncQueue';
import { LEGACY_WORKSPACE_STORAGE_KEY, type LegacyStorageLike } from '../migration';
import { CalcDecimal } from '../../core/calculator';
import { filterArchiveRecords, resolveArchiveRecordStatus } from '../../components/ArchiveView';
import { calculateCrossRateCnyToUzs } from '../../components/CurrencyRatesView';
import { resolveRevisionSavedAt } from '../../components/ShipmentDetailView';
import { loadShipmentEditorDraft, saveShipmentEditorDraft } from '../../utils/shipmentHelpers';

let dbName: string;
let db: CargoDatabase;
let seq = 0;

beforeEach(async () => {
  seq += 1;
  dbName = `cargo_stage6_6_audit_${Date.now()}_${seq}`;
  db = new CargoDatabase(dbName, { indexedDB, IDBKeyRange });
  await db.open();
});

afterEach(async () => {
  if (db.isOpen()) {
    db.close();
  }
  await new CargoDatabase(dbName, { indexedDB, IDBKeyRange }).delete();
});

describe('Подэтап 6.6: Аудит безопасности, изоляции профилей и целостности данных', () => {
  it('обеспечивает безопасный logout и переключение локальных профилей без утечки курсов, поставок и CBM', async () => {
    const profileA = await switchLocalProfile('local-profile-a', { email: 'a@local.test' }, db);
    await saveRatesToDexie(
      {
        cnyPerUsd: 7.25,
        cnyUsdUpdatedAt: '2026-12-15T09:00:00.000Z',
        uzsPerUsd: 12350,
        usdUzsSource: 'manual',
        usdUzsFetchedAt: '2026-12-15T09:00:00.000Z',
        usdUzsSourceDate: null,
        usdUzsIsStale: false,
        lastManualUsdUzs: 12350,
        updatedAt: '2026-12-15T09:00:00.000Z',
      },
      db,
      profileA.id
    );
    await saveCbmEntriesToDexie(
      [
        {
          id: 'cbm-a-1',
          name: 'Коробка профиля A',
          lengthCm: 50,
          widthCm: 40,
          heightCm: 40,
          boxCount: 2,
          unitsPerBox: 10,
          createdAt: '2026-12-15T09:00:00.000Z',
        },
      ],
      db,
      profileA.id
    );

    await safeLogoutLocalSession(db);
    expect(await db.workspace_settings.get('active_user_id')).toBeUndefined();
    expect(await db.workspace_settings.get('exchange_rates')).toBeUndefined();

    // Переключаемся на профиль B — данные и курсы A не должны утекать в B
    await switchLocalProfile('local-profile-b', { email: 'b@local.test' }, db);
    const wsB = await loadWorkspaceFromDexie(db);
    expect(wsB.userId).toBe('local-profile-b');
    expect(wsB.rates.cnyPerUsd).toBeNull();
    expect(wsB.rates.uzsPerUsd).toBeNull();
    expect(wsB.cbmEntries).toHaveLength(0);

    // Возвращаемся в профиль A — его курсы и CBM полностью сохранились
    await switchLocalProfile('local-profile-a', {}, db);
    const wsA = await loadWorkspaceFromDexie(db);
    expect(wsA.userId).toBe('local-profile-a');
    expect(wsA.rates.cnyPerUsd).toBe(7.25);
    expect(wsA.rates.uzsPerUsd).toBe(12350);
    expect(wsA.cbmEntries).toHaveLength(1);
  });

  it('запрещает привязку чужой категории или чужого поставщика при создании товара', async () => {
    const catA = await upsertCategory('user-a', { name: 'Категория A' }, db);
    const supA = await upsertSupplier('user-a', { name: 'Поставщик A' }, db);

    await expect(
      upsertProduct(
        'user-b',
        {
          name: 'Чужой товар',
          categoryId: catA.id,
          defaultUnitsPerBox: 10,
          defaultBoxCbm: '0.05',
        },
        db
      )
    ).rejects.toThrow(/Нет доступа к категории другого пользователя/i);

    await expect(
      upsertProduct(
        'user-b',
        {
          name: 'Чужой товар 2',
          defaultSupplierId: supA.id,
          defaultUnitsPerBox: 10,
          defaultBoxCbm: '0.05',
        },
        db
      )
    ).rejects.toThrow(/Нет доступа к поставщику другого пользователя/i);
  });

  it('при удалении из архива мягко удаляет поставку вместе с позициями и расходами, сохраняя исторические ревизии', async () => {
    const userId = 'user-archive-del';
    const saved = await upsertShipment(
      userId,
      {
        title: 'Поставка на удаление',
        shipmentDate: '2026-12-15',
        status: 'saved',
        cargoRatePerCbm: '120',
        cnyUsdRate: '7.25',
        cnyUsdUpdatedAt: '2026-12-15T10:00:00.000Z',
        usdUzsRate: '12200',
        usdUzsSource: 'cbu',
        usdUzsFetchedAt: '2026-12-15T10:00:00.000Z',
        items: [
          {
            productName: 'Товар X',
            boxesCount: 5,
            unitsPerBox: 10,
            boxCbm: '0.05',
            unitPriceCny: '40',
          },
        ],
        expenses: [{ title: 'Доставка', amount: '50', currency: 'USD' }],
      },
      db
    );

    const deleted = await softDeleteShipmentFromArchive(saved.shipment.id, db, userId);
    expect(deleted).toBe(true);

    // Поставка скрыта из активного чтения
    expect(await getShipmentDetails(userId, saved.shipment.id, { db })).toBeNull();

    // Все дочерние позиции и расходы также мягко удалены (нет сирот)
    const activeItems = await db.shipment_items
      .where('shipment_id')
      .equals(saved.shipment.id)
      .filter((r) => r.deleted_at === null)
      .toArray();
    const activeExpenses = await db.shipment_expenses
      .where('shipment_id')
      .equals(saved.shipment.id)
      .filter((r) => r.deleted_at === null)
      .toArray();
    expect(activeItems).toHaveLength(0);
    expect(activeExpenses).toHaveLength(0);

    // Исторические ревизии НЕ удалены и полностью сохранены
    const revisions = await listShipmentRevisions(userId, saved.shipment.id, { db });
    expect(revisions).toHaveLength(1);
    expect(revisions[0].snapshot_json).toContain('Поставка на удаление');
  });

  it('изолирует sync_outbox и sync_conflicts по user_id при совпадающих entity_id', async () => {
    await enqueueOutboxMutation(
      {
        userId: 'user-a',
        entityType: 'category',
        entityId: 'shared-id-1',
        operation: 'upsert',
        baseVersion: 0,
        payload: { name: 'A' },
      },
      db
    );
    await enqueueOutboxMutation(
      {
        userId: 'user-b',
        entityType: 'category',
        entityId: 'shared-id-1',
        operation: 'upsert',
        baseVersion: 0,
        payload: { name: 'B' },
      },
      db
    );

    const pendingA = await getPendingOutboxItems(new Date(), db, 'user-a');
    const pendingB = await getPendingOutboxItems(new Date(), db, 'user-b');
    expect(pendingA).toHaveLength(1);
    expect(pendingB).toHaveLength(1);

    const conflictA = await recordSyncConflict(
      {
        userId: 'user-a',
        entityType: 'category',
        entityId: 'shared-id-1',
        localVersion: 2,
        serverVersion: 2,
        localPayload: { name: 'A-local' },
        serverPayload: { name: 'A-server' },
        outboxSeq: pendingA[0].seq,
      },
      db
    );

    expect(await getUnresolvedConflicts(db, 'user-a')).toHaveLength(1);
    expect(await getUnresolvedConflicts(db, 'user-b')).toHaveLength(0);

    // Пользователь B не может разрешить конфликт пользователя A
    expect(await resolveConflictRecord(conflictA.id, 'take_server', db, 'user-b')).toBeNull();
    expect(await resolveConflictRecord(conflictA.id, 'take_server', db, 'user-a')).not.toBeNull();
  });

  it('при удалении поставки из архива очищает привязанный shipment_editor_draft, не затрагивая чужие и другие черновики', async () => {
    const userA = 'user-draft-cleanup-a';
    const userB = 'user-draft-cleanup-b';

    const shipmentA1 = await upsertShipment(
      userA,
      {
        title: 'Поставка A1',
        shipmentDate: '2026-12-15',
        status: 'saved',
        cargoRatePerCbm: '120',
        cnyUsdRate: '7.25',
        cnyUsdUpdatedAt: '2026-12-15T10:00:00.000Z',
        usdUzsRate: '12200',
        usdUzsSource: 'manual',
        usdUzsFetchedAt: '2026-12-15T10:00:00.000Z',
        items: [
          {
            productName: 'Товар A1',
            boxesCount: 2,
            unitsPerBox: 10,
            boxCbm: '0.05',
            unitPriceCny: '50',
          },
        ],
        expenses: [],
      },
      db
    );

    const shipmentA2 = await upsertShipment(
      userA,
      {
        title: 'Поставка A2',
        shipmentDate: '2026-12-15',
        status: 'saved',
        cargoRatePerCbm: '120',
        cnyUsdRate: '7.25',
        cnyUsdUpdatedAt: '2026-12-15T10:00:00.000Z',
        usdUzsRate: '12200',
        usdUzsSource: 'manual',
        usdUzsFetchedAt: '2026-12-15T10:00:00.000Z',
        items: [
          {
            productName: 'Товар A2',
            boxesCount: 3,
            unitsPerBox: 10,
            boxCbm: '0.05',
            unitPriceCny: '60',
          },
        ],
        expenses: [],
      },
      db
    );

    // Сохраняем черновик для A на shipmentA1 и черновик для B на его поставку
    await saveShipmentEditorDraft(
      userA,
      {
        userId: userA,
        shipmentId: shipmentA1.shipment.id,
        originalStatus: 'saved',
        originalVersion: 1,
        title: 'Редактирование A1',
        shipmentDate: '2026-12-15',
        cargoRateRaw: '120',
        cnyUsdRateRaw: '7.25',
        cnyUsdUpdatedAt: null,
        usdUzsRateRaw: '12200',
        usdUzsSource: 'manual',
        usdUzsFetchedAt: null,
        usdUzsSourceDate: null,
        notes: '',
        items: [],
        expenses: [],
        savedAt: '2026-12-15T10:05:00.000Z',
      },
      db
    );
    await saveShipmentEditorDraft(
      userB,
      {
        userId: userB,
        shipmentId: shipmentA1.shipment.id,
        originalStatus: 'saved',
        originalVersion: 1,
        title: 'Чужой черновик B',
        shipmentDate: '2026-12-15',
        cargoRateRaw: '120',
        cnyUsdRateRaw: '7.25',
        cnyUsdUpdatedAt: null,
        usdUzsRateRaw: '12200',
        usdUzsSource: 'manual',
        usdUzsFetchedAt: null,
        usdUzsSourceDate: null,
        notes: '',
        items: [],
        expenses: [],
        savedAt: '2026-12-15T10:05:00.000Z',
      },
      db
    );

    // Удаление shipmentA2 не должно затронуть черновик shipmentA1
    expect(await softDeleteShipmentFromArchive(shipmentA2.shipment.id, db, userA)).toBe(true);
    expect((await loadShipmentEditorDraft(userA, db))?.shipmentId).toBe(shipmentA1.shipment.id);

    // Удаление shipmentA1 из архива должно очистить черновик userA, но не трогать userB
    expect(await softDeleteShipmentFromArchive(shipmentA1.shipment.id, db, userA)).toBe(true);
    expect(await loadShipmentEditorDraft(userA, db)).toBeNull();
    expect((await loadShipmentEditorDraft(userB, db))?.title).toBe('Чужой черновик B');
  });
});

describe('Этап 7: Фикс-пакет аудита MVP v1.0', () => {
  it('разделяет сохранённые поставки и незаполненные черновики в архиве без потери данных', async () => {
    const profile = await switchLocalProfile('user-stage7-archive', {}, db);

    const saved = await upsertShipment(
      profile.id,
      {
        title: 'Сохранённая поставка #1',
        shipmentDate: '2026-12-15',
        status: 'saved',
        cargoRatePerCbm: '120',
        cnyUsdRate: '7.25',
        cnyUsdUpdatedAt: '2026-12-15T10:00:00.000Z',
        usdUzsRate: '12200',
        usdUzsSource: 'manual',
        usdUzsFetchedAt: '2026-12-15T10:00:00.000Z',
        items: [
          {
            productName: 'Товар 1',
            boxesCount: 4,
            unitsPerBox: 10,
            boxCbm: '0.05',
            unitPriceCny: '50',
          },
        ],
        expenses: [],
      },
      db
    );

    const draft = await upsertShipment(
      profile.id,
      {
        title: '',
        shipmentDate: '2026-12-15',
        status: 'draft',
        cargoRatePerCbm: '0',
        cnyUsdRate: null,
        cnyUsdUpdatedAt: null,
        usdUzsRate: null,
        usdUzsSource: 'manual',
        usdUzsFetchedAt: null,
        items: [],
        expenses: [],
      },
      db
    );

    const workspace = await loadWorkspaceFromDexie(db, { legacyStorage: null });
    expect(workspace.archive).toHaveLength(2);

    const savedOnly = filterArchiveRecords(workspace.archive, 'saved', '');
    const draftsOnly = filterArchiveRecords(workspace.archive, 'draft', '');

    expect(savedOnly).toHaveLength(1);
    expect(savedOnly[0].id).toBe(saved.shipment.id);
    expect(resolveArchiveRecordStatus(savedOnly[0])).toBe('saved');
    expect(savedOnly[0].totalAmountUsd).not.toBeNull();
    expect(savedOnly[0].totalAmountUzs).not.toBeNull();

    expect(draftsOnly).toHaveLength(1);
    expect(draftsOnly[0].id).toBe(draft.shipment.id);
    expect(resolveArchiveRecordStatus(draftsOnly[0])).toBe('draft');
    expect(draftsOnly[0].title).toBe('Черновик без названия');
    expect(draftsOnly[0].totalAmountUsd).toBeNull();
    expect(draftsOnly[0].totalAmountUzs).toBeNull();
  });

  it('возвращает предупреждение при verification_failed миграции и не удаляет исходный localStorage', async () => {
    const store = new Map<string, string>([
      [LEGACY_WORKSPACE_STORAGE_KEY, '{corrupted-json-must-not-be-deleted'],
    ]);
    const mockLegacyStorage: LegacyStorageLike = {
      getItem: (key) => store.get(key) ?? null,
      removeItem: (key) => {
        store.delete(key);
      },
    };

    const workspace = await loadWorkspaceFromDexie(db, { legacyStorage: mockLegacyStorage });

    expect(workspace.migrationWarning).toBeTruthy();
    expect(workspace.migrationWarning).toMatch(/Повреждённый JSON|не удалялись|сохранены/i);
    // Исходные данные в localStorage сохранены без изменений
    expect(store.get(LEGACY_WORKSPACE_STORAGE_KEY)).toBe('{corrupted-json-must-not-be-deleted');
    // Флаг успешной миграции не выставлен
    expect(await db.workspace_settings.get('migration_v1')).toBeUndefined();
  });

  it('использует snapshot.savedAt || row.created_at для отображения даты исторических ревизий', () => {
    expect(
      resolveRevisionSavedAt(
        { savedAt: '2026-12-15T11:30:00.000Z' },
        { created_at: '2026-12-15T11:31:00.000Z' }
      )
    ).toBe('2026-12-15T11:30:00.000Z');

    // Для мигрированных записей legacy_archive_v1 без savedAt используется row.created_at
    expect(
      resolveRevisionSavedAt(
        { savedAt: undefined },
        { created_at: '2026-11-20T08:15:00.000Z' }
      )
    ).toBe('2026-11-20T08:15:00.000Z');

    expect(
      resolveRevisionSavedAt({ savedAt: '' }, { created_at: '2026-11-20T08:15:00.000Z' })
    ).toBe('2026-11-20T08:15:00.000Z');
  });

  it('рассчитывает кросс-курс 1 CNY -> UZS через CalcDecimal без ошибок двоичного деления', () => {
    // В обычном JS 0.6 / 0.2 === 2.9999999999999996; через CalcDecimal — ровно 3
    expect(calculateCrossRateCnyToUzs(0.2, 0.6)).toBe(3);

    // Реальный рабочий курс
    expect(calculateCrossRateCnyToUzs(7.25, 12200)).toBe(
      new CalcDecimal(12200).div(7.25).toNumber()
    );

    // Невалидные или отсутствующие курсы возвращают null
    expect(calculateCrossRateCnyToUzs(null, 12200)).toBeNull();
    expect(calculateCrossRateCnyToUzs(7.25, null)).toBeNull();
    expect(calculateCrossRateCnyToUzs(0, 12200)).toBeNull();
    expect(calculateCrossRateCnyToUzs(-7.25, 12200)).toBeNull();
    expect(calculateCrossRateCnyToUzs(7.25, Number.NaN)).toBeNull();
  });
});
