import { indexedDB, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchUsdUzsFromProxy } from '../../services/fxService';
import type { ExchangeRates, SavedCalculationRecord } from '../../types/cargo';
import { CargoDatabase } from '../cargoDb';
import {
  loadWorkspaceFromDexie,
  saveArchiveToDexie,
  saveCbmEntriesToDexie,
  saveRatesToDexie,
} from '../dexieWorkspaceRepo';
import {
  LEGACY_FX_CACHE_STORAGE_KEY,
  LEGACY_WORKSPACE_STORAGE_KEY,
  migrateLegacyLocalStorageToDexie,
  type LegacyStorageLike,
} from '../migration';
import { requestPersistentStorage } from '../storagePersistence';
import {
  calculateExponentialBackoffMs,
  enqueueOutboxMutation,
  getPendingOutboxItems,
  getUnresolvedConflictCount,
  getUnresolvedConflicts,
  getUnsyncedOutboxCount,
  markOutboxInFlight,
  markOutboxRetry,
  recordSyncConflict,
  removeOutboxItem,
  resolveConflictRecord,
} from '../syncQueue';

let dbName: string;
let db: CargoDatabase;
let seqCounter = 0;

function createMemoryLegacyStorage(initial: Record<string, string> = {}): LegacyStorageLike & {
  dump: () => Record<string, string>;
} {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key) => store.get(key) ?? null,
    removeItem: (key) => {
      store.delete(key);
    },
    dump: () => Object.fromEntries(store.entries()),
  };
}

beforeEach(async () => {
  seqCounter += 1;
  dbName = `cargo_stage5_test_${Date.now()}_${seqCounter}`;
  db = new CargoDatabase(dbName, { indexedDB, IDBKeyRange });
  await db.open();
});

afterEach(async () => {
  if (db.isOpen()) {
    db.close();
  }
  await new CargoDatabase(dbName, { indexedDB, IDBKeyRange }).delete();
});

describe('Stage 5: Dexie Schema, Migration, Outbox, Conflicts & Persistence', () => {
  it('создаёт все обязательные таблицы и индексы PRD в CargoDatabase', () => {
    const tableNames = db.tables.map((t) => t.name).sort();
    expect(tableNames).toEqual([
      'categories',
      'cbm_draft_items',
      'fx_cache',
      'products',
      'profiles',
      'shipment_expenses',
      'shipment_items',
      'shipment_revisions',
      'shipments',
      'suppliers',
      'sync_conflicts',
      'sync_outbox',
      'workspace_settings',
    ]);

    const shipmentsIndexes = db.table('shipments').schema.indexes.map((i) => i.name);
    expect(shipmentsIndexes).toContain('[user_id+status]');
    expect(shipmentsIndexes).toContain('[user_id+deleted_at]');

    const outboxIndexes = db.table('sync_outbox').schema.indexes.map((i) => i.name);
    expect(outboxIndexes).toContain('id');
    expect(outboxIndexes).toContain('status');
    expect(outboxIndexes).toContain('next_retry_at');
    expect(outboxIndexes).toContain('[entity_type+entity_id]');

    const conflictsIndexes = db.table('sync_conflicts').schema.indexes.map((i) => i.name);
    expect(conflictsIndexes).toContain('status');
    expect(conflictsIndexes).toContain('[entity_type+entity_id]');

    const cbmDraftIndexes = db.table('cbm_draft_items').schema.indexes.map((i) => i.name);
    expect(cbmDraftIndexes).toContain('createdAt');
  });

  it('выполняет безопасную миграцию localStorage -> Dexie и удаляет старые ключи только после проверки', async () => {
    const legacyWorkspace = {
      rates: {
        cnyPerUsd: 7.25,
        cnyUsdUpdatedAt: '2026-12-14T10:00:00.000Z',
        uzsPerUsd: 12850,
        usdUzsSource: 'cbu',
        usdUzsFetchedAt: '2026-12-14T10:01:00.000Z',
        usdUzsSourceDate: '14.12.2026',
        usdUzsIsStale: false,
        lastManualUsdUzs: 12900,
        updatedAt: '2026-12-14T10:01:00.000Z',
      },
      cbmEntries: [
        {
          id: 'cbm-1',
          name: 'Коробка А',
          lengthCm: 50,
          widthCm: 40,
          heightCm: 30,
          boxCount: 10,
          unitsPerBox: 20,
          createdAt: '2026-12-14T09:00:00.000Z',
        },
      ],
      archive: [
        {
          id: 'arch-1',
          title: 'Поставка №1',
          createdAt: '2026-12-14T12:00:00.000Z',
          updatedAt: '2026-12-14T12:00:00.000Z',
          totalCbm: 0.6,
          baseCurrency: 'USD',
          totalAmountUsd: 300,
          totalAmountUzs: 3855000,
        },
      ],
    };

    const legacyFxCache = {
      cbu: {
        source: 'cbu',
        indicative: false,
        rate: 12850,
        sourceDate: '14.12.2026',
        fetchedAt: '2026-12-14T10:01:00.000Z',
        stale: false,
      },
      market: {
        source: 'market',
        indicative: true,
        rate: 12910,
        sourceDate: '14 Dec 2026',
        fetchedAt: '2026-12-14T10:02:00.000Z',
        stale: false,
        disclaimer: 'Индикативный курс',
      },
    };

    const storage = createMemoryLegacyStorage({
      [LEGACY_WORKSPACE_STORAGE_KEY]: JSON.stringify(legacyWorkspace),
      [LEGACY_FX_CACHE_STORAGE_KEY]: JSON.stringify(legacyFxCache),
    });

    const result = await migrateLegacyLocalStorageToDexie({ db, storage });
    expect(result.status).toBe('migrated');
    expect(result.legacyCleared).toBe(true);
    expect(result.migratedCbmCount).toBe(1);
    expect(result.migratedArchiveCount).toBe(1);
    expect(result.migratedFxSources).toEqual(['cbu', 'market']);

    // Старые ключи очищены только после проверки
    expect(storage.dump()).toEqual({});

    const loadedRates = await db.workspace_settings.get('exchange_rates');
    expect(loadedRates?.key).toBe('exchange_rates');
    if (loadedRates?.key === 'exchange_rates') {
      expect(loadedRates.value.cnyPerUsd).toBe(7.25);
      expect(loadedRates.value.lastManualUsdUzs).toBe(12900);
    }

    const loadedCbm = await db.cbm_draft_items.toArray();
    expect(loadedCbm).toHaveLength(1);
    expect(loadedCbm[0].id).toBe('cbm-1');

    const loadedCbu = await db.fx_cache.get('cbu');
    const loadedMarket = await db.fx_cache.get('market');
    expect(loadedCbu?.rate).toBe(12850);
    expect(loadedMarket?.rate).toBe(12910);

    // Повторный запуск идемпотентен
    const secondRun = await migrateLegacyLocalStorageToDexie({ db, storage });
    expect(secondRun.status).toBe('already_migrated');
    expect(secondRun.legacyCleared).toBe(false);
  });

  it('НЕ удаляет данные localStorage при ошибке записи или проверки миграции', async () => {
    const legacyWorkspace = {
      rates: {
        cnyPerUsd: 7.2,
        uzsPerUsd: 12800,
        usdUzsSource: 'manual',
        lastManualUsdUzs: 12800,
      },
      cbmEntries: [],
      archive: [],
    };

    const rawPayload = JSON.stringify(legacyWorkspace);
    const storage = createMemoryLegacyStorage({
      [LEGACY_WORKSPACE_STORAGE_KEY]: rawPayload,
    });

    const txSpy = vi
      .spyOn(db, 'transaction')
      .mockRejectedValueOnce(new Error('QuotaExceededError'));

    const result = await migrateLegacyLocalStorageToDexie({ db, storage });
    txSpy.mockRestore();

    expect(result.status).toBe('verification_failed');
    expect(result.legacyCleared).toBe(false);
    expect(result.error).toContain('QuotaExceededError');
    expect(storage.getItem(LEGACY_WORKSPACE_STORAGE_KEY)).toBe(rawPayload);
  });

  it('останавливает миграцию при повреждённом JSON, не ставит маркер и сохраняет localStorage', async () => {
    const brokenWorkspaceStorage = createMemoryLegacyStorage({
      [LEGACY_WORKSPACE_STORAGE_KEY]: '{broken-json',
    });

    const brokenWorkspaceRes = await migrateLegacyLocalStorageToDexie({
      db,
      storage: brokenWorkspaceStorage,
    });
    expect(brokenWorkspaceRes.status).toBe('verification_failed');
    expect(brokenWorkspaceRes.legacyCleared).toBe(false);
    expect(brokenWorkspaceStorage.getItem(LEGACY_WORKSPACE_STORAGE_KEY)).toBe('{broken-json');
    expect(await db.workspace_settings.get('migration_v1')).toBeUndefined();

    const brokenFxStorage = createMemoryLegacyStorage({
      [LEGACY_FX_CACHE_STORAGE_KEY]: '{bad-fx-json',
    });
    const brokenFxRes = await migrateLegacyLocalStorageToDexie({
      db,
      storage: brokenFxStorage,
    });
    expect(brokenFxRes.status).toBe('verification_failed');
    expect(brokenFxRes.legacyCleared).toBe(false);
    expect(brokenFxStorage.getItem(LEGACY_FX_CACHE_STORAGE_KEY)).toBe('{bad-fx-json');
    expect(await db.workspace_settings.get('migration_v1')).toBeUndefined();
  });

  it('сохраняет рабочие данные и fx_cache между перезагрузками и работает в офлайн-режиме', async () => {
    const savedRates: ExchangeRates = {
      cnyPerUsd: 7.18,
      cnyUsdUpdatedAt: '2026-12-15T08:00:00.000Z',
      uzsPerUsd: 12870,
      usdUzsSource: 'cbu',
      usdUzsFetchedAt: '2026-12-15T08:01:00.000Z',
      usdUzsSourceDate: '15.12.2026',
      usdUzsIsStale: false,
      lastManualUsdUzs: 12950,
      updatedAt: '2026-12-15T08:01:00.000Z',
    };

    const savedArchive: SavedCalculationRecord[] = [
      {
        id: 'calc-reload-1',
        title: 'Контейнер Декабрь',
        createdAt: '2026-12-15T08:05:00.000Z',
        updatedAt: '2026-12-15T08:05:00.000Z',
        totalCbm: 1.25,
        baseCurrency: 'USD',
        totalAmountUsd: 625,
        totalAmountUzs: 8043750,
      },
    ];

    await saveRatesToDexie(savedRates, db);
    await saveCbmEntriesToDexie(
      [
        {
          id: 'cbm-reload-1',
          name: 'Короб 1',
          lengthCm: 50,
          widthCm: 50,
          heightCm: 50,
          boxCount: 10,
          unitsPerBox: 12,
          createdAt: '2026-12-15T08:02:00.000Z',
        },
      ],
      db
    );
    await saveArchiveToDexie(savedArchive, db);

    await fetchUsdUzsFromProxy('cbu', {
      db,
      fetchImpl: vi.fn(async () =>
        new Response(
          JSON.stringify({
            source: 'cbu',
            indicative: false,
            pair: 'USD/UZS',
            rate: 12870,
            sourceDate: '15.12.2026',
            fetchedAt: '2026-12-15T08:01:00.000Z',
            cached: false,
            stale: false,
          }),
          { status: 200 }
        )
      ) as unknown as typeof fetch,
    });

    // Имитация перезагрузки страницы: закрываем первый экземпляр и открываем новый по тому же имени БД
    db.close();
    const reopenedDb = new CargoDatabase(dbName, { indexedDB, IDBKeyRange });
    await reopenedDb.open();

    try {
      const workspaceAfterReload = await loadWorkspaceFromDexie(reopenedDb);
      expect(workspaceAfterReload.rates.cnyPerUsd).toBe(7.18);
      expect(workspaceAfterReload.rates.lastManualUsdUzs).toBe(12950);
      expect(workspaceAfterReload.cbmEntries).toHaveLength(1);
      expect(workspaceAfterReload.cbmEntries[0].boxCount).toBe(10);
      expect(workspaceAfterReload.cbmEntries[0].unitsPerBox).toBe(12);
      expect(workspaceAfterReload.archive).toHaveLength(1);
      expect(workspaceAfterReload.archive[0].title).toBe('Контейнер Декабрь');

      // Офлайн-запрос после перезагрузки должен вернуть кэш IndexedDB со stale: true
      const offlineFx = await fetchUsdUzsFromProxy('cbu', {
        db: reopenedDb,
        fetchImpl: vi.fn(async () => {
          throw new Error('Network offline');
        }) as unknown as typeof fetch,
      });

      expect(offlineFx.ok).toBe(true);
      if (offlineFx.ok) {
        expect(offlineFx.fromClientCache).toBe(true);
        expect(offlineFx.data.stale).toBe(true);
        expect(offlineFx.data.rate).toBe(12870);
      }
    } finally {
      reopenedDb.close();
    }
  });

  it('поддерживает очередь sync_outbox с объединением записей и экспоненциальным backoff', async () => {
    const t0 = new Date('2026-12-15T10:00:00.000Z');
    const first = await enqueueOutboxMutation(
      {
        userId: 'user-1',
        entityType: 'shipment',
        entityId: 'ship-1',
        operation: 'upsert',
        baseVersion: 1,
        payload: { title: 'Черновик 1' },
        now: t0,
      },
      db
    );
    expect(first.seq).toBeDefined();

    // Повторная мутация той же сущности (pending) должна обновиться без дублирования в очереди
    const coalesced = await enqueueOutboxMutation(
      {
        userId: 'user-1',
        entityType: 'shipment',
        entityId: 'ship-1',
        operation: 'upsert',
        baseVersion: 1,
        payload: { title: 'Черновик 2' },
        now: new Date('2026-12-15T10:00:10.000Z'),
      },
      db
    );

    expect(coalesced.seq).toBe(first.seq);
    expect(JSON.parse(coalesced.payload_json)).toEqual({ title: 'Черновик 2' });
    expect(await getUnsyncedOutboxCount(db)).toBe(1);

    await markOutboxInFlight(coalesced.seq!, db);
    const retryTime = new Date('2026-12-15T10:00:20.000Z');
    const retried = await markOutboxRetry(
      coalesced.seq!,
      '503 Service Unavailable',
      { now: retryTime, baseDelayMs: 2000, maxDelayMs: 300_000 },
      db
    );

    expect(retried?.status).toBe('failed');
    expect(retried?.retry_count).toBe(1);
    expect(calculateExponentialBackoffMs(1, 2000)).toBe(2000);
    expect(calculateExponentialBackoffMs(3, 2000)).toBe(8000);

    // Пока next_retry_at не наступил, элемент не выдаётся
    const notReadyYet = await getPendingOutboxItems(new Date('2026-12-15T10:00:21.000Z'), db);
    expect(notReadyYet).toHaveLength(0);

    // После наступления next_retry_at элемент готов к отправке
    const ready = await getPendingOutboxItems(new Date('2026-12-15T10:00:23.000Z'), db);
    expect(ready).toHaveLength(1);

    await removeOutboxItem(coalesced.seq!, db);
    expect(await getUnsyncedOutboxCount(db)).toBe(0);
  });

  it('запрещает пустой userId в enqueueOutboxMutation и recordSyncConflict', async () => {
    await expect(
      enqueueOutboxMutation(
        {
          userId: '   ',
          entityType: 'shipment',
          entityId: 'ship-empty-user',
          operation: 'upsert',
          baseVersion: 1,
          payload: { title: 'Test' },
        },
        db
      )
    ).rejects.toThrow('userId');

    await expect(
      recordSyncConflict(
        {
          userId: '',
          entityType: 'shipment',
          entityId: 'ship-empty-user',
          localVersion: 1,
          serverVersion: 2,
          localPayload: {},
          serverPayload: {},
        },
        db
      )
    ).rejects.toThrow('userId');

    expect(await getUnsyncedOutboxCount(db)).toBe(0);
    expect(await getUnresolvedConflictCount(db)).toBe(0);
  });

  it('сохраняет и транзакционно разрешает конфликты по стратегиям take_local и take_server', async () => {
    // 1. Стратегия take_local: возвращает мутацию sync_outbox обратно в pending
    const outboxLocal = await enqueueOutboxMutation(
      {
        userId: 'user-1',
        entityType: 'product',
        entityId: 'prod-1',
        operation: 'upsert',
        baseVersion: 2,
        payload: { name: 'Товар локальный' },
      },
      db
    );

    const conflictLocal = await recordSyncConflict(
      {
        userId: 'user-1',
        entityType: 'product',
        entityId: 'prod-1',
        localVersion: 2,
        serverVersion: 3,
        localPayload: { name: 'Товар локальный' },
        serverPayload: { name: 'Товар серверный' },
        outboxSeq: outboxLocal.seq,
      },
      db
    );

    expect(conflictLocal.status).toBe('unresolved');
    expect(await getUnresolvedConflictCount(db)).toBe(1);
    expect((await db.sync_outbox.get(outboxLocal.seq!))?.status).toBe('conflict');
    expect((await getUnresolvedConflicts(db))).toHaveLength(1);

    const resolvedLocal = await resolveConflictRecord(conflictLocal.id, 'take_local', db);
    expect(resolvedLocal?.status).toBe('resolved');
    expect(resolvedLocal?.resolution_choice).toBe('take_local');
    expect(await getUnresolvedConflictCount(db)).toBe(0);

    const outboxAfterTakeLocal = await db.sync_outbox.get(outboxLocal.seq!);
    expect(outboxAfterTakeLocal?.status).toBe('pending');
    expect(outboxAfterTakeLocal?.retry_count).toBe(0);
    const pendingAfterTakeLocal = await getPendingOutboxItems(new Date('2099-01-01T00:00:00.000Z'), db);
    expect(pendingAfterTakeLocal.map((i) => i.seq)).toContain(outboxLocal.seq);

    // Очищаем первую тестовую запись
    await removeOutboxItem(outboxLocal.seq!, db);

    // 2. Стратегия take_server: удаляет конфликтующую локальную мутацию из sync_outbox
    const outboxServer = await enqueueOutboxMutation(
      {
        userId: 'user-1',
        entityType: 'shipment',
        entityId: 'ship-conflict-server',
        operation: 'upsert',
        baseVersion: 4,
        payload: { title: 'Локальная версия' },
      },
      db
    );

    const conflictServer = await recordSyncConflict(
      {
        userId: 'user-1',
        entityType: 'shipment',
        entityId: 'ship-conflict-server',
        localVersion: 4,
        serverVersion: 5,
        localPayload: { title: 'Локальная версия' },
        serverPayload: { title: 'Серверная версия' },
        outboxSeq: outboxServer.seq,
      },
      db
    );

    const resolvedServer = await resolveConflictRecord(conflictServer.id, 'take_server', db);
    expect(resolvedServer?.status).toBe('resolved');
    expect(resolvedServer?.resolution_choice).toBe('take_server');
    expect(await db.sync_outbox.get(outboxServer.seq!)).toBeUndefined();
    expect(await getUnsyncedOutboxCount(db)).toBe(0);
  });

  it('корректно обрабатывает navigator.storage.persist() при согласии, отказе, отсутствии поддержки и ошибке', async () => {
    const granted = await requestPersistentStorage({
      persisted: async () => false,
      persist: async () => true,
      estimate: async () => ({ usage: 1024, quota: 1048576 }),
    } as unknown as StorageManager);
    expect(granted.status).toBe('granted');
    expect(granted.persisted).toBe(true);
    expect(granted.usageBytes).toBe(1024);

    const denied = await requestPersistentStorage({
      persisted: async () => false,
      persist: async () => false,
      estimate: async () => ({ usage: 512, quota: 1048576 }),
    } as unknown as StorageManager);
    expect(denied.status).toBe('denied');
    expect(denied.persisted).toBe(false);

    const unsupportedNoManager = await requestPersistentStorage(undefined);
    expect(unsupportedNoManager.status).toBe('unsupported');
    expect(unsupportedNoManager.persisted).toBe(false);

    const unsupportedNoMethods = await requestPersistentStorage({
      estimate: async () => ({ usage: 256, quota: 1024 }),
    } as unknown as StorageManager);
    expect(unsupportedNoMethods.status).toBe('unsupported');
    expect(unsupportedNoMethods.persisted).toBe(false);

    const unsupportedNoPersist = await requestPersistentStorage({
      persisted: async () => false,
      estimate: async () => ({ usage: 256, quota: 1024 }),
    } as unknown as StorageManager);
    expect(unsupportedNoPersist.status).toBe('unsupported');
    expect(unsupportedNoPersist.persisted).toBe(false);

    const errorCase = await requestPersistentStorage({
      persisted: async () => {
        throw new Error('SecurityError');
      },
    } as unknown as StorageManager);
    expect(errorCase.status).toBe('error');
    expect(errorCase.persisted).toBe(false);
  });
});
