import ExcelJS from 'exceljs';
import { indexedDB, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CargoDatabase, type DbCategory, type DbProduct } from '../../db/cargoDb';
import { upsertCategory, upsertProduct, upsertSupplier } from '../../db/catalogRepo';
import { saveCbmEntriesToDexie, saveRatesToDexie } from '../../db/dexieWorkspaceRepo';
import {
  getShipmentDetails,
  listShipments,
  parseShipmentRevisionSnapshot,
  upsertShipment,
} from '../../db/shipmentsRepo';
import { saveShipmentEditorDraft } from '../../utils/shipmentHelpers';
import {
  BACKUP_FORMAT_NAME,
  exportUserBackupJson,
  parseAndValidateBackupJson,
  restoreUserBackupFromPayload,
} from '../backupService';
import {
  buildShipmentRevisionXlsxFileName,
  exportShipmentDetailsToXlsxBuffer,
  exportShipmentRevisionSnapshotToXlsxBuffer,
  exportShipmentsListToXlsxBuffer,
} from '../excelExport';

let dbName: string;
let db: CargoDatabase;
let seq = 0;

beforeEach(async () => {
  seq += 1;
  dbName = `cargo_stage6_5_test_${Date.now()}_${seq}`;
  db = new CargoDatabase(dbName, { indexedDB, IDBKeyRange });
  await db.open();
});

afterEach(async () => {
  vi.restoreAllMocks();
  if (db.isOpen()) {
    db.close();
  }
  await new CargoDatabase(dbName, { indexedDB, IDBKeyRange }).delete();
});

async function loadWorkbookFromUint8(bytes: Uint8Array): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  await wb.xlsx.load(ab);
  return wb;
}

async function seedProfile(targetDb: CargoDatabase, userId: string): Promise<void> {
  const nowIso = '2026-12-15T09:00:00.000Z';
  await targetDb.profiles.put({
    id: userId,
    email: `${userId}@local.test`,
    full_name: `Профиль ${userId}`,
    plan_tier: 'free',
    last_manual_cny_usd: null,
    last_manual_usd_uzs: null,
    default_usd_uzs_source: 'manual',
    version: 1,
    created_at: nowIso,
    updated_at: nowIso,
  });
}

describe('Подэтап 6.5: Excel-экспорт (.xlsx) и JSON Backup / Restore', () => {
  it('экспортирует детальную поставку в Excel с русскими заголовками, 4 ценами, LRM-итогами и форматами валют', async () => {
    const userId = 'user-excel-1';
    await seedProfile(db, userId);

    const cat = await upsertCategory(userId, { name: 'Обувь' }, db);
    const sup = await upsertSupplier(userId, { name: 'Фабрика Гуанчжоу' }, db);

    const saved = await upsertShipment(
      userId,
      {
        title: 'Поставка PRD-12',
        shipmentDate: '2026-12-15',
        status: 'saved',
        cargoRatePerCbm: '120',
        cnyUsdRate: '7.25',
        cnyUsdUpdatedAt: '2026-12-15T10:00:00.000Z',
        usdUzsRate: '12200',
        usdUzsSource: 'cbu',
        usdUzsFetchedAt: '2026-12-15T10:00:00.000Z',
        notes: 'Контрольный пример PRD',
        items: [
          {
            id: 'item-1',
            productId: null,
            supplierId: sup.id,
            productName: 'Кроссовки',
            categoryName: cat.name,
            supplierName: sup.name,
            boxesCount: 10,
            unitsPerBox: 20,
            boxLengthCm: 50,
            boxWidthCm: 40,
            boxHeightCm: 40,
            boxCbm: '0.08',
            unitPriceCny: '58',
            inputPriceCurrency: 'CNY',
            inputPriceValue: '58',
          },
          {
            id: 'item-2',
            productId: null,
            supplierId: sup.id,
            productName: 'Футболки',
            categoryName: 'Одежда',
            supplierName: sup.name,
            boxesCount: 20,
            unitsPerBox: 10,
            boxLengthCm: 50,
            boxWidthCm: 40,
            boxHeightCm: 25,
            boxCbm: '0.05',
            unitPriceCny: '36.25',
            inputPriceCurrency: 'CNY',
            inputPriceValue: '36.25',
          },
        ],
        expenses: [
          { id: 'exp-1', title: 'Таможня и оформление', amount: '725', currency: 'CNY' },
          { id: 'exp-2', title: 'Склад', amount: '122000', currency: 'UZS' },
        ],
      },
      db
    );

    const details = await getShipmentDetails(userId, saved.shipment.id, { db });
    expect(details).not.toBeNull();
    if (!details) return;

    const bytes = await exportShipmentDetailsToXlsxBuffer(details);
    expect(bytes.byteLength).toBeGreaterThan(1000);

    const wb = await loadWorkbookFromUint8(bytes);
    expect(wb.worksheets.map((ws) => ws.name)).toEqual([
      'Сводка поставки',
      'Позиции товаров',
      'Доп. расходы',
    ]);

    const itemsWs = wb.getWorksheet('Позиции товаров')!;
    const headerValues = itemsWs.getRow(1).values as unknown[];
    expect(headerValues).toContain('Закуп 1 шт (CNY)');
    expect(headerValues).toContain('Закуп 1 шт (USD)');
    expect(headerValues).toContain('Себест. 1 шт (USD)');
    expect(headerValues).toContain('Себест. 1 шт (UZS)');
    expect(headerValues).toContain('Итого себест. (USD)');
    expect(headerValues).toContain('Итого себест. (UZS)');

    // Проверяем строку 1 (Кроссовки): 58 CNY / 8 USD / 8.58 USD / 104676 UZS (при доп расходах 110 USD)
    const row1 = itemsWs.getRow(2);
    expect(row1.getCell(2).value).toBe('Кроссовки');
    expect(row1.getCell(12).value).toBe(58);
    expect(row1.getCell(13).value).toBe(8);
    expect(row1.getCell(12).numFmt).toBe('#,##0.00');
    expect(row1.getCell(15).numFmt).toBe('#,##0');

    // Проверяем, что сумма строк в Excel совпадает с строкой ИТОГО и расчётом приложения
    const row2 = itemsWs.getRow(3);
    const totalRow = itemsWs.getRow(4);
    expect(totalRow.getCell(2).value).toBe('ИТОГО ПО ПОСТАВКЕ');

    const rowUsdSum = Number(row1.getCell(20).value) + Number(row2.getCell(20).value);
    const rowUzsSum = Number(row1.getCell(21).value) + Number(row2.getCell(21).value);
    expect(totalRow.getCell(20).value).toBeCloseTo(rowUsdSum, 2);
    expect(totalRow.getCell(21).value).toBe(rowUzsSum);
    expect(totalRow.getCell(20).value).toBe(
      details.calculation!.totalsDisplay.totalCostUsd.toNumber()
    );
    expect(totalRow.getCell(21).value).toBe(
      details.calculation!.totalsDisplay.totalCostUzs.toNumber()
    );

    const expensesWs = wb.getWorksheet('Доп. расходы')!;
    expect(expensesWs.getRow(2).getCell(2).value).toBe('Таможня и оформление');
    expect(expensesWs.getRow(2).getCell(3).value).toBe(725);
    expect(expensesWs.getRow(2).getCell(4).value).toBe('CNY');
    expect(expensesWs.getRow(2).getCell(6).value).toBe(100);
    expect(expensesWs.getRow(3).getCell(4).value).toBe('UZS');
    expect(expensesWs.getRow(3).getCell(6).value).toBe(10);
    expect(expensesWs.getRow(4).getCell(6).value).toBe(110);
  });

  it('экспортирует список поставок в Excel и сохраняет точное совпадение итогов', async () => {
    const userId = 'user-excel-list';
    await seedProfile(db, userId);

    const s1 = await upsertShipment(
      userId,
      {
        title: 'Поставка №1',
        shipmentDate: '2026-12-10',
        status: 'saved',
        cargoRatePerCbm: '120',
        cnyUsdRate: '7.25',
        cnyUsdUpdatedAt: '2026-12-10T10:00:00.000Z',
        usdUzsRate: '12200',
        usdUzsSource: 'cbu',
        usdUzsFetchedAt: '2026-12-10T10:00:00.000Z',
        items: [
          {
            productName: 'Товар A',
            boxesCount: 10,
            unitsPerBox: 20,
            boxCbm: '0.08',
            unitPriceCny: '58',
          },
        ],
        expenses: [{ title: 'Страховка', amount: '100', currency: 'USD' }],
      },
      db
    );

    const s2 = await upsertShipment(
      userId,
      {
        title: 'Поставка №2',
        shipmentDate: '2026-12-12',
        status: 'draft',
        cargoRatePerCbm: '120',
        cnyUsdRate: '7.25',
        cnyUsdUpdatedAt: '2026-12-12T10:00:00.000Z',
        usdUzsRate: '12200',
        usdUzsSource: 'manual',
        usdUzsFetchedAt: '2026-12-12T10:00:00.000Z',
        items: [
          {
            productName: 'Товар B',
            boxesCount: 20,
            unitsPerBox: 10,
            boxCbm: '0.05',
            unitPriceCny: '36.25',
          },
        ],
        expenses: [],
      },
      db
    );

    const listBytes = await exportShipmentsListToXlsxBuffer([s1, s2]);
    const wb = await loadWorkbookFromUint8(listBytes);
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      'Список поставок',
      'Все позиции поставок',
    ]);

    const listWs = wb.getWorksheet('Список поставок')!;
    const totalRow = listWs.getRow(4);
    expect(totalRow.getCell(2).value).toBe('ИТОГО ПО СПИСКУ');
    const sumUsd = Number(listWs.getRow(2).getCell(16).value) + Number(listWs.getRow(3).getCell(16).value);
    const sumUzs = Number(listWs.getRow(2).getCell(17).value) + Number(listWs.getRow(3).getCell(17).value);
    expect(totalRow.getCell(16).value).toBeCloseTo(sumUsd, 2);
    expect(totalRow.getCell(17).value).toBe(sumUzs);
  });

  it('экспортирует в Excel именно исторический snapshot выбранной ревизии с номером ревизии в имени файла и на листе Сводка', async () => {
    const userId = 'user-excel-revision';
    await seedProfile(db, userId);

    // Ревизия #1 — эталонный расчёт PRD (итого 2490 USD / 30 378 000 UZS)
    const rev1Saved = await upsertShipment(
      userId,
      {
        title: 'Поставка Весна',
        shipmentDate: '2026-12-01',
        status: 'saved',
        cargoRatePerCbm: '120',
        cnyUsdRate: '7.25',
        cnyUsdUpdatedAt: '2026-12-01T10:00:00.000Z',
        usdUzsRate: '12200',
        usdUzsSource: 'cbu',
        usdUzsFetchedAt: '2026-12-01T10:00:00.000Z',
        notes: 'Первая версия расчёта',
        items: [
          {
            id: 'item-a',
            productName: 'Кроссовки',
            categoryName: 'Обувь',
            supplierName: 'Фабрика A',
            boxesCount: 10,
            unitsPerBox: 20,
            boxLengthCm: 50,
            boxWidthCm: 40,
            boxHeightCm: 40,
            boxCbm: '0.08',
            unitPriceCny: '58',
          },
          {
            id: 'item-b',
            productName: 'Рюкзак',
            categoryName: 'Сумки',
            supplierName: 'Фабрика B',
            boxesCount: 5,
            unitsPerBox: 24,
            boxLengthCm: 60,
            boxWidthCm: 50,
            boxHeightCm: 80,
            boxCbm: '0.24',
            unitPriceCny: '36.25',
          },
        ],
        expenses: [
          { id: 'exp-1', title: 'Упаковка', amount: '145', currency: 'CNY' },
          { id: 'exp-2', title: 'Страховка', amount: '15', currency: 'USD' },
          { id: 'exp-3', title: 'Доставка по городу', amount: '183000', currency: 'UZS' },
        ],
      },
      db
    );

    // Ревизия #2 — изменяем название, тариф, курсы, товары и расходы
    const rev2Saved = await upsertShipment(
      userId,
      {
        id: rev1Saved.shipment.id,
        title: 'Поставка Весна (пересчёт)',
        shipmentDate: '2026-12-10',
        status: 'saved',
        cargoRatePerCbm: '200',
        cnyUsdRate: '7.00',
        cnyUsdUpdatedAt: '2026-12-10T10:00:00.000Z',
        usdUzsRate: '13000',
        usdUzsSource: 'manual',
        usdUzsFetchedAt: '2026-12-10T10:00:00.000Z',
        notes: 'Обновлённая версия',
        items: [
          {
            id: 'item-c',
            productName: 'Новый товар v2',
            categoryName: 'Другое',
            supplierName: 'Фабрика C',
            boxesCount: 1,
            unitsPerBox: 10,
            boxCbm: '0.1',
            unitPriceCny: '70',
          },
        ],
        expenses: [{ id: 'exp-v2', title: 'Новый расход', amount: '100', currency: 'USD' }],
      },
      db
    );

    const rev1Row = rev2Saved.revisions.find((r) => r.revision_number === 1);
    expect(rev1Row).toBeDefined();
    const rev1Snapshot = parseShipmentRevisionSnapshot(rev1Row!);

    const fileName = buildShipmentRevisionXlsxFileName(rev1Snapshot, rev1Row!.revision_number);
    expect(fileName).toContain('-rev1-');
    expect(fileName).toContain('2026-12-01');
    expect(fileName.endsWith('.xlsx')).toBe(true);

    const bytes = await exportShipmentRevisionSnapshotToXlsxBuffer(
      rev1Snapshot,
      rev1Row!.revision_number
    );
    const wb = await loadWorkbookFromUint8(bytes);
    expect(wb.worksheets.map((w) => w.name)).toEqual([
      'Сводка поставки',
      'Позиции товаров',
      'Доп. расходы',
    ]);

    // Лист «Сводка поставки» содержит номер ревизии и значения именно Ревизии #1
    const summaryWs = wb.getWorksheet('Сводка поставки')!;
    const summaryMap = new Map<string, unknown>();
    summaryWs.eachRow((row, idx) => {
      if (idx >= 2) {
        summaryMap.set(String(row.getCell(1).value), row.getCell(2).value);
      }
    });
    expect(summaryMap.get('Название / номер поставки')).toBe('Поставка Весна');
    expect(summaryMap.get('Ревизия')).toBe('Ревизия #1 (исторический снимок)');
    expect(summaryMap.get('Тариф карго (USD / CBM)')).toBe(120);
    expect(summaryMap.get('Курс CNY/USD (CNY за 1 USD)')).toBe(7.25);
    expect(summaryMap.get('Итоговая себестоимость (USD)')).toBe(2490);
    expect(summaryMap.get('Итоговая себестоимость (UZS)')).toBe(30378000);

    // Лист «Позиции товаров» содержит 2 товара из Ревизии #1 с 4 ценами PRD
    const itemsWs = wb.getWorksheet('Позиции товаров')!;
    expect(itemsWs.getRow(2).getCell(2).value).toBe('Кроссовки');
    expect(itemsWs.getRow(2).getCell(8).value).toBe('50 × 40 × 40');
    expect(itemsWs.getRow(2).getCell(12).value).toBe(58);
    expect(itemsWs.getRow(2).getCell(13).value).toBe(8);
    expect(itemsWs.getRow(2).getCell(14).value).toBe(8.58);
    expect(itemsWs.getRow(2).getCell(15).value).toBe(104676);

    expect(itemsWs.getRow(3).getCell(2).value).toBe('Рюкзак');
    expect(itemsWs.getRow(3).getCell(14).value).toBe(6.45);
    expect(itemsWs.getRow(3).getCell(15).value).toBe(78690);

    expect(itemsWs.getRow(4).getCell(2).value).toBe('ИТОГО ПО ПОСТАВКЕ');
    expect(itemsWs.getRow(4).getCell(20).value).toBe(2490);
    expect(itemsWs.getRow(4).getCell(21).value).toBe(30378000);

    // Лист «Доп. расходы» содержит 3 расхода из Ревизии #1, а не из Ревизии #2
    const expensesWs = wb.getWorksheet('Доп. расходы')!;
    expect(expensesWs.getRow(2).getCell(2).value).toBe('Упаковка');
    expect(expensesWs.getRow(3).getCell(2).value).toBe('Страховка');
    expect(expensesWs.getRow(4).getCell(2).value).toBe('Доставка по городу');
    expect(expensesWs.getRow(5).getCell(2).value).toBe('ИТОГО ДОП. РАСХОДОВ');
    expect(expensesWs.getRow(5).getCell(6).value).toBe(50);
  });

  it('выполняет полный Backup и Restore JSON с сохранением точности Decimal и неизменяемых ревизий', async () => {
    const userId = 'user-backup-ok';
    await seedProfile(db, userId);

    const rates = {
      cnyPerUsd: 7.2531,
      cnyUsdUpdatedAt: '2026-12-15T09:00:00.000Z',
      uzsPerUsd: 12215.5,
      usdUzsSource: 'cbu' as const,
      usdUzsFetchedAt: '2026-12-15T09:00:00.000Z',
      usdUzsSourceDate: '15.12.2026',
      usdUzsIsStale: false,
      lastManualUsdUzs: 12300,
      updatedAt: '2026-12-15T09:00:00.000Z',
    };
    await saveRatesToDexie(rates, db, userId);

    const cat = await upsertCategory(userId, { name: 'Электроника' }, db);
    const sup = await upsertSupplier(
      userId,
      { name: 'Шэньчжэнь Опт', contactInfo: '+86 138', notes: 'Надёжный' },
      db
    );
    const prod = await upsertProduct(
      userId,
      {
        name: 'Роутер Wi-Fi 6',
        categoryId: cat.id,
        defaultSupplierId: sup.id,
        defaultUnitsPerBox: 12,
        defaultBoxCbm: '0.071234',
        defaultPriceCurrency: 'CNY',
        defaultPriceValue: '58.123456789',
      },
      db
    );

    const v1 = await upsertShipment(
      userId,
      {
        title: 'Партия роутеров',
        shipmentDate: '2026-12-14',
        status: 'saved',
        cargoRatePerCbm: '125.5',
        cnyUsdRate: '7.2531',
        cnyUsdUpdatedAt: '2026-12-14T10:00:00.000Z',
        usdUzsRate: '12215.5',
        usdUzsSource: 'cbu',
        usdUzsFetchedAt: '2026-12-14T10:00:00.000Z',
        items: [
          {
            productId: prod.id,
            supplierId: sup.id,
            productName: prod.name,
            categoryName: cat.name,
            supplierName: sup.name,
            boxesCount: 5,
            unitsPerBox: 12,
            boxCbm: '0.071234',
            unitPriceCny: '58.123456789',
            inputPriceCurrency: 'CNY',
            inputPriceValue: '58.123456789',
          },
        ],
        expenses: [{ title: 'Досмотр', amount: '50', currency: 'USD' }],
      },
      db
    );

    const v2 = await upsertShipment(
      userId,
      {
        id: v1.shipment.id,
        title: 'Партия роутеров (уточнённая)',
        shipmentDate: '2026-12-15',
        status: 'saved',
        cargoRatePerCbm: '130',
        cnyUsdRate: '7.2531',
        cnyUsdUpdatedAt: '2026-12-15T10:00:00.000Z',
        usdUzsRate: '12215.5',
        usdUzsSource: 'cbu',
        usdUzsFetchedAt: '2026-12-15T10:00:00.000Z',
        items: [
          {
            productId: prod.id,
            supplierId: sup.id,
            productName: prod.name,
            categoryName: cat.name,
            supplierName: sup.name,
            boxesCount: 6,
            unitsPerBox: 12,
            boxCbm: '0.071234',
            unitPriceCny: '58.123456789',
          },
        ],
        expenses: [],
      },
      db
    );

    const rev1Before = v2.revisions.find((r) => r.revision_number === 1)!;
    const rev2Before = v2.revisions.find((r) => r.revision_number === 2)!;

    await saveCbmEntriesToDexie(
      [
        {
          id: 'cbm-1',
          name: 'Коробка образцов',
          lengthCm: 40,
          widthCm: 30,
          heightCm: 25,
          boxCount: 3,
          unitsPerBox: 10,
          createdAt: '2026-12-15T08:00:00.000Z',
        },
      ],
      db,
      userId
    );

    await saveShipmentEditorDraft(
      userId,
      {
        userId,
        shipmentId: null,
        originalStatus: null,
        originalVersion: null,
        title: 'Незавершённый ввод',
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
        savedAt: '2026-12-15T09:10:00.000Z',
      },
      db
    );

    // Экспорт JSON
    const exported = await exportUserBackupJson(userId, db);
    expect(exported.summary.shipmentsCount).toBe(1);
    expect(exported.summary.revisionsCount).toBe(2);
    expect(exported.summary.productsCount).toBe(1);

    // Имитация потери / изменения локальных данных
    await db.categories.clear();
    await db.suppliers.clear();
    await db.products.clear();
    await db.shipments.clear();
    await db.shipment_items.clear();
    await db.shipment_expenses.clear();
    await db.shipment_revisions.clear();
    await db.cbm_draft_items.clear();

    // Проверка + Restore
    const preview = parseAndValidateBackupJson(exported.jsonText, userId);
    await restoreUserBackupFromPayload(userId, preview.payload, db);

    const restoredProd = await db.products.get(prod.id);
    expect(restoredProd?.default_box_cbm).toBe('0.071234');
    expect(restoredProd?.default_price_cny).toBe('58.123456789');

    const restoredDetails = await getShipmentDetails(userId, v1.shipment.id, { db });
    expect(restoredDetails).not.toBeNull();
    expect(restoredDetails!.revisions).toHaveLength(2);
    expect(restoredDetails!.revisions.find((r) => r.revision_number === 1)?.snapshot_json).toBe(
      rev1Before.snapshot_json
    );
    expect(restoredDetails!.revisions.find((r) => r.revision_number === 2)?.snapshot_json).toBe(
      rev2Before.snapshot_json
    );
    expect(restoredDetails!.items[0].box_cbm).toBe('0.071234');
    expect(restoredDetails!.items[0].unit_price_cny).toBe('58.123456789');
    expect(await db.cbm_draft_items.where('user_id').equals(userId).count()).toBe(1);
  });

  it('отклоняет повреждённый JSON, несовместимую версию и чужой user_id без изменения базы', async () => {
    const userId = 'user-validate-1';
    await seedProfile(db, userId);
    await upsertCategory(userId, { name: 'Исходная категория' }, db);

    const validExport = await exportUserBackupJson(userId, db);

    expect(() => parseAndValidateBackupJson('{broken-json', userId)).toThrow(/повреждён/i);
    expect(() => parseAndValidateBackupJson('[]', userId)).toThrow(/JSON-объект/i);
    expect(() =>
      parseAndValidateBackupJson(JSON.stringify({ format: 'other', schemaVersion: 1 }), userId)
    ).toThrow(/не резервная копия Cargo Calculator/i);

    expect(() =>
      parseAndValidateBackupJson(
        JSON.stringify({ ...validExport.payload, schemaVersion: 999 }),
        userId
      )
    ).toThrow(/Неподдерживаемая версия/i);

    expect(() => parseAndValidateBackupJson(validExport.jsonText, 'other-user')).toThrow(
      /Восстановление отменено/i
    );

    const mixedPayload = structuredClone(validExport.payload);
    mixedPayload.data.categories[0].user_id = 'intruder-user';
    expect(() => parseAndValidateBackupJson(JSON.stringify(mixedPayload), userId)).toThrow(
      /смешивание user_id/i
    );

    // Проверяем, что исходные данные не пострадали
    const cats = await db.categories.where('user_id').equals(userId).toArray();
    expect(cats).toHaveLength(1);
    expect(cats[0].name).toBe('Исходная категория');
  });

  it('атомарно откатывает транзакцию при сбое в середине восстановления, не теряя существующие данные', async () => {
    const userId = 'user-atomic-1';
    await seedProfile(db, userId);
    const oldCat = await upsertCategory(userId, { name: 'Старая категория' }, db);

    const backup = await exportUserBackupJson(userId, db);
    // Добавляем в payload новую категорию и ревизию, чтобы дойти до этапа bulkPut ревизий
    const newCat: DbCategory = {
      ...oldCat,
      id: 'new-cat-from-backup',
      name: 'Новая категория',
    };
    backup.payload.data.categories = [newCat];
    backup.payload.data.shipmentRevisions = [
      {
        id: 'rev-fail-1',
        user_id: userId,
        shipment_id: 'ship-1',
        revision_number: 1,
        snapshot_json: '{"ok":true}',
        created_at: '2026-12-15T10:00:00.000Z',
      },
    ];

    vi.spyOn(db.shipment_revisions, 'bulkPut').mockRejectedValueOnce(
      new Error('Simulated IndexedDB write error')
    );

    await expect(restoreUserBackupFromPayload(userId, backup.payload, db)).rejects.toThrow(
      /Simulated IndexedDB write error/
    );

    // Старые данные полностью сохранились благодаря откату Dexie-транзакции
    const catsAfterFail = await db.categories.where('user_id').equals(userId).toArray();
    expect(catsAfterFail).toHaveLength(1);
    expect(catsAfterFail[0].id).toBe(oldCat.id);
    expect(catsAfterFail[0].name).toBe('Старая категория');
  });

  it('строго изолирует данные по user_id и не затрагивает записи другого пользователя при восстановлении', async () => {
    const userA = 'user-iso-a';
    const userB = 'user-iso-b';
    await seedProfile(db, userA);
    await seedProfile(db, userB);

    const catA = await upsertCategory(userA, { name: 'Категория A' }, db);
    const catB = await upsertCategory(userB, { name: 'Категория B' }, db);

    const backupA = await exportUserBackupJson(userA, db);

    // Удаляем данные A, восстанавливаем A
    await db.categories.where('user_id').equals(userA).delete();
    await restoreUserBackupFromPayload(userA, backupA.payload, db);

    const rowsA = await db.categories.where('user_id').equals(userA).toArray();
    const rowsB = await db.categories.where('user_id').equals(userB).toArray();
    expect(rowsA.map((r) => r.id)).toEqual([catA.id]);
    expect(rowsB.map((r) => r.id)).toEqual([catB.id]);
    expect(rowsB[0].name).toBe('Категория B');
  });

  it('корректно обрабатывает крупную резервную копию (200 товаров и 50 поставок с ревизиями)', async () => {
    const userId = 'user-large-backup';
    await seedProfile(db, userId);
    const nowIso = '2026-12-15T12:00:00.000Z';

    const products: DbProduct[] = Array.from({ length: 200 }, (_, i) => ({
      id: `prod-${i + 1}`,
      user_id: userId,
      name: `Товар ${i + 1}`,
      category_id: null,
      category_name_cache: null,
      default_supplier_id: null,
      default_units_per_box: 10,
      default_box_cbm: '0.05',
      default_price_cny: '25.5',
      default_price_currency: 'CNY',
      default_price_value: '25.5',
      default_length_cm: 50,
      default_width_cm: 40,
      default_height_cm: 25,
      notes: '',
      version: 1,
      created_at: nowIso,
      updated_at: nowIso,
      deleted_at: null,
    }));

    const shipments = Array.from({ length: 50 }, (_, i) => ({
      id: `ship-${i + 1}`,
      user_id: userId,
      title: `Поставка №${i + 1}`,
      shipment_date: '2026-12-15',
      status: 'saved' as const,
      cargo_rate_per_cbm: '120',
      cny_usd_rate: '7.25',
      cny_usd_updated_at: nowIso,
      usd_uzs_rate: '12200',
      usd_uzs_source: 'cbu' as const,
      usd_uzs_fetched_at: nowIso,
      total_cbm: '0.5',
      total_cost_usd: '500',
      total_cost_uzs: '6100000',
      notes: '',
      version: 1,
      created_at: nowIso,
      updated_at: nowIso,
      deleted_at: null,
    }));

    const revisions = shipments.map((s) => ({
      id: `${s.id}:rev:1`,
      user_id: userId,
      shipment_id: s.id,
      revision_number: 1,
      snapshot_json: JSON.stringify({
        schemaVersion: 1,
        savedAt: nowIso,
        shipment: s,
        items: [],
        expenses: [],
        rates: { cnyUsdRate: '7.25', usdUzsRate: '12200', usdUzsSource: 'cbu', cargoRatePerCbm: '120' },
      }),
      created_at: nowIso,
    }));

    await db.products.bulkPut(products);
    await db.shipments.bulkPut(shipments);
    await db.shipment_revisions.bulkPut(revisions);

    const exported = await exportUserBackupJson(userId, db);
    expect(exported.summary.productsCount).toBe(200);
    expect(exported.summary.shipmentsCount).toBe(50);
    expect(exported.summary.revisionsCount).toBe(50);

    await db.products.clear();
    await db.shipments.clear();
    await db.shipment_revisions.clear();

    const validated = parseAndValidateBackupJson(exported.jsonText, userId);
    await restoreUserBackupFromPayload(userId, validated.payload, db);

    expect(await db.products.where('user_id').equals(userId).count()).toBe(200);
    expect(await listShipments(userId, { db })).toHaveLength(50);
    expect(await db.shipment_revisions.filter((r) => r.user_id === userId).count()).toBe(50);
    expect(BACKUP_FORMAT_NAME).toBe('cargo-calculator-backup');
  });
});
