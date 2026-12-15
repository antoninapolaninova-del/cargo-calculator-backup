import 'fake-indexeddb/auto';
import ExcelJS from 'exceljs';
import { afterEach, describe, expect, it } from 'vitest';
import { CargoDatabase, type InvoiceImportDraftRecord } from '../../db/cargoDb';
import { upsertProduct, listProducts } from '../../db/catalogRepo';
import {
  clearInvoiceImportDraft,
  loadInvoiceImportDraft,
  saveInvoiceImportDraft,
} from '../../db/invoiceImportDraftStore';
import {
  duplicateShipment,
  getShipmentDetails,
  upsertShipment,
  type ShipmentRevisionSnapshot,
} from '../../db/shipmentsRepo';
import type { ExchangeRates } from '../../types/cargo';
import {
  buildUpsertInputFromDraft,
  computeDraftCalculation,
} from '../../utils/shipmentHelpers';
import {
  exportUserBackupJson,
  parseAndValidateBackupJson,
  restoreUserBackupFromPayload,
} from '../backupService';
import {
  exportShipmentDetailsToXlsxBuffer,
  exportShipmentRevisionSnapshotToXlsxBuffer,
} from '../excelExport';
import {
  extractInvoiceFromSheet,
  parseCsvTextToInvoice,
  parseExcelBufferToInvoice,
  type ColumnMapping,
} from '../excelInvoiceParser';
import {
  applyCargoInvoiceToDraft,
  buildShipmentDraftFromSupplierInvoice,
} from '../invoiceToDraftAdapter';
import { validateExtractedInvoice } from '../invoiceValidator';

const TEST_RATES: ExchangeRates = {
  cnyPerUsd: 7.25,
  cnyUsdUpdatedAt: '2026-12-15T10:00:00.000Z',
  uzsPerUsd: 12200,
  usdUzsSource: 'manual',
  usdUzsFetchedAt: '2026-12-15T10:00:00.000Z',
  usdUzsSourceDate: null,
  usdUzsIsStale: false,
  lastManualUsdUzs: 12200,
  updatedAt: '2026-12-15T10:00:00.000Z',
};

const createdDbs: CargoDatabase[] = [];

function createTestDb(suffix: string): CargoDatabase {
  const db = new CargoDatabase(`test_stage_8_2_${suffix}_${Date.now()}_${Math.random()}`);
  createdDbs.push(db);
  return db;
}

afterEach(async () => {
  while (createdDbs.length > 0) {
    const db = createdDbs.pop()!;
    db.close();
    await db.delete();
  }
});

describe('Подэтап 8.2: Обратная совместимость SKU/weight_kg, локальный парсер Excel/CSV и черновик импорта', () => {
  it('сохраняет Dexie v3, поддерживает старые v1-бэкапы и старые ревизии без sku/weight_kg и корректно сохраняет/экспортирует новые поля', async () => {
    const db = createTestDb('compat');
    expect(db.verno).toBe(3);

    // 1. Старый JSON-бэкап версии 1 (без default_sku, default_weight_kg, sku, weight_kg)
    const legacyBackupJson = JSON.stringify({
      format: 'cargo-calculator-backup',
      schemaVersion: 1,
      exportedAt: '2026-11-01T10:00:00.000Z',
      appVersion: '1.0',
      userId: 'user-legacy',
      data: {
        profile: {
          id: 'user-legacy',
          email: 'legacy@example.com',
          full_name: 'Legacy User',
          plan_tier: 'free',
          last_manual_cny_usd: 7.2,
          last_manual_usd_uzs: 12200,
          default_usd_uzs_source: 'manual',
          version: 1,
          created_at: '2026-11-01T10:00:00.000Z',
          updated_at: '2026-11-01T10:00:00.000Z',
        },
        categories: [],
        suppliers: [],
        products: [
          {
            id: 'prod-old-1',
            user_id: 'user-legacy',
            name: 'Старый товар без SKU',
            category_id: null,
            category_name_cache: null,
            default_supplier_id: null,
            default_units_per_box: 10,
            default_box_cbm: '0.05',
            default_price_cny: '20',
            version: 1,
            created_at: '2026-11-01T10:00:00.000Z',
            updated_at: '2026-11-01T10:00:00.000Z',
            deleted_at: null,
          },
        ],
        shipments: [
          {
            id: 'ship-old-1',
            user_id: 'user-legacy',
            title: 'Старая поставка 2026',
            shipment_date: '2026-11-01',
            status: 'saved',
            cargo_rate_per_cbm: '120',
            cny_usd_rate: '7.2',
            cny_usd_updated_at: '2026-11-01T10:00:00.000Z',
            usd_uzs_rate: '12200',
            usd_uzs_source: 'manual',
            usd_uzs_fetched_at: null,
            total_cbm: '0.5',
            total_cost_usd: '337.78',
            total_cost_uzs: '4120916',
            notes: '',
            version: 1,
            created_at: '2026-11-01T10:00:00.000Z',
            updated_at: '2026-11-01T10:00:00.000Z',
            deleted_at: null,
          },
        ],
        shipmentItems: [
          {
            id: 'si-old-1',
            user_id: 'user-legacy',
            shipment_id: 'ship-old-1',
            product_id: 'prod-old-1',
            supplier_id: null,
            product_name: 'Старый товар без SKU',
            category_name: null,
            supplier_name: null,
            boxes_count: 10,
            units_per_box: 10,
            box_cbm: '0.05',
            unit_price_cny: '20',
            version: 1,
            created_at: '2026-11-01T10:00:00.000Z',
            updated_at: '2026-11-01T10:00:00.000Z',
            deleted_at: null,
          },
        ],
        shipmentExpenses: [],
        shipmentRevisions: [],
        cbmDraftItems: [],
        exchangeRates: null,
        fxCache: [],
        shipmentEditorDraft: null,
      },
    });

    const parsedLegacy = parseAndValidateBackupJson(legacyBackupJson, 'user-legacy');
    expect(parsedLegacy.payload.data.products).toHaveLength(1);
    expect(parsedLegacy.payload.data.shipmentItems).toHaveLength(1);
    await restoreUserBackupFromPayload('user-legacy', parsedLegacy.payload, db);
    const restoredProducts = await listProducts('user-legacy', { db });
    expect(restoredProducts[0].name).toBe('Старый товар без SKU');

    // 2. Старый historical snapshot ревизии (без sku / weight_kg) успешно экспортируется в Excel
    const legacyRevisionSnapshot: ShipmentRevisionSnapshot = {
      schemaVersion: 1,
      source: 'shipment_save',
      revisionNumber: 1,
      savedAt: '2026-11-01T10:00:00.000Z',
      shipment: {
        id: 'ship-old-1',
        user_id: 'user-legacy',
        title: 'Старая поставка 2026',
        shipment_date: '2026-11-01',
        status: 'saved',
        version: 1,
        cargo_rate_per_cbm: '120',
        cny_usd_rate: '7.2',
        cny_usd_updated_at: '2026-11-01T10:00:00.000Z',
        usd_uzs_rate: '12200',
        usd_uzs_source: 'manual',
        usd_uzs_fetched_at: null,
        total_cbm: '0.5',
        total_cost_usd: '337.78',
        total_cost_uzs: '4120916',
        notes: '',
        created_at: '2026-11-01T10:00:00.000Z',
        updated_at: '2026-11-01T10:00:00.000Z',
        deleted_at: null,
      },
      ratesSnapshot: {
        cnyPerUsd: '7.2',
        cnyUsdUpdatedAt: '2026-11-01T10:00:00.000Z',
        uzsPerUsd: '12200',
        usdUzsSource: 'manual',
        usdUzsFetchedAt: null,
        usdUzsSourceDate: null,
      },
      items: [
        {
          id: 'si-old-1',
          productId: 'prod-old-1',
          supplierId: null,
          productName: 'Старый товар без SKU',
          categoryName: null,
          supplierName: null,
          boxesCount: 10,
          unitsPerBox: 10,
          boxCbm: '0.05',
          unitPriceCny: '20',
          currency: 'CNY',
          boxLengthCm: null,
          boxWidthCm: null,
          boxHeightCm: null,
          totalUnits: '100',
          totalCbm: '0.5',
          cbmShare: '1',
          purchaseTotalCny: '2000',
          purchaseTotalUsd: '277.777778',
          baseDeliveryUsd: '60',
          extraExpensesUsd: '0',
          totalCostUsd: '337.777778',
          totalCostUzs: '4120888.89',
          unitPricesExact: {
            purchaseCny: '20',
            purchaseUsd: '2.777778',
            landedUsd: '3.377778',
            landedUzs: '41208.8889',
          },
          unitPricesDisplay: {
            purchaseCny: '20',
            purchaseUsd: '2.78',
            landedUsd: '3.38',
            landedUzs: '41209',
          },
          allocatedDisplay: {
            purchaseCny: '2000',
            purchaseUsd: '277.78',
            baseDeliveryUsd: '60',
            extraExpensesUsd: '0',
            totalCostUsd: '337.78',
            totalCostUzs: '4120916',
          },
        },
      ],
      expenses: [],
      totalsExact: {
        totalCbm: '0.5',
        totalBaseDeliveryUsd: '60',
        totalExtraExpensesUsd: '0',
        totalPurchaseCny: '2000',
        totalPurchaseUsd: '277.777778',
        totalCostUsd: '337.777778',
        totalCostUzs: '4120888.89',
      },
      totalsDisplay: {
        totalCbmCard: '0.5',
        totalCbmDetail: '0.5',
        totalPurchaseCny: '2000',
        totalPurchaseUsd: '277.78',
        totalBaseDeliveryUsd: '60',
        totalExtraExpensesUsd: '0',
        totalCostUsd: '337.78',
        totalCostUzs: '4120916',
      },
    };
    const oldRevXlsx = await exportShipmentRevisionSnapshotToXlsxBuffer(legacyRevisionSnapshot, 1);
    expect(oldRevXlsx.byteLength).toBeGreaterThan(1000);

    // 3. Новые записи с default_sku / default_weight_kg и sku / weight_kg (десятичная строка Decimal.js)
    const prod = await upsertProduct(
      'user-new',
      {
        name: 'Термос 500мл',
        defaultUnitsPerBox: 24,
        defaultBoxCbm: '0.072',
        defaultPriceCny: '18.5',
        default_sku: 'HX-500',
        default_weight_kg: '12.375',
      },
      db
    );
    expect(prod.default_sku).toBe('HX-500');
    expect(prod.default_weight_kg).toBe('12.375');

    const saved = await upsertShipment(
      'user-new',
      {
        status: 'saved',
        title: 'Поставка с SKU и весом',
        shipmentDate: '2026-12-15',
        cargoRatePerCbm: '130',
        cnyUsdRate: '7.25',
        usdUzsRate: '12200',
        usdUzsSource: 'manual',
        items: [
          {
            productId: prod.id,
            productName: prod.name,
            boxesCount: 5,
            unitsPerBox: 24,
            boxCbm: '0.072',
            unitPriceCny: '18.5',
            sku: 'HX-500',
            weight_kg: '61.875',
          },
        ],
        expenses: [],
      },
      db
    );

    expect(saved.items[0].sku).toBe('HX-500');
    expect(saved.items[0].weight_kg).toBe('61.875');

    const snapshot = JSON.parse(saved.revisions[0].snapshot_json) as ShipmentRevisionSnapshot;
    expect(snapshot.items[0].sku).toBe('HX-500');
    expect(snapshot.items[0].weight_kg).toBe('61.875');

    // Дублирование сохраняет sku и weight_kg
    const duplicated = await duplicateShipment('user-new', saved.shipment.id, { db });
    expect(duplicated?.items[0].sku).toBe('HX-500');
    expect(duplicated?.items[0].weight_kg).toBe('61.875');

    // Excel-экспорт новой поставки работает без ошибок
    const newXlsx = await exportShipmentDetailsToXlsxBuffer(saved);
    expect(newXlsx.byteLength).toBeGreaterThan(1000);

    // Backup/Restore сохраняет default_sku, default_weight_kg, sku, weight_kg
    const exportedBackup = await exportUserBackupJson('user-new', db);
    const validatedBackup = parseAndValidateBackupJson(exportedBackup.jsonText, 'user-new');
    const db2 = createTestDb('compat_restore');
    await restoreUserBackupFromPayload('user-new', validatedBackup.payload, db2);
    const restoredShip = await getShipmentDetails('user-new', saved.shipment.id, { db: db2 });
    expect(restoredShip?.items[0].sku).toBe('HX-500');
    expect(restoredShip?.items[0].weight_kg).toBe('61.875');
  });

  it('локально парсит китайский инвойс .xlsx с шапкой, габаритами, весом, доп. расходом и переносит в черновик', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Invoice CN');
    ws.addRow(['义乌华新贸易有限公司 (Yiwu Huaxin Trading Co., Ltd)']);
    ws.addRow(['发票号: YW-2026-109', '日期: 2026-12-15', '币种: 人民币 (RMB)']);
    ws.addRow(['品名', '货号', '箱数', '装箱数', '数量', '单价(RMB)', '金额', '外箱尺寸', '毛重(KG)']);
    ws.addRow(['304不锈钢保温杯 500ml', 'HX-500', 5, 24, 120, '¥18.50', 2220, '60*40*30cm', '62.5']);
    ws.addRow(['硅胶密封盖', 'HX-CAP', 2, 50, 100, '4.5', 450, '40*30*25cm', '14.2']);
    ws.addRow(['义乌仓库运费', '', '', '', '', '', '80', '', '']);
    ws.addRow(['合计', '', 7, '', 220, '', '2750', '', '76.7']);

    const xlsxBuffer = new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
    const parsed = await parseExcelBufferToInvoice(xlsxBuffer, 'yiwu_invoice_cn.xlsx');

    expect(parsed.format).toBe('xlsx');
    expect(parsed.extraction.documentType).toBe('supplier_invoice');
    expect(parsed.extraction.detectedLanguage).toBe('mixed');
    expect(parsed.extraction.documentNumber).toBe('YW-2026-109');
    expect(parsed.extraction.documentDate).toBe('2026-12-15');
    expect(parsed.extraction.defaultCurrency).toBe('CNY');
    expect(parsed.extraction.declaredGrandTotal).toBe('2750');
    expect(parsed.extraction.items).toHaveLength(2);
    expect(parsed.extraction.expenses).toHaveLength(1);

    expect(parsed.extraction.items[0]).toMatchObject({
      originalName: '304不锈钢保温杯 500ml',
      sku: 'HX-500',
      boxesCount: 5,
      unitsPerBox: 24,
      totalQty: 120,
      unitPrice: '18.5',
      grossWeightKg: '62.5',
      boxLengthCm: 60,
      boxWidthCm: 40,
      boxHeightCm: 30,
    });
    expect(parsed.extraction.expenses[0]).toMatchObject({
      title: '义乌仓库运费',
      amount: '80',
      currency: 'CNY',
    });

    const validated = validateExtractedInvoice(parsed.extraction);
    expect(validated.summary.errorCount).toBe(0);
    expect(validated.summary.computedItemsTotal).toBe('2670');
    expect(validated.summary.computedExpensesInItemsCurrency).toBe('80');

    const transfer = buildShipmentDraftFromSupplierInvoice(validated, {
      userId: 'user-1',
      rates: TEST_RATES,
      userConfirmed: true,
    });
    expect(transfer.draft.items[0].sku).toBe('HX-500');
    expect(transfer.draft.items[0].weight_kg).toBe('62.5');
    expect(transfer.draft.items[0].boxCbmRaw).toBe('0.072');

    // Совместимость с расчётным ядром (Decimal.js + LRM)
    const calc = computeDraftCalculation({ ...transfer.draft, cargoRateRaw: '125' });
    expect(calc.reason).toBeNull();
    expect(calc.calculation!.exact.totalCbm.toNumber()).toBeCloseTo(0.42, 6);
    const upsertInput = buildUpsertInputFromDraft({ ...transfer.draft, cargoRateRaw: '125' }, 'saved');
    expect(upsertInput.items[0].sku).toBe('HX-500');
    expect(upsertInput.items[0].weight_kg).toBe('62.5');
  });

  it('локально парсит CSV (UTF-8 BOM + разделитель ;) на английском/русском и поддерживает ручной маппинг колонок + несколько листов .xlsx', async () => {
    const csv = [
      '\uFEFFSupplier;Shenzhen Bright LED Ltd;;;;;;',
      'Invoice No;CI-EN-55;Date;15.12.2026;Currency;USD;;',
      'Наименование;Артикул;Коробок;Шт/кор;Цена за ед.;Сумма;Объём коробки;Вес брутто',
      'LED Floodlight 50W;BL-50W;10;10;12,50;1250;0,06;115,5',
      'LED Driver 50W;BL-DRV;4;25;6,00;600;0,025;32',
      'Итого;;;;;1850;;147,5',
    ].join('\r\n');

    const csvParsed = parseCsvTextToInvoice(csv, 'commercial_ru_en.csv');
    expect(csvParsed.format).toBe('csv');
    expect(csvParsed.extraction.documentNumber).toBe('CI-EN-55');
    expect(csvParsed.extraction.documentDate).toBe('2026-12-15');
    expect(csvParsed.extraction.supplierName).toBe('Shenzhen Bright LED Ltd');
    expect(csvParsed.extraction.defaultCurrency).toBe('USD');
    expect(csvParsed.extraction.items).toHaveLength(2);
    expect(csvParsed.extraction.items[0].sku).toBe('BL-50W');
    expect(csvParsed.extraction.items[0].unitPrice).toBe('12.5');
    expect(csvParsed.extraction.items[0].grossWeightKg).toBe('115.5');

    // Многостраничный .xlsx + ручное переназначение колонок
    const wb = new ExcelJS.Workbook();
    const coverSheet = wb.addWorksheet('Cover');
    coverSheet.addRow(['Summary Sheet']);
    coverSheet.addRow(['Order Reference: ORD-99']);

    const itemsSheet = wb.addWorksheet('Goods');
    itemsSheet.addRow(['ColA', 'ColB', 'ColC', 'ColD']);
    itemsSheet.addRow(['Custom Lamp', 'CL-01', 20, '15.25']);

    const buf = new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
    const multiParsed = await parseExcelBufferToInvoice(buf, 'multi_sheet.xlsx');
    expect(multiParsed.sheets).toHaveLength(2);

    const customMapping: ColumnMapping = {
      0: 'originalName',
      1: 'sku',
      2: 'totalQty',
      3: 'unitPrice',
    };
    const remapped = extractInvoiceFromSheet({
      fileName: 'multi_sheet.xlsx',
      format: 'xlsx',
      sheet: multiParsed.sheets[1],
      headerRowIndex: 0,
      columnMapping: customMapping,
    });
    expect(remapped.items).toHaveLength(1);
    expect(remapped.items[0]).toMatchObject({
      originalName: 'Custom Lamp',
      sku: 'CL-01',
      totalQty: 20,
      unitPrice: '15.25',
    });
  });

  it('распознаёт локальный Excel-инвойс карго-компании и применяет тариф и сборы к черновику поставки', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Cargo Bill');
    ws.addRow(['SilkRoad Logistics Cargo Waybill']);
    ws.addRow(['Tracking No: UZ-058-901', 'Currency: USD']);
    ws.addRow(['Description', 'Boxes', 'Total CBM', 'Gross Weight (KG)', 'Unit Price (USD/CBM)', 'Amount']);
    ws.addRow(['Cargo Freight Yiwu-Tashkent', 10, '1.20', '210', '145', '174']);
    ws.addRow(['Wooden Crate (Обрешётка)', '', '', '', '', '45']);
    ws.addRow(['Insurance', '', '', '', '', '25']);

    const buf = new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
    const cargoParsed = await parseExcelBufferToInvoice(buf, 'cargo_waybill.xlsx');

    expect(cargoParsed.extraction.documentType).toBe('cargo_invoice');
    expect(cargoParsed.extraction.cargo).not.toBeNull();
    expect(cargoParsed.extraction.cargo?.trackingCode).toBe('UZ-058-901');
    expect(cargoParsed.extraction.cargo?.ratePerCbm).toBe('145');
    expect(cargoParsed.extraction.cargo?.totalCbm).toBe('1.2');
    expect(cargoParsed.extraction.expenses).toHaveLength(2);

    const validatedCargo = validateExtractedInvoice(cargoParsed.extraction);
    expect(validatedCargo.resolvedDocumentType).toBe('cargo_invoice');

    // Базовый черновик поставки поставщика
    const supplierDraft = buildShipmentDraftFromSupplierInvoice(
      validateExtractedInvoice(
        parseCsvTextToInvoice(
          'Item,Boxes,Pcs/Ctn,Unit Price,Box CBM\nSmart Lamp,10,10,50,0.12',
          'sup.csv'
        ).extraction
      ),
      { userId: 'user-1', rates: TEST_RATES, userConfirmed: true }
    ).draft;

    const applied = applyCargoInvoiceToDraft(supplierDraft, validatedCargo, {
      userId: 'user-1',
      userConfirmed: true,
    });

    expect(applied.draft.cargoRateRaw).toBe('145');
    expect(applied.draft.expenses).toHaveLength(2);
    expect(applied.warnings.some((w) => w.code === 'CARGO_CBM_DIFFERS_FROM_ITEMS')).toBe(false);
  });

  it('сохраняет, восстанавливает и очищает черновик импорта в IndexedDB со строгой изоляцией по user_id', async () => {
    const db = createTestDb('draft_store');
    const parsedA = parseCsvTextToInvoice('Item,SKU,Qty,Unit Price\nItem A,A-1,10,5', 'a.csv');
    const parsedB = parseCsvTextToInvoice('Item,SKU,Qty,Unit Price\nItem B,B-1,20,8', 'b.csv');

    const draftA: InvoiceImportDraftRecord = {
      userId: 'user-A',
      sessionId: 'sess-A',
      extraction: parsedA.extraction,
      selectedItemIds: parsedA.extraction.items.map((i) => i.id),
      selectedExpenseIds: [],
      applyCatalogCbmIfMissing: true,
      targetMode: 'new_shipment',
      targetShipmentId: null,
      savedAt: '2026-12-15T10:30:00.000Z',
    };

    const draftB: InvoiceImportDraftRecord = {
      userId: 'user-B',
      sessionId: 'sess-B',
      extraction: parsedB.extraction,
      selectedItemIds: parsedB.extraction.items.map((i) => i.id),
      selectedExpenseIds: [],
      applyCatalogCbmIfMissing: false,
      targetMode: 'new_shipment',
      targetShipmentId: null,
      savedAt: '2026-12-15T10:31:00.000Z',
    };

    await saveInvoiceImportDraft('user-A', draftA, db);
    await saveInvoiceImportDraft('user-B', draftB, db);

    const loadedA = await loadInvoiceImportDraft('user-A', db);
    const loadedB = await loadInvoiceImportDraft('user-B', db);
    const loadedC = await loadInvoiceImportDraft('user-C', db);

    expect(loadedA?.extraction.items[0].originalName).toBe('Item A');
    expect(loadedB?.extraction.items[0].originalName).toBe('Item B');
    expect(loadedC).toBeNull();

    // Очистка черновика A не затрагивает B
    await clearInvoiceImportDraft('user-A', db);
    expect(await loadInvoiceImportDraft('user-A', db)).toBeNull();
    expect((await loadInvoiceImportDraft('user-B', db))?.extraction.items[0].sku).toBe('B-1');
  });
});
