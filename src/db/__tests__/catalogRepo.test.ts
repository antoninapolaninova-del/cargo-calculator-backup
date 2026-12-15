import Dexie from 'dexie';
import { indexedDB, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  CargoDatabase,
  DEFAULT_LOCAL_USER_ID,
} from '../cargoDb';
import {
  getCategoryById,
  getProductById,
  getSupplierById,
  listCategories,
  listProducts,
  listSuppliers,
  softDeleteCategory,
  softDeleteProduct,
  softDeleteSupplier,
  upsertCategory,
  upsertProduct,
  upsertSupplier,
} from '../catalogRepo';
import {
  loadWorkspaceFromDexie,
  migrateLegacyArchiveToShipments,
  saveArchiveToDexie,
  saveCbmEntriesToDexie,
  saveRatesToDexie,
  softDeleteShipmentFromArchive,
} from '../dexieWorkspaceRepo';
import { ensureLocalProfile, getActiveUserId } from '../localProfile';

let dbName: string;
let db: CargoDatabase;
let testSeq = 0;

beforeEach(async () => {
  testSeq += 1;
  dbName = `cargo_stage6_1_test_${Date.now()}_${testSeq}`;
  db = new CargoDatabase(dbName, { indexedDB, IDBKeyRange });
  await db.open();
});

afterEach(async () => {
  if (db.isOpen()) {
    db.close();
  }
  await new CargoDatabase(dbName, { indexedDB, IDBKeyRange }).delete();
});

describe('Подэтап 6.1: Локальный профиль, миграция Dexie v3, перенос архива и CRUD справочников', () => {
  it('инициализирует локальный профиль и проставляет user_id во всех пользовательских записях', async () => {
    const profile = await ensureLocalProfile(db);
    expect(profile.id).toBe(DEFAULT_LOCAL_USER_ID);
    expect(await getActiveUserId(db)).toBe(DEFAULT_LOCAL_USER_ID);

    await saveRatesToDexie(
      {
        cnyPerUsd: 7.25,
        cnyUsdUpdatedAt: '2026-12-15T10:00:00.000Z',
        uzsPerUsd: 12850,
        usdUzsSource: 'manual',
        usdUzsFetchedAt: '2026-12-15T10:00:00.000Z',
        usdUzsSourceDate: null,
        usdUzsIsStale: false,
        lastManualUsdUzs: 12850,
        updatedAt: '2026-12-15T10:00:00.000Z',
      },
      db
    );

    const updatedProfile = await db.profiles.get(DEFAULT_LOCAL_USER_ID);
    expect(updatedProfile?.last_manual_cny_usd).toBe(7.25);
    expect(updatedProfile?.last_manual_usd_uzs).toBe(12850);

    await saveCbmEntriesToDexie(
      [
        {
          id: 'cbm-user-check',
          name: 'Коробка 1',
          lengthCm: 40,
          widthCm: 30,
          heightCm: 20,
          boxCount: 5,
          unitsPerBox: 10,
          createdAt: '2026-12-15T10:05:00.000Z',
        },
      ],
      db
    );

    const storedCbm = await db.cbm_draft_items.get('cbm-user-check');
    expect(storedCbm?.user_id).toBe(DEFAULT_LOCAL_USER_ID);
    expect(storedCbm?.userId).toBe(DEFAULT_LOCAL_USER_ID);
  });

  it('выполняет неразрушающую миграцию Dexie v2 -> v3 и заполняет user_id у старых cbm_draft_items', async () => {
    const v2DbName = `cargo_v2_upgrade_${Date.now()}_${testSeq}`;
    const v2Db = new Dexie(v2DbName, { indexedDB, IDBKeyRange });
    v2Db.version(1).stores({
      profiles: 'id, email, plan_tier, updated_at',
      suppliers: 'id, user_id, name, updated_at, deleted_at, [user_id+deleted_at]',
      categories: 'id, user_id, name, updated_at, deleted_at, [user_id+deleted_at]',
      products:
        'id, user_id, name, category_id, default_supplier_id, updated_at, deleted_at, [user_id+deleted_at]',
      shipments:
        'id, user_id, title, status, shipment_date, updated_at, deleted_at, [user_id+status], [user_id+deleted_at]',
      shipment_items:
        'id, user_id, shipment_id, product_id, supplier_id, updated_at, deleted_at, [shipment_id+deleted_at]',
      shipment_expenses:
        'id, user_id, shipment_id, currency, updated_at, deleted_at, [shipment_id+deleted_at]',
      shipment_revisions:
        'id, user_id, shipment_id, revision_number, created_at, [shipment_id+revision_number]',
      fx_cache: 'source, pair, fetched_at, stale',
      sync_outbox:
        '++seq, &id, entity_type, entity_id, status, next_retry_at, created_at, [entity_type+entity_id]',
      sync_conflicts:
        'id, entity_type, entity_id, status, created_at, [entity_type+entity_id]',
      cbm_draft_items: 'id, created_at',
      workspace_settings: 'key, updated_at',
    });
    v2Db.version(2).stores({
      cbm_draft_items: 'id, createdAt',
    });

    await v2Db.open();
    await v2Db.table('cbm_draft_items').put({
      id: 'legacy-cbm-v2',
      name: 'Старая коробка',
      lengthCm: 50,
      widthCm: 40,
      heightCm: 30,
      boxCount: 4,
      unitsPerBox: 12,
      createdAt: '2026-12-10T10:00:00.000Z',
    });
    v2Db.close();

    const upgradedDb = new CargoDatabase(v2DbName, { indexedDB, IDBKeyRange });
    try {
      await upgradedDb.open();

      const profile = await upgradedDb.profiles.get(DEFAULT_LOCAL_USER_ID);
      expect(profile).toBeDefined();

      const upgradedItem = await upgradedDb.cbm_draft_items.get('legacy-cbm-v2');
      expect(upgradedItem?.user_id).toBe(DEFAULT_LOCAL_USER_ID);
      expect(upgradedItem?.name).toBe('Старая коробка');
      expect(upgradedItem?.boxCount).toBe(4);
    } finally {
      upgradedDb.close();
      await new CargoDatabase(v2DbName, { indexedDB, IDBKeyRange }).delete();
    }
  });

  it('безопасно и идемпотентно переносит старый archive_records в shipments и shipment_revisions', async () => {
    await saveArchiveToDexie(
      [
        {
          id: 'arch-old-1',
          title: 'Архивная поставка',
          createdAt: '2026-12-12T08:00:00.000Z',
          updatedAt: '2026-12-12T09:00:00.000Z',
          totalCbm: 1.5,
          baseCurrency: 'USD',
          totalAmountUsd: 1200,
          totalAmountUzs: 14640000,
        },
      ],
      db
    );

    const loaded = await loadWorkspaceFromDexie(db);
    expect(loaded.userId).toBe(DEFAULT_LOCAL_USER_ID);
    expect(loaded.archive).toHaveLength(1);
    expect(loaded.archive[0].id).toBe('arch-old-1');

    // Запись создана в shipments и shipment_revisions с user_id
    const shipment = await db.shipments.get('arch-old-1');
    expect(shipment?.user_id).toBe(DEFAULT_LOCAL_USER_ID);
    expect(shipment?.total_cbm).toBe('1.5');
    expect(shipment?.total_cost_usd).toBe('1200');
    expect(shipment?.total_cost_uzs).toBe('14640000');

    const revision = await db.shipment_revisions.get('arch-old-1:rev:1');
    expect(revision?.revision_number).toBe(1);
    expect(revision?.user_id).toBe(DEFAULT_LOCAL_USER_ID);

    // Исходная запись archive_records не удалена (неразрушающая миграция)
    const rawArchive = await db.workspace_settings.get('archive_records');
    expect(rawArchive).toBeDefined();

    // Повторный вызов миграции идемпотентен
    const repeat = await migrateLegacyArchiveToShipments(DEFAULT_LOCAL_USER_ID, db);
    expect(repeat.status).toBe('already_migrated');
    expect(await db.shipments.count()).toBe(1);

    // Мягкое удаление скрывает запись после перезагрузки
    const deleted = await softDeleteShipmentFromArchive('arch-old-1', db, DEFAULT_LOCAL_USER_ID);
    expect(deleted).toBe(true);
    const reloaded = await loadWorkspaceFromDexie(db);
    expect(reloaded.archive).toHaveLength(0);
    const deletedRow = await db.shipments.get('arch-old-1');
    expect(deletedRow?.deleted_at).not.toBeNull();
  });

  it('выполняет CRUD и мягкое удаление для поставщиков, категорий и товаров с изоляцией по user_id', async () => {
    const userA = 'user-a';
    const userB = 'user-b';

    const category = await upsertCategory(userA, { name: 'Обувь' }, db);
    expect(category.user_id).toBe(userA);
    expect(category.version).toBe(1);

    const supplier = await upsertSupplier(
      userA,
      {
        name: 'Гуанчжоу Трейд',
        contactInfo: '+86 138 0000 0000',
        notes: 'Основной поставщик',
      },
      db
    );
    expect(supplier.user_id).toBe(userA);

    const product = await upsertProduct(
      userA,
      {
        name: 'Кроссовки',
        categoryId: category.id,
        defaultSupplierId: supplier.id,
        defaultUnitsPerBox: 20,
        defaultBoxCbm: '0.081234',
        defaultPriceCny: '58.50',
      },
      db
    );
    expect(product.user_id).toBe(userA);
    expect(product.category_name_cache).toBe('Обувь');
    expect(product.default_box_cbm).toBe('0.081234');
    expect(product.default_price_cny).toBe('58.5');

    // Обновление увеличивает version
    const updatedProduct = await upsertProduct(
      userA,
      {
        id: product.id,
        name: 'Кроссовки Pro',
        categoryId: category.id,
        defaultSupplierId: supplier.id,
        defaultUnitsPerBox: 24,
        defaultBoxCbm: 0.09,
        defaultPriceCny: 60,
      },
      db
    );
    expect(updatedProduct.version).toBe(2);
    expect(updatedProduct.name).toBe('Кроссовки Pro');

    // Изоляция по user_id: userB не видит записи userA и не может их изменять
    expect(await listCategories(userB, { db })).toHaveLength(0);
    expect(await listSuppliers(userB, { db })).toHaveLength(0);
    expect(await listProducts(userB, { db })).toHaveLength(0);
    expect(await getProductById(userB, product.id, { db })).toBeNull();
    expect(await getSupplierById(userB, supplier.id, { db })).toBeNull();
    expect(await getCategoryById(userB, category.id, { db })).toBeNull();

    await expect(
      upsertSupplier(userB, { id: supplier.id, name: 'Перехват' }, db)
    ).rejects.toThrow();
    expect(await softDeleteProduct(userB, product.id, db)).toBe(false);

    // Изоляция cbm_draft_items между userA и userB
    await saveCbmEntriesToDexie(
      [
        {
          id: 'cbm-a',
          name: 'Короб A',
          lengthCm: 10,
          widthCm: 10,
          heightCm: 10,
          boxCount: 1,
          unitsPerBox: 1,
          createdAt: '2026-12-15T10:00:00.000Z',
        },
      ],
      db,
      userA
    );
    await saveCbmEntriesToDexie(
      [
        {
          id: 'cbm-b',
          name: 'Короб B',
          lengthCm: 20,
          widthCm: 20,
          heightCm: 20,
          boxCount: 2,
          unitsPerBox: 2,
          createdAt: '2026-12-15T10:01:00.000Z',
        },
      ],
      db,
      userB
    );
    expect((await db.cbm_draft_items.where('user_id').equals(userA).toArray())).toHaveLength(1);
    expect((await db.cbm_draft_items.where('user_id').equals(userB).toArray())).toHaveLength(1);

    // Zod-валидация невалидных данных и пустого userId
    await expect(upsertCategory('  ', { name: 'Категория' }, db)).rejects.toThrow();
    await expect(upsertSupplier(userA, { name: '   ' }, db)).rejects.toThrow();
    await expect(
      upsertProduct(
        userA,
        {
          name: 'Тест',
          defaultUnitsPerBox: 1.5,
          defaultBoxCbm: 0.1,
        },
        db
      )
    ).rejects.toThrow();

    // Мягкое удаление
    expect(await softDeleteProduct(userA, product.id, db)).toBe(true);
    expect(await softDeleteSupplier(userA, supplier.id, db)).toBe(true);
    expect(await softDeleteCategory(userA, category.id, db)).toBe(true);

    expect(await listProducts(userA, { db })).toHaveLength(0);
    expect(await listSuppliers(userA, { db })).toHaveLength(0);
    expect(await listCategories(userA, { db })).toHaveLength(0);

    expect(await listProducts(userA, { db, includeDeleted: true })).toHaveLength(1);
    const outboxRows = await db.sync_outbox.toArray();
    expect(outboxRows.some((r) => r.entity_type === 'product' && r.operation === 'delete')).toBe(
      true
    );
  });
});
