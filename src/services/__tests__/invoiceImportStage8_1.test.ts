import { describe, expect, it } from 'vitest';
import {
  normalizeInvoiceCurrency,
  normalizeInvoiceDecimalString,
  parseDimensionsCmFromText,
  parseRawInvoiceExtraction,
} from '../../core/invoiceImportSchema';
import type { DbCategory, DbProduct, DbSupplier } from '../../db/cargoDb';
import type { ExchangeRates } from '../../types/cargo';
import type { RawInvoiceExtraction } from '../../types/invoiceImport';
import {
  buildUpsertInputFromDraft,
  computeDraftCalculation,
} from '../../utils/shipmentHelpers';
import {
  filterCatalogByUser,
  type UserCatalogSnapshot,
} from '../invoiceCatalogMatcher';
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

function makeCatalog(userId = 'user-1'): UserCatalogSnapshot {
  const now = '2026-12-15T09:00:00.000Z';
  const categories: DbCategory[] = [
    {
      id: 'cat-1',
      user_id: userId,
      name: 'Посуда и термосы',
      version: 1,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    },
    {
      id: 'cat-other',
      user_id: 'other-user',
      name: 'Чужая категория',
      version: 1,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    },
  ];

  const suppliers: DbSupplier[] = [
    {
      id: 'sup-1',
      user_id: userId,
      name: 'Yiwu Huaxin Trading Co., Ltd',
      contact_info: 'WeChat: huaxin_yw',
      notes: '',
      version: 1,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    },
    {
      id: 'sup-deleted',
      user_id: userId,
      name: 'Удалённый поставщик',
      contact_info: '',
      notes: '',
      version: 1,
      created_at: now,
      updated_at: now,
      deleted_at: now,
    },
    {
      id: 'sup-other',
      user_id: 'other-user',
      name: 'Yiwu Huaxin Trading Co., Ltd',
      contact_info: '',
      notes: '',
      version: 1,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    },
  ];

  const products: DbProduct[] = [
    {
      id: 'prod-1',
      user_id: userId,
      name: 'Термос нержавеющий 500мл (HX-500)',
      category_id: 'cat-1',
      category_name_cache: 'Посуда и термосы',
      default_supplier_id: 'sup-1',
      default_units_per_box: 24,
      default_box_cbm: '0.072',
      default_price_cny: '18.5',
      default_price_currency: 'CNY',
      default_price_value: '18.5',
      default_length_cm: 60,
      default_width_cm: 40,
      default_height_cm: 30,
      notes: 'SKU HX-500, вакуумная колба',
      version: 1,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    },
    {
      id: 'prod-deleted',
      user_id: userId,
      name: 'Удалённый товар HX-500',
      category_id: 'cat-1',
      category_name_cache: 'Посуда и термосы',
      default_supplier_id: 'sup-1',
      default_units_per_box: 10,
      default_box_cbm: '0.999',
      default_price_cny: '10',
      version: 1,
      created_at: now,
      updated_at: now,
      deleted_at: now,
    },
    {
      id: 'prod-other',
      user_id: 'other-user',
      name: 'Чужой товар HX-500',
      category_id: 'cat-other',
      category_name_cache: 'Чужая категория',
      default_supplier_id: 'sup-other',
      default_units_per_box: 50,
      default_box_cbm: '0.888',
      default_price_cny: '99',
      version: 1,
      created_at: now,
      updated_at: now,
      deleted_at: null,
    },
  ];

  return { userId, products, suppliers, categories };
}

describe('Подэтап 8.1: Нормализация, Zod-схемы, валидатор инвойсов и адаптер в черновик', () => {
  it('нормализует китайские/английские числа, валюты и габариты через CalcDecimal и проверяет Zod-схему', () => {
    expect(normalizeInvoiceDecimalString('￥１，２５０．５０')).toBe('1250.5');
    expect(normalizeInvoiceDecimalString('RMB 38.50元')).toBe('38.5');
    expect(normalizeInvoiceDecimalString('1 250,75')).toBe('1250.75');
    expect(normalizeInvoiceDecimalString('0.085 CBM')).toBe('0.085');
    expect(normalizeInvoiceDecimalString('abc')).toBeNull();

    expect(normalizeInvoiceCurrency(null, '人民币').currency).toBe('CNY');
    expect(normalizeInvoiceCurrency(null, '¥').currency).toBe('CNY');
    expect(normalizeInvoiceCurrency(null, 'US$').currency).toBe('USD');
    expect(normalizeInvoiceCurrency(null, '美金').currency).toBe('USD');
    expect(normalizeInvoiceCurrency(null, 'сум').currency).toBe('UZS');
    expect(normalizeInvoiceCurrency(null, 'EUR €')).toEqual({
      currency: null,
      unsupportedText: 'EUR €',
    });

    expect(parseDimensionsCmFromText('60*40*30cm')).toEqual({
      lengthCm: 60,
      widthCm: 40,
      heightCm: 30,
    });
    expect(parseDimensionsCmFromText('500×400×300mm')).toEqual({
      lengthCm: 50,
      widthCm: 40,
      heightCm: 30,
    });
    expect(parseDimensionsCmFromText('0.5x0.4x0.3m')).toEqual({
      lengthCm: 50,
      widthCm: 40,
      heightCm: 30,
    });

    expect(() => parseRawInvoiceExtraction({ id: '', sourceFiles: [] })).toThrow(
      /Некорректная структура извлечённого инвойса/i
    );
  });

  it('валидирует китайский инвойс поставщика (zh-Hans), сопоставляет с каталогом по user_id и переносит в черновик с расчётом через ядро', () => {
    const extraction: RawInvoiceExtraction = {
      id: 'imp-cn-1',
      sourceFormat: 'image',
      sourceFiles: [
        { pageNumber: 1, fileName: 'invoice_p1.jpg', format: 'image' },
        { pageNumber: 2, fileName: 'invoice_p2.jpg', format: 'image' },
      ],
      detectedLanguage: 'zh',
      documentType: 'supplier_invoice',
      documentNumber: 'YW-2026-088',
      documentDate: '2026-12-15',
      supplierName: 'Yiwu Huaxin Trading Co., Ltd',
      defaultCurrency: null,
      rawDefaultCurrencyText: '人民币 (RMB)',
      declaredGrandTotal: '2750',
      items: [
        {
          id: 'item-cn-1',
          sourcePage: 1,
          originalName: '304不锈钢保温杯 500ml',
          translatedName: 'Термос 500мл',
          sku: 'HX-500',
          boxesCount: 5,
          unitsPerBox: 24,
          totalQty: 120,
          unitPrice: '¥18.50',
          lineTotal: '2220',
          // В инвойсе нет CBM — должен подтянуться из каталога user-1 (0.072 м³)
          grossWeightKg: '62.5kg',
          confidence: 0.94,
        },
        {
          id: 'item-cn-2',
          sourcePage: 2,
          originalName: '硅胶密封圈配件',
          translatedName: 'Силиконовая крышка-заглушка',
          sku: 'HX-CAP',
          boxesCount: 2,
          unitsPerBox: 50,
          totalQty: 100,
          unitPrice: '4.50',
          lineTotal: '450',
          dimensionsRaw: '40*30*25cm',
          grossWeightKg: '14',
          confidence: 0.91,
        },
      ],
      expenses: [
        {
          id: 'exp-cn-1',
          title: '义乌仓库短途运费 (Доставка до склада карго)',
          amount: '80元',
          rawCurrencyText: '元',
          sourcePage: 2,
          confidence: 0.92,
        },
      ],
      extractedAt: '2026-12-15T10:15:00.000Z',
    };

    const catalog = makeCatalog('user-1');
    const scoped = filterCatalogByUser(catalog);
    expect(scoped.products).toHaveLength(1);
    expect(scoped.suppliers).toHaveLength(1);

    const validated = validateExtractedInvoice(extraction, { catalog });
    expect(validated.resolvedDocumentType).toBe('supplier_invoice');
    expect(validated.summary.errorCount).toBe(0);
    expect(validated.summary.computedItemsTotal).toBe('2670');
    expect(validated.summary.computedExpensesInItemsCurrency).toBe('80');
    expect(validated.documentSupplierMatch?.supplierId).toBe('sup-1');

    // Первая позиция сматчилась по SKU с товаром user-1 (не с чужим и не с удалённым!)
    expect(validated.items[0].catalogMatch?.productId).toBe('prod-1');
    expect(validated.items[0].catalogMatch?.catalogBoxCbm).toBe('0.072');
    expect(validated.items[0].issues.some((i) => i.code === 'CATALOG_CBM_AVAILABLE')).toBe(true);

    // Вторая позиция получила CBM из габаритов 40*30*25 / 1_000_000 = 0.03
    expect(validated.items[1].resolvedBoxCbm).toBe('0.03');
    expect(validated.items[1].resolvedTotalCbm).toBe('0.06');

    // Без явного подтверждения перенос запрещён
    expect(() =>
      buildShipmentDraftFromSupplierInvoice(validated, {
        userId: 'user-1',
        rates: TEST_RATES,
        userConfirmed: false,
      })
    ).toThrow(/подтверждения пользователя/i);

    // С подтверждением переносим в ShipmentEditorDraftRecord
    const transfer = buildShipmentDraftFromSupplierInvoice(validated, {
      userId: 'user-1',
      rates: TEST_RATES,
      userConfirmed: true,
      applyCatalogCbmIfMissing: true,
    });

    expect(transfer.appliedItemsCount).toBe(2);
    expect(transfer.appliedExpensesCount).toBe(1);
    expect(transfer.draft.items[0].productId).toBe('prod-1');
    expect(transfer.draft.items[0].boxCbmRaw).toBe('0.072');
    expect(transfer.draft.items[0].productName).toBe('Термос 500мл');
    expect(transfer.draft.items[0].sku).toBe('HX-500');
    expect(transfer.draft.items[0].weight_kg).toBe('62.5');
    expect(transfer.logisticsMetaByItemId[transfer.draft.items[0].id]).toMatchObject({
      sku: 'HX-500',
      weightKg: '62.5',
    });

    // Проверяем полную совместимость с существующим математическим ядром (Decimal.js + LRM)
    const draftWithRate = { ...transfer.draft, cargoRateRaw: '125' };
    const calcResult = computeDraftCalculation(draftWithRate);
    expect(calcResult.reason).toBeNull();
    expect(calcResult.calculation).not.toBeNull();
    // Общий объём: 5 * 0.072 + 2 * 0.03 = 0.36 + 0.06 = 0.42 CBM
    expect(calcResult.calculation!.exact.totalCbm.toNumber()).toBeCloseTo(0.42, 6);
    expect(calcResult.calculation!.items[0].displayUnitPrices.landedUsd).not.toBeNull();
    expect(calcResult.calculation!.items[0].displayUnitPrices.landedUzs).not.toBeNull();

    // И проверка buildUpsertInputFromDraft для сохранения
    const upsertInput = buildUpsertInputFromDraft(draftWithRate, 'saved');
    expect(upsertInput.items).toHaveLength(2);
    expect(upsertInput.items[0].sku).toBe('HX-500');
    expect(upsertInput.items[0].weight_kg).toBe('62.5');
    expect(upsertInput.expenses).toHaveLength(1);
  });

  it('валидирует английский Commercial Invoice + Packing List в USD и корректно переносит в черновик', () => {
    const extraction: RawInvoiceExtraction = {
      id: 'imp-en-1',
      sourceFormat: 'pdf',
      sourceFiles: [
        { pageNumber: 1, fileName: 'Commercial_Invoice_EN.pdf', format: 'pdf' },
        { pageNumber: 2, fileName: 'Commercial_Invoice_EN.pdf', format: 'pdf' },
      ],
      detectedLanguage: 'en',
      documentType: 'unknown',
      documentNumber: 'CI-2026-410',
      documentDate: '2026-12-10',
      supplierName: 'Shenzhen Bright LED Tech Ltd',
      defaultCurrency: 'USD',
      declaredGrandTotal: '1850.00',
      items: [
        {
          id: 'en-item-1',
          sourcePage: 1,
          originalName: 'LED Floodlight 50W IP66',
          sku: 'BL-50W-IP66',
          boxesCount: 10,
          unitsPerBox: 10,
          totalQty: 100,
          unitPrice: '$12.50',
          lineTotal: '1,250.00',
          boxLengthCm: 50,
          boxWidthCm: 40,
          boxHeightCm: 30,
          boxCbm: '0.06',
          totalCbm: '0.60',
          grossWeightKg: '115',
          confidence: 0.96,
        },
        {
          id: 'en-item-2',
          sourcePage: 2,
          originalName: 'LED Driver 50W Waterproof',
          sku: 'BL-DRV-50',
          boxesCount: 4,
          unitsPerBox: 25,
          totalQty: 100,
          unitPrice: '6.00',
          lineTotal: '600.00',
          boxCbm: '0.025',
          totalCbm: '0.10',
          grossWeightKg: '32',
          confidence: 0.95,
        },
      ],
      expenses: [],
      extractedAt: '2026-12-15T10:16:00.000Z',
    };

    const validated = validateExtractedInvoice(extraction);
    expect(validated.resolvedDocumentType).toBe('supplier_invoice');
    expect(validated.summary.errorCount).toBe(0);
    expect(validated.summary.warningCount).toBe(0);
    expect(validated.summary.itemsCurrency).toBe('USD');
    expect(validated.summary.computedItemsTotal).toBe('1850');
    expect(validated.summary.computedTotalCbm).toBe('0.7');
    expect(validated.summary.computedTotalWeightKg).toBe('147');

    const transfer = buildShipmentDraftFromSupplierInvoice(validated, {
      userId: 'user-1',
      rates: TEST_RATES,
      userConfirmed: true,
    });
    expect(transfer.draft.items[0].priceCurrency).toBe('USD');
    expect(transfer.draft.items[0].priceValueRaw).toBe('12.5');
    expect(transfer.draft.items[0].isManualCbmOverride).toBe(false);
    expect(transfer.draft.shipmentDate).toBe('2026-12-10');
  });

  it('обнаруживает ловушку «цена за коробку вместо штуки», расхождение сумм, упаковки, CBM, дубли и низкую уверенность', () => {
    const extraction: RawInvoiceExtraction = {
      id: 'imp-problems-1',
      sourceFormat: 'image',
      sourceFiles: [
        { pageNumber: 1, fileName: 'blurry_p1.jpg', format: 'image' },
        { pageNumber: 2, fileName: 'blurry_p2.jpg', format: 'image' },
      ],
      detectedLanguage: 'mixed',
      documentType: 'supplier_invoice',
      declaredGrandTotal: '2500',
      items: [
        // 1. Ловушка: цена указана за коробку (5 кор × 240 = 1200), а штук 100
        {
          id: 'prob-per-box',
          sourcePage: 1,
          originalName: 'Зарядный кабель Type-C (упаковка 20 шт)',
          sku: 'CBL-20',
          boxesCount: 5,
          unitsPerBox: 20,
          totalQty: 100,
          unitPrice: '240',
          currency: 'CNY',
          lineTotal: '1200',
          boxCbm: '0.04',
          confidence: 0.88,
        },
        // 2. Противоречие упаковки (3 × 10 != 35), расхождение суммы и габаритов с CBM, низкая уверенность
        {
          id: 'prob-mismatch',
          sourcePage: 1,
          originalName: 'Наушники TWS X1',
          sku: 'TWS-X1',
          boxesCount: 3,
          unitsPerBox: 10,
          totalQty: 35,
          unitPrice: '25',
          currency: 'CNY',
          lineTotal: '999',
          boxLengthCm: 50,
          boxWidthCm: 40,
          boxHeightCm: 30, // 0.06 м³, а указано 0.095 м³
          boxCbm: '0.095',
          totalCbm: '0.50', // 3 * 0.095 = 0.285 != 0.50
          confidence: 0.62,
        },
        // 3. Дубль первой позиции на стыке фото + неподдерживаемая валюта EUR + нет разбивки по коробкам
        {
          id: 'prob-dup',
          sourcePage: 2,
          originalName: 'Зарядный кабель Type-C (упаковка 20 шт)',
          sku: 'CBL-20',
          totalQty: 40,
          unitPrice: '240',
          rawCurrencyText: 'EUR',
          confidence: 0.9,
        },
      ],
      expenses: [],
      extractedAt: '2026-12-15T10:18:00.000Z',
    };

    const validated = validateExtractedInvoice(extraction);

    // Проверка ловушки цены за коробку
    const perBoxItem = validated.items[0];
    expect(perBoxItem.inferredPriceBasis).toBe('per_box');
    expect(perBoxItem.issues.some((i) => i.code === 'PRICE_LIKELY_PER_BOX')).toBe(true);

    // Адаптер при переносе автоматически пересчитает цену за 1 шт (240 / 20 = 12) через CalcDecimal
    const transferPerBox = buildShipmentDraftFromSupplierInvoice(validated, {
      userId: 'user-1',
      rates: TEST_RATES,
      userConfirmed: true,
      selectedItemIds: ['prob-per-box'],
    });
    expect(transferPerBox.draft.items[0].priceValueRaw).toBe('12');

    // Проверка всех конфликтов второй позиции
    const mismatchCodes = validated.items[1].issues.map((i) => i.code);
    expect(mismatchCodes).toContain('PACKAGING_QTY_MISMATCH');
    expect(mismatchCodes).toContain('LINE_TOTAL_MISMATCH');
    expect(mismatchCodes).toContain('DIMENSIONS_CBM_MISMATCH');
    expect(mismatchCodes).toContain('TOTAL_CBM_MISMATCH');
    expect(mismatchCodes).toContain('LOW_CONFIDENCE');

    // Проверка третьей позиции (дубль, нет разбивки коробок, нет CBM, неподдерживаемая валюта)
    const dupCodes = validated.items[2].issues.map((i) => i.code);
    expect(dupCodes).toContain('DUPLICATE_LINE_CANDIDATE');
    expect(dupCodes).toContain('MISSING_PACKAGING_BREAKDOWN');
    expect(dupCodes).toContain('MISSING_CBM');
    expect(dupCodes).toContain('UNSUPPORTED_CURRENCY');

    expect(validated.summary.errorCount).toBeGreaterThanOrEqual(2);
    expect(validated.summary.warningCount).toBeGreaterThanOrEqual(6);
  });

  it('различает инвойс карго-компании (по CBM и по весу), сверяет объём с поставкой и применяет к черновику без изменения формул', () => {
    // 1. Сначала создаём черновик поставки поставщика с общим CBM = 1.00 м³
    const supplierValidated = validateExtractedInvoice({
      id: 'sup-base',
      sourceFormat: 'xlsx',
      sourceFiles: [{ pageNumber: 1, fileName: 'order.xlsx', sheetName: 'Sheet1', format: 'xlsx' }],
      detectedLanguage: 'en',
      documentType: 'supplier_invoice',
      defaultCurrency: 'CNY',
      items: [
        {
          id: 's1',
          originalName: 'Smart Lamp',
          boxesCount: 10,
          unitsPerBox: 10,
          totalQty: 100,
          unitPrice: '50',
          lineTotal: '5000',
          boxCbm: '0.1',
          totalCbm: '1.0',
        },
      ],
      expenses: [],
      extractedAt: '2026-12-15T10:20:00.000Z',
    });

    const baseDraft = buildShipmentDraftFromSupplierInvoice(supplierValidated, {
      userId: 'user-1',
      rates: TEST_RATES,
      userConfirmed: true,
    }).draft;

    // 2. Карго-инвойс по CBM ($140/CBM) с расхождением объёма (1.25 CBM vs 1.00 CBM) + обрешётка и страховка
    const cargoCbmValidated = validateExtractedInvoice({
      id: 'cargo-1',
      sourceFormat: 'image',
      sourceFiles: [{ pageNumber: 1, fileName: 'cargo_waybill.jpg', format: 'image' }],
      detectedLanguage: 'zh',
      documentType: 'unknown',
      cargo: {
        carrierName: 'SilkRoad Cargo 058',
        trackingCode: 'UZ-058-771',
        totalBoxes: 10,
        totalCbm: '1.25',
        totalWeightKg: '210',
        ratePerCbm: '140',
        rateCurrency: 'USD',
        declaredFreightTotal: '175',
      },
      items: [],
      expenses: [
        { id: 'ce-1', title: '打木架 (Обрешётка)', amount: '180', rawCurrencyText: 'RMB' },
        { id: 'ce-2', title: 'Insurance (Страховка)', amount: '35', currency: 'USD' },
      ],
      extractedAt: '2026-12-15T10:21:00.000Z',
    });

    expect(cargoCbmValidated.resolvedDocumentType).toBe('cargo_invoice');
    expect(cargoCbmValidated.summary.errorCount).toBe(0);

    // Изоляция по userId: нельзя применить карго-инвойс к чужому черновику
    expect(() =>
      applyCargoInvoiceToDraft(baseDraft, cargoCbmValidated, {
        userId: 'other-user',
        userConfirmed: true,
      })
    ).toThrow(/Нет доступа/i);

    const appliedCbm = applyCargoInvoiceToDraft(baseDraft, cargoCbmValidated, {
      userId: 'user-1',
      userConfirmed: true,
    });

    expect(appliedCbm.draft.cargoRateRaw).toBe('140');
    expect(appliedCbm.draft.expenses).toHaveLength(2);
    expect(appliedCbm.draft.expenses[0]).toMatchObject({
      title: '打木架 (Обрешётка)',
      amountRaw: '180',
      currency: 'CNY',
    });
    expect(appliedCbm.warnings.some((w) => w.code === 'CARGO_CBM_DIFFERS_FROM_ITEMS')).toBe(true);
    // Исходный черновик не мутирован
    expect(baseDraft.cargoRateRaw).toBe('');
    expect(baseDraft.expenses).toHaveLength(0);

    // 3. Карго-инвойс по весу ($3.5/кг × 200 кг = $700) — переносится в доп. расходы без изменения CBM-формул ядра
    const cargoWeightValidated = validateExtractedInvoice({
      id: 'cargo-weight-1',
      sourceFormat: 'pdf',
      sourceFiles: [{ pageNumber: 1, fileName: 'cargo_kg.pdf', format: 'pdf' }],
      detectedLanguage: 'en',
      documentType: 'cargo_invoice',
      cargo: {
        carrierName: 'FastAir Cargo',
        totalWeightKg: '200',
        ratePerKg: '3.5',
        rateCurrency: 'USD',
        declaredFreightTotal: '700',
      },
      items: [],
      expenses: [],
      extractedAt: '2026-12-15T10:22:00.000Z',
    });

    expect(
      cargoWeightValidated.cargo?.issues.some((i) => i.code === 'CARGO_WEIGHT_PRICED_ONLY')
    ).toBe(true);

    const appliedWeight = applyCargoInvoiceToDraft(baseDraft, cargoWeightValidated, {
      userId: 'user-1',
      userConfirmed: true,
    });
    expect(appliedWeight.draft.cargoRateRaw).toBe('');
    expect(appliedWeight.draft.expenses).toHaveLength(1);
    expect(appliedWeight.draft.expenses[0]).toMatchObject({
      title: 'Доставка карго (по весу)',
      amountRaw: '700',
      currency: 'USD',
    });

    // Считаем через существующий калькулятор: 5000 CNY / 7.25 + 700 USD распределяются корректно
    const calcAfterWeight = computeDraftCalculation(appliedWeight.draft);
    expect(calcAfterWeight.reason).toBeNull();
    expect(calcAfterWeight.calculation!.totalsDisplay.totalExtraExpensesUsd.toNumber()).toBe(700);
  });
});
