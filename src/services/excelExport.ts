import type ExcelJS from 'exceljs';
import { CalcDecimal, roundCbmForDetail, roundForDisplay } from '../core/calculator';
import type { DbShipment, DbShipmentExpense, DbShipmentItem } from '../db/cargoDb';
import {
  getShipmentDetails,
  listShipments,
  type ShipmentDetails,
  type ShipmentRevisionItemSnapshot,
  type ShipmentRevisionSnapshot,
} from '../db/shipmentsRepo';
import { calculateDbShipmentRecords } from './shipmentCalculationAdapter';
import type { UsdUzsSource } from '../types/cargo';

const FMT_CURRENCY_DEC = '#,##0.00';
const FMT_UZS = '#,##0';
const FMT_CBM = '0.000000';
const FMT_RATE = '0.0000';
const FMT_INT = '#,##0';
const FMT_PERCENT = '0.00%';

function formatStatusRu(status: DbShipment['status']): string {
  return status === 'saved' ? 'Сохранена' : 'Черновик';
}

function formatUsdUzsSourceRu(source: UsdUzsSource): string {
  if (source === 'cbu') return 'ЦБ РУз';
  if (source === 'market') return 'Индикативный';
  return 'Ручной';
}

function toSafeNumber(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  try {
    const d = new CalcDecimal(value);
    return d.isFinite() ? d.toNumber() : null;
  } catch {
    return null;
  }
}

function formatBoxDimensionsLabel(item: DbShipmentItem): string {
  if (
    typeof item.box_length_cm === 'number' &&
    item.box_length_cm > 0 &&
    typeof item.box_width_cm === 'number' &&
    item.box_width_cm > 0 &&
    typeof item.box_height_cm === 'number' &&
    item.box_height_cm > 0
  ) {
    return `${item.box_length_cm} × ${item.box_width_cm} × ${item.box_height_cm}`;
  }
  return '—';
}

function sanitizeFileSegment(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 60);
  return cleaned || 'postavka';
}

function styleHeaderRow(row: ExcelJS.Row) {
  row.font = { bold: true, color: { argb: 'FF0F172A' } };
  row.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFF1F5F9' },
  };
  row.alignment = { vertical: 'middle', wrapText: true };
  row.height = 24;
}

function styleTotalsRow(row: ExcelJS.Row) {
  row.font = { bold: true, color: { argb: 'FF0F172A' } };
  row.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FFEFF6FF' },
  };
  row.border = {
    top: { style: 'thin', color: { argb: 'FF94A3B8' } },
    bottom: { style: 'double', color: { argb: 'FF64748B' } },
  };
  row.height = 22;
}

async function createWorkbook(): Promise<ExcelJS.Workbook> {
  const mod = await import('exceljs');
  const ExcelCtor =
    (mod as unknown as { default?: typeof ExcelJS; Workbook?: typeof ExcelJS.Workbook })
      .default?.Workbook ??
    (mod as unknown as { Workbook?: typeof ExcelJS.Workbook }).Workbook;
  if (!ExcelCtor) {
    throw new Error('Не удалось инициализировать модуль ExcelJS.');
  }
  const workbook = new ExcelCtor();
  workbook.creator = 'Cargo Calculator';
  workbook.created = new Date();
  return workbook;
}

function countUniqueSuppliers(items: DbShipmentItem[]): number {
  const set = new Set<string>();
  for (const item of items) {
    if (item.supplier_id) {
      set.add(`id:${item.supplier_id}`);
    } else if (item.supplier_name && item.supplier_name.trim()) {
      set.add(`name:${item.supplier_name.trim().toLowerCase()}`);
    }
  }
  return set.size;
}

function countTotalUnits(items: DbShipmentItem[]): number {
  return items.reduce((sum, item) => sum + item.boxes_count * item.units_per_box, 0);
}

/**
 * Генерирует .xlsx-файл с подробным расчётом одной поставки:
 * - Лист «Сводка поставки» (параметры, курсы, итоги)
 * - Лист «Позиции товаров» (все 4 цены за единицу и LRM-распределённые суммы)
 * - Лист «Доп. расходы» (расходы в CNY, USD, UZS и их USD-эквивалент)
 */
export async function exportShipmentDetailsToXlsxBuffer(
  details: ShipmentDetails
): Promise<Uint8Array> {
  const workbook = await createWorkbook();
  const { shipment, items, expenses, revisions } = details;
  const calculation =
    details.calculation ?? calculateDbShipmentRecords(shipment, items, expenses);

  const latestRevision =
    revisions.length > 0
      ? Math.max(...revisions.map((r) => r.revision_number))
      : shipment.status === 'saved'
        ? shipment.version
        : 0;

  // --------------------------------------------------------------------------
  // Лист 1: Сводка поставки
  // --------------------------------------------------------------------------
  const summarySheet = workbook.addWorksheet('Сводка поставки');
  summarySheet.columns = [
    { header: 'Параметр', key: 'label', width: 38 },
    { header: 'Значение', key: 'value', width: 34 },
  ];
  styleHeaderRow(summarySheet.getRow(1));

  const cnyRateNum = toSafeNumber(shipment.cny_usd_rate);
  const uzsRateNum = toSafeNumber(shipment.usd_uzs_rate);
  const cargoRateNum = toSafeNumber(shipment.cargo_rate_per_cbm);
  const totalCbmNum = calculation
    ? calculation.totalsDisplay.totalCbmDetail.toNumber()
    : toSafeNumber(shipment.total_cbm);

  const summaryRows: Array<{ label: string; value: string | number | null; numFmt?: string }> = [
    { label: 'Название / номер поставки', value: shipment.title || 'Черновик без названия' },
    { label: 'Дата поставки', value: shipment.shipment_date || 'Не указана' },
    { label: 'Статус', value: formatStatusRu(shipment.status) },
    { label: 'Ревизия', value: latestRevision > 0 ? `v${latestRevision}` : 'Черновик' },
    { label: 'Позиций товаров', value: items.length, numFmt: FMT_INT },
    { label: 'Поставщиков', value: countUniqueSuppliers(items), numFmt: FMT_INT },
    { label: 'Всего единиц товара (шт)', value: countTotalUnits(items), numFmt: FMT_INT },
    { label: 'Тариф карго (USD / CBM)', value: cargoRateNum, numFmt: FMT_CURRENCY_DEC },
    { label: 'Курс CNY/USD (CNY за 1 USD)', value: cnyRateNum, numFmt: FMT_RATE },
    {
      label: `Курс USD/UZS (${formatUsdUzsSourceRu(shipment.usd_uzs_source)})`,
      value: uzsRateNum,
      numFmt: FMT_CURRENCY_DEC,
    },
    { label: 'Общий объём (CBM)', value: totalCbmNum, numFmt: FMT_CBM },
    {
      label: 'Закупка товара (CNY)',
      value: calculation ? calculation.totalsDisplay.totalPurchaseCny.toNumber() : null,
      numFmt: FMT_CURRENCY_DEC,
    },
    {
      label: 'Закупка товара (USD)',
      value: calculation ? calculation.totalsDisplay.totalPurchaseUsd.toNumber() : null,
      numFmt: FMT_CURRENCY_DEC,
    },
    {
      label: 'Базовая доставка карго (USD)',
      value: calculation ? calculation.totalsDisplay.totalBaseDeliveryUsd.toNumber() : null,
      numFmt: FMT_CURRENCY_DEC,
    },
    {
      label: 'Дополнительные расходы (USD)',
      value: calculation ? calculation.totalsDisplay.totalExtraExpensesUsd.toNumber() : null,
      numFmt: FMT_CURRENCY_DEC,
    },
    {
      label: 'Итоговая себестоимость (USD)',
      value: calculation
        ? calculation.totalsDisplay.totalCostUsd.toNumber()
        : toSafeNumber(shipment.total_cost_usd),
      numFmt: FMT_CURRENCY_DEC,
    },
    {
      label: 'Итоговая себестоимость (UZS)',
      value: calculation
        ? calculation.totalsDisplay.totalCostUzs.toNumber()
        : toSafeNumber(shipment.total_cost_uzs),
      numFmt: FMT_UZS,
    },
    { label: 'Примечания', value: shipment.notes || '—' },
  ];

  for (const entry of summaryRows) {
    const added = summarySheet.addRow({
      label: entry.label,
      value: entry.value ?? '—',
    });
    if (entry.numFmt && typeof entry.value === 'number') {
      added.getCell('value').numFmt = entry.numFmt;
    }
  }

  // --------------------------------------------------------------------------
  // Лист 2: Позиции товаров (4 цены за единицу + LRM-распределение)
  // --------------------------------------------------------------------------
  const itemsSheet = workbook.addWorksheet('Позиции товаров', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  itemsSheet.columns = [
    { header: '№', key: 'index', width: 6 },
    { header: 'Товар', key: 'productName', width: 28 },
    { header: 'Категория', key: 'categoryName', width: 18 },
    { header: 'Поставщик', key: 'supplierName', width: 22 },
    { header: 'Коробок', key: 'boxesCount', width: 11 },
    { header: 'Шт/кор', key: 'unitsPerBox', width: 11 },
    { header: 'Всего шт', key: 'totalUnits', width: 12 },
    { header: 'Габариты (Д×Ш×В см)', key: 'dimensions', width: 20 },
    { header: 'CBM 1 кор.', key: 'boxCbm', width: 14 },
    { header: 'Объём (CBM)', key: 'totalCbm', width: 14 },
    { header: 'Доля CBM', key: 'cbmShare', width: 12 },
    { header: 'Закуп 1 шт (CNY)', key: 'unitPurchaseCny', width: 17 },
    { header: 'Закуп 1 шт (USD)', key: 'unitPurchaseUsd', width: 17 },
    { header: 'Себест. 1 шт (USD)', key: 'unitLandedUsd', width: 18 },
    { header: 'Себест. 1 шт (UZS)', key: 'unitLandedUzs', width: 20 },
    { header: 'Закуп всего (CNY)', key: 'totalPurchaseCny', width: 18 },
    { header: 'Закуп всего (USD)', key: 'totalPurchaseUsd', width: 18 },
    { header: 'Доставка карго (USD)', key: 'baseDeliveryUsd', width: 20 },
    { header: 'Доп. расходы (USD)', key: 'extraExpensesUsd', width: 19 },
    { header: 'Итого себест. (USD)', key: 'totalCostUsd', width: 20 },
    { header: 'Итого себест. (UZS)', key: 'totalCostUzs', width: 22 },
  ];
  styleHeaderRow(itemsSheet.getRow(1));

  const calcItemsById = new Map((calculation?.items ?? []).map((ci) => [ci.exact.id, ci]));

  let sumBoxes = 0;
  let sumTotalUnits = 0;
  let sumExactCbm = new CalcDecimal(0);

  items.forEach((item, idx) => {
    const calcItem = calcItemsById.get(item.id);
    const totalUnits = item.boxes_count * item.units_per_box;
    const itemBoxCbm = toSafeNumber(item.box_cbm) ?? 0;
    const itemTotalCbm = calcItem
      ? calcItem.allocated.totalCbmDetail.toNumber()
      : new CalcDecimal(item.boxes_count)
          .mul(item.box_cbm)
          .toDecimalPlaces(6, CalcDecimal.ROUND_HALF_UP)
          .toNumber();

    sumBoxes += item.boxes_count;
    sumTotalUnits += totalUnits;
    sumExactCbm = sumExactCbm.plus(
      calcItem ? calcItem.exact.totalCbm : new CalcDecimal(item.boxes_count).mul(item.box_cbm)
    );

    const unitPurchaseCny = calcItem?.displayUnitPrices.purchaseCny
      ? calcItem.displayUnitPrices.purchaseCny.toNumber()
      : toSafeNumber(item.unit_price_cny);
    const unitPurchaseUsd = calcItem?.displayUnitPrices.purchaseUsd
      ? calcItem.displayUnitPrices.purchaseUsd.toNumber()
      : null;
    const unitLandedUsd = calcItem?.displayUnitPrices.landedUsd
      ? calcItem.displayUnitPrices.landedUsd.toNumber()
      : null;
    const unitLandedUzs = calcItem?.displayUnitPrices.landedUzs
      ? calcItem.displayUnitPrices.landedUzs.toNumber()
      : null;

    const row = itemsSheet.addRow({
      index: idx + 1,
      productName: item.product_name || 'Без названия',
      categoryName: item.category_name || 'Без категории',
      supplierName: item.supplier_name || 'Не указан',
      boxesCount: item.boxes_count,
      unitsPerBox: item.units_per_box,
      totalUnits,
      dimensions: formatBoxDimensionsLabel(item),
      boxCbm: itemBoxCbm,
      totalCbm: itemTotalCbm,
      cbmShare: calcItem ? calcItem.exact.cbmShare.toNumber() : null,
      unitPurchaseCny,
      unitPurchaseUsd,
      unitLandedUsd,
      unitLandedUzs,
      totalPurchaseCny: calcItem ? calcItem.allocated.purchaseCny.toNumber() : null,
      totalPurchaseUsd: calcItem ? calcItem.allocated.purchaseUsd.toNumber() : null,
      baseDeliveryUsd: calcItem ? calcItem.allocated.baseDeliveryUsd.toNumber() : null,
      extraExpensesUsd: calcItem ? calcItem.allocated.extraExpensesUsd.toNumber() : null,
      totalCostUsd: calcItem ? calcItem.allocated.totalCostUsd.toNumber() : null,
      totalCostUzs: calcItem ? calcItem.allocated.totalCostUzs.toNumber() : null,
    });

    row.getCell('index').numFmt = FMT_INT;
    row.getCell('boxesCount').numFmt = FMT_INT;
    row.getCell('unitsPerBox').numFmt = FMT_INT;
    row.getCell('totalUnits').numFmt = FMT_INT;
    row.getCell('boxCbm').numFmt = FMT_CBM;
    row.getCell('totalCbm').numFmt = FMT_CBM;
    if (calcItem) {
      row.getCell('cbmShare').numFmt = FMT_PERCENT;
    }
    if (unitPurchaseCny !== null) row.getCell('unitPurchaseCny').numFmt = FMT_CURRENCY_DEC;
    if (unitPurchaseUsd !== null) row.getCell('unitPurchaseUsd').numFmt = FMT_CURRENCY_DEC;
    if (unitLandedUsd !== null) row.getCell('unitLandedUsd').numFmt = FMT_CURRENCY_DEC;
    if (unitLandedUzs !== null) row.getCell('unitLandedUzs').numFmt = FMT_UZS;
    if (calcItem) {
      row.getCell('totalPurchaseCny').numFmt = FMT_CURRENCY_DEC;
      row.getCell('totalPurchaseUsd').numFmt = FMT_CURRENCY_DEC;
      row.getCell('baseDeliveryUsd').numFmt = FMT_CURRENCY_DEC;
      row.getCell('extraExpensesUsd').numFmt = FMT_CURRENCY_DEC;
      row.getCell('totalCostUsd').numFmt = FMT_CURRENCY_DEC;
      row.getCell('totalCostUzs').numFmt = FMT_UZS;
    }
  });

  if (items.length > 0) {
    const totalRow = itemsSheet.addRow({
      index: '',
      productName: 'ИТОГО ПО ПОСТАВКЕ',
      categoryName: '',
      supplierName: '',
      boxesCount: sumBoxes,
      unitsPerBox: '',
      totalUnits: sumTotalUnits,
      dimensions: '',
      boxCbm: '',
      totalCbm: calculation
        ? calculation.totalsDisplay.totalCbmDetail.toNumber()
        : roundCbmForDetail(sumExactCbm).toNumber(),
      cbmShare: calculation && calculation.exact.totalCbm.gt(0) ? 1 : '',
      unitPurchaseCny: '',
      unitPurchaseUsd: '',
      unitLandedUsd: '',
      unitLandedUzs: '',
      totalPurchaseCny: calculation
        ? calculation.totalsDisplay.totalPurchaseCny.toNumber()
        : '',
      totalPurchaseUsd: calculation
        ? calculation.totalsDisplay.totalPurchaseUsd.toNumber()
        : '',
      baseDeliveryUsd: calculation
        ? calculation.totalsDisplay.totalBaseDeliveryUsd.toNumber()
        : '',
      extraExpensesUsd: calculation
        ? calculation.totalsDisplay.totalExtraExpensesUsd.toNumber()
        : '',
      totalCostUsd: calculation ? calculation.totalsDisplay.totalCostUsd.toNumber() : '',
      totalCostUzs: calculation ? calculation.totalsDisplay.totalCostUzs.toNumber() : '',
    });
    styleTotalsRow(totalRow);
    totalRow.getCell('boxesCount').numFmt = FMT_INT;
    totalRow.getCell('totalUnits').numFmt = FMT_INT;
    totalRow.getCell('totalCbm').numFmt = FMT_CBM;
    if (calculation && calculation.exact.totalCbm.gt(0)) {
      totalRow.getCell('cbmShare').numFmt = FMT_PERCENT;
    }
    if (calculation) {
      totalRow.getCell('totalPurchaseCny').numFmt = FMT_CURRENCY_DEC;
      totalRow.getCell('totalPurchaseUsd').numFmt = FMT_CURRENCY_DEC;
      totalRow.getCell('baseDeliveryUsd').numFmt = FMT_CURRENCY_DEC;
      totalRow.getCell('extraExpensesUsd').numFmt = FMT_CURRENCY_DEC;
      totalRow.getCell('totalCostUsd').numFmt = FMT_CURRENCY_DEC;
      totalRow.getCell('totalCostUzs').numFmt = FMT_UZS;
    }
  }

  // --------------------------------------------------------------------------
  // Лист 3: Дополнительные расходы
  // --------------------------------------------------------------------------
  const expensesSheet = workbook.addWorksheet('Доп. расходы', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  expensesSheet.columns = [
    { header: '№', key: 'index', width: 6 },
    { header: 'Статья расхода', key: 'title', width: 34 },
    { header: 'Сумма', key: 'amount', width: 18 },
    { header: 'Валюта', key: 'currency', width: 12 },
    { header: 'Применённый курс', key: 'appliedRate', width: 18 },
    { header: 'Эквивалент (USD)', key: 'amountUsd', width: 18 },
  ];
  styleHeaderRow(expensesSheet.getRow(1));

  const calcExpById = new Map((calculation?.expenses ?? []).map((ce) => [ce.exact.id, ce]));

  expenses.forEach((exp: DbShipmentExpense, idx: number) => {
    const calcExp = calcExpById.get(exp.id);
    const origNum = calcExp
      ? calcExp.displayAmountOriginal.toNumber()
      : toSafeNumber(exp.amount) ?? 0;
    const rateNum = calcExp
      ? calcExp.exact.appliedRate.toNumber()
      : toSafeNumber(exp.applied_rate);
    const usdNum = calcExp
      ? calcExp.displayAmountUsd.toNumber()
      : toSafeNumber(exp.amount_usd);

    const row = expensesSheet.addRow({
      index: idx + 1,
      title: exp.title,
      amount: origNum,
      currency: exp.currency,
      appliedRate: rateNum ?? '—',
      amountUsd: usdNum ?? '—',
    });

    row.getCell('index').numFmt = FMT_INT;
    row.getCell('amount').numFmt = exp.currency === 'UZS' ? FMT_UZS : FMT_CURRENCY_DEC;
    if (typeof rateNum === 'number') {
      row.getCell('appliedRate').numFmt = FMT_RATE;
    }
    if (typeof usdNum === 'number') {
      row.getCell('amountUsd').numFmt = FMT_CURRENCY_DEC;
    }
  });

  if (expenses.length > 0 && calculation) {
    const totalExpRow = expensesSheet.addRow({
      index: '',
      title: 'ИТОГО ДОП. РАСХОДОВ',
      amount: '',
      currency: '',
      appliedRate: '',
      amountUsd: calculation.totalsDisplay.totalExtraExpensesUsd.toNumber(),
    });
    styleTotalsRow(totalExpRow);
    totalExpRow.getCell('amountUsd').numFmt = FMT_CURRENCY_DEC;
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer as ArrayBuffer);
}

function formatSnapshotDimensionsLabel(item: ShipmentRevisionItemSnapshot): string {
  if (
    typeof item.boxLengthCm === 'number' &&
    item.boxLengthCm > 0 &&
    typeof item.boxWidthCm === 'number' &&
    item.boxWidthCm > 0 &&
    typeof item.boxHeightCm === 'number' &&
    item.boxHeightCm > 0
  ) {
    return `${item.boxLengthCm} × ${item.boxWidthCm} × ${item.boxHeightCm}`;
  }
  return '—';
}

function countUniqueSnapshotSuppliers(items: ShipmentRevisionItemSnapshot[]): number {
  const set = new Set<string>();
  for (const item of items) {
    if (item.supplierId) {
      set.add(`id:${item.supplierId}`);
    } else if (item.supplierName && item.supplierName.trim()) {
      set.add(`name:${item.supplierName.trim().toLowerCase()}`);
    }
  }
  return set.size;
}

/**
 * Формирует имя Excel-файла для выгрузки исторической ревизии поставки.
 */
export function buildShipmentRevisionXlsxFileName(
  snapshot: ShipmentRevisionSnapshot,
  revisionNumber?: number
): string {
  const effectiveRevision = revisionNumber ?? snapshot.revisionNumber;
  const datePart =
    snapshot.shipment.shipment_date ||
    (snapshot.savedAt ? snapshot.savedAt.slice(0, 10) : new Date().toISOString().slice(0, 10));
  return `postavka-${sanitizeFileSegment(snapshot.shipment.title)}-rev${effectiveRevision}-${datePart}.xlsx`;
}

/**
 * Генерирует .xlsx-файл строго из неизменяемого исторического snapshot выбранной ревизии
 * без пересчёта математического ядра и с указанием номера ревизии на листе «Сводка поставки».
 */
export async function exportShipmentRevisionSnapshotToXlsxBuffer(
  snapshot: ShipmentRevisionSnapshot,
  revisionNumber?: number
): Promise<Uint8Array> {
  const workbook = await createWorkbook();
  const { shipment, items, expenses, ratesSnapshot, totalsDisplay } = snapshot;
  const effectiveRevision = revisionNumber ?? snapshot.revisionNumber;

  const usdUzsSource = ratesSnapshot?.usdUzsSource ?? shipment.usd_uzs_source;
  const cnyRateNum = toSafeNumber(ratesSnapshot?.cnyPerUsd ?? shipment.cny_usd_rate);
  const uzsRateNum = toSafeNumber(ratesSnapshot?.uzsPerUsd ?? shipment.usd_uzs_rate);
  const cargoRateNum = toSafeNumber(shipment.cargo_rate_per_cbm);
  const totalCbmNum = toSafeNumber(totalsDisplay?.totalCbmDetail ?? shipment.total_cbm);
  const totalUnitsAll = items.reduce((sum, item) => sum + item.boxesCount * item.unitsPerBox, 0);

  // --------------------------------------------------------------------------
  // Лист 1: Сводка поставки (с указанием номера исторической ревизии)
  // --------------------------------------------------------------------------
  const summarySheet = workbook.addWorksheet('Сводка поставки');
  summarySheet.columns = [
    { header: 'Параметр', key: 'label', width: 38 },
    { header: 'Значение', key: 'value', width: 38 },
  ];
  styleHeaderRow(summarySheet.getRow(1));

  const summaryRows: Array<{ label: string; value: string | number | null; numFmt?: string }> = [
    { label: 'Название / номер поставки', value: shipment.title || 'Черновик без названия' },
    { label: 'Дата поставки', value: shipment.shipment_date || 'Не указана' },
    { label: 'Статус', value: formatStatusRu(shipment.status) },
    {
      label: 'Ревизия',
      value: `Ревизия #${effectiveRevision} (исторический снимок)`,
    },
    {
      label: 'Дата фиксации снимка',
      value: snapshot.savedAt || shipment.updated_at || '—',
    },
    { label: 'Позиций товаров', value: items.length, numFmt: FMT_INT },
    { label: 'Поставщиков', value: countUniqueSnapshotSuppliers(items), numFmt: FMT_INT },
    { label: 'Всего единиц товара (шт)', value: totalUnitsAll, numFmt: FMT_INT },
    { label: 'Тариф карго (USD / CBM)', value: cargoRateNum, numFmt: FMT_CURRENCY_DEC },
    { label: 'Курс CNY/USD (CNY за 1 USD)', value: cnyRateNum, numFmt: FMT_RATE },
    {
      label: `Курс USD/UZS (${formatUsdUzsSourceRu(usdUzsSource)})`,
      value: uzsRateNum,
      numFmt: FMT_CURRENCY_DEC,
    },
    { label: 'Общий объём (CBM)', value: totalCbmNum, numFmt: FMT_CBM },
    {
      label: 'Закупка товара (CNY)',
      value: toSafeNumber(totalsDisplay?.totalPurchaseCny),
      numFmt: FMT_CURRENCY_DEC,
    },
    {
      label: 'Закупка товара (USD)',
      value: toSafeNumber(totalsDisplay?.totalPurchaseUsd),
      numFmt: FMT_CURRENCY_DEC,
    },
    {
      label: 'Базовая доставка карго (USD)',
      value: toSafeNumber(totalsDisplay?.totalBaseDeliveryUsd),
      numFmt: FMT_CURRENCY_DEC,
    },
    {
      label: 'Дополнительные расходы (USD)',
      value: toSafeNumber(totalsDisplay?.totalExtraExpensesUsd),
      numFmt: FMT_CURRENCY_DEC,
    },
    {
      label: 'Итоговая себестоимость (USD)',
      value: toSafeNumber(totalsDisplay?.totalCostUsd ?? shipment.total_cost_usd),
      numFmt: FMT_CURRENCY_DEC,
    },
    {
      label: 'Итоговая себестоимость (UZS)',
      value: toSafeNumber(totalsDisplay?.totalCostUzs ?? shipment.total_cost_uzs),
      numFmt: FMT_UZS,
    },
    { label: 'Примечания', value: shipment.notes || '—' },
  ];

  for (const entry of summaryRows) {
    const added = summarySheet.addRow({
      label: entry.label,
      value: entry.value ?? '—',
    });
    if (entry.numFmt && typeof entry.value === 'number') {
      added.getCell('value').numFmt = entry.numFmt;
    }
  }

  // --------------------------------------------------------------------------
  // Лист 2: Позиции товаров из снимка ревизии
  // --------------------------------------------------------------------------
  const itemsSheet = workbook.addWorksheet('Позиции товаров', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  itemsSheet.columns = [
    { header: '№', key: 'index', width: 6 },
    { header: 'Товар', key: 'productName', width: 28 },
    { header: 'Категория', key: 'categoryName', width: 18 },
    { header: 'Поставщик', key: 'supplierName', width: 22 },
    { header: 'Коробок', key: 'boxesCount', width: 11 },
    { header: 'Шт/кор', key: 'unitsPerBox', width: 11 },
    { header: 'Всего шт', key: 'totalUnits', width: 12 },
    { header: 'Габариты (Д×Ш×В см)', key: 'dimensions', width: 20 },
    { header: 'CBM 1 кор.', key: 'boxCbm', width: 14 },
    { header: 'Объём (CBM)', key: 'totalCbm', width: 14 },
    { header: 'Доля CBM', key: 'cbmShare', width: 12 },
    { header: 'Закуп 1 шт (CNY)', key: 'unitPurchaseCny', width: 17 },
    { header: 'Закуп 1 шт (USD)', key: 'unitPurchaseUsd', width: 17 },
    { header: 'Себест. 1 шт (USD)', key: 'unitLandedUsd', width: 18 },
    { header: 'Себест. 1 шт (UZS)', key: 'unitLandedUzs', width: 20 },
    { header: 'Закуп всего (CNY)', key: 'totalPurchaseCny', width: 18 },
    { header: 'Закуп всего (USD)', key: 'totalPurchaseUsd', width: 18 },
    { header: 'Доставка карго (USD)', key: 'baseDeliveryUsd', width: 20 },
    { header: 'Доп. расходы (USD)', key: 'extraExpensesUsd', width: 19 },
    { header: 'Итого себест. (USD)', key: 'totalCostUsd', width: 20 },
    { header: 'Итого себест. (UZS)', key: 'totalCostUzs', width: 22 },
  ];
  styleHeaderRow(itemsSheet.getRow(1));

  let sumBoxes = 0;
  let sumTotalUnits = 0;

  items.forEach((item, idx) => {
    const totalUnits = item.boxesCount * item.unitsPerBox;
    const itemBoxCbm = toSafeNumber(item.boxCbm) ?? 0;
    const itemTotalCbm =
      toSafeNumber(item.totalCbm) ??
      roundCbmForDetail(new CalcDecimal(item.boxesCount).mul(item.boxCbm)).toNumber();
    const itemCbmShare = toSafeNumber(item.cbmShare);

    sumBoxes += item.boxesCount;
    sumTotalUnits += totalUnits;

    const unitPurchaseCny = toSafeNumber(item.unitPricesDisplay?.purchaseCny ?? item.unitPriceCny);
    const unitPurchaseUsd = toSafeNumber(item.unitPricesDisplay?.purchaseUsd);
    const unitLandedUsd = toSafeNumber(item.unitPricesDisplay?.landedUsd);
    const unitLandedUzs = toSafeNumber(item.unitPricesDisplay?.landedUzs);

    const totalPurchaseCny = toSafeNumber(
      item.allocatedDisplay?.purchaseCny ?? item.purchaseTotalCny
    );
    const totalPurchaseUsd = toSafeNumber(
      item.allocatedDisplay?.purchaseUsd ?? item.purchaseTotalUsd
    );
    const baseDeliveryUsd = toSafeNumber(
      item.allocatedDisplay?.baseDeliveryUsd ?? item.baseDeliveryUsd
    );
    const extraExpensesUsd = toSafeNumber(
      item.allocatedDisplay?.extraExpensesUsd ?? item.extraExpensesUsd
    );
    const totalCostUsd = toSafeNumber(item.allocatedDisplay?.totalCostUsd ?? item.totalCostUsd);
    const totalCostUzs = toSafeNumber(item.allocatedDisplay?.totalCostUzs ?? item.totalCostUzs);

    const row = itemsSheet.addRow({
      index: idx + 1,
      productName: item.productName || 'Без названия',
      categoryName: item.categoryName || 'Без категории',
      supplierName: item.supplierName || 'Не указан',
      boxesCount: item.boxesCount,
      unitsPerBox: item.unitsPerBox,
      totalUnits,
      dimensions: formatSnapshotDimensionsLabel(item),
      boxCbm: itemBoxCbm,
      totalCbm: itemTotalCbm,
      cbmShare: itemCbmShare,
      unitPurchaseCny,
      unitPurchaseUsd,
      unitLandedUsd,
      unitLandedUzs,
      totalPurchaseCny,
      totalPurchaseUsd,
      baseDeliveryUsd,
      extraExpensesUsd,
      totalCostUsd,
      totalCostUzs,
    });

    row.getCell('index').numFmt = FMT_INT;
    row.getCell('boxesCount').numFmt = FMT_INT;
    row.getCell('unitsPerBox').numFmt = FMT_INT;
    row.getCell('totalUnits').numFmt = FMT_INT;
    row.getCell('boxCbm').numFmt = FMT_CBM;
    row.getCell('totalCbm').numFmt = FMT_CBM;
    if (itemCbmShare !== null) row.getCell('cbmShare').numFmt = FMT_PERCENT;
    if (unitPurchaseCny !== null) row.getCell('unitPurchaseCny').numFmt = FMT_CURRENCY_DEC;
    if (unitPurchaseUsd !== null) row.getCell('unitPurchaseUsd').numFmt = FMT_CURRENCY_DEC;
    if (unitLandedUsd !== null) row.getCell('unitLandedUsd').numFmt = FMT_CURRENCY_DEC;
    if (unitLandedUzs !== null) row.getCell('unitLandedUzs').numFmt = FMT_UZS;
    if (totalPurchaseCny !== null) row.getCell('totalPurchaseCny').numFmt = FMT_CURRENCY_DEC;
    if (totalPurchaseUsd !== null) row.getCell('totalPurchaseUsd').numFmt = FMT_CURRENCY_DEC;
    if (baseDeliveryUsd !== null) row.getCell('baseDeliveryUsd').numFmt = FMT_CURRENCY_DEC;
    if (extraExpensesUsd !== null) row.getCell('extraExpensesUsd').numFmt = FMT_CURRENCY_DEC;
    if (totalCostUsd !== null) row.getCell('totalCostUsd').numFmt = FMT_CURRENCY_DEC;
    if (totalCostUzs !== null) row.getCell('totalCostUzs').numFmt = FMT_UZS;
  });

  if (items.length > 0) {
    const totCbm = toSafeNumber(totalsDisplay?.totalCbmDetail ?? shipment.total_cbm);
    const totPurchaseCny = toSafeNumber(totalsDisplay?.totalPurchaseCny);
    const totPurchaseUsd = toSafeNumber(totalsDisplay?.totalPurchaseUsd);
    const totBaseDelivery = toSafeNumber(totalsDisplay?.totalBaseDeliveryUsd);
    const totExtraExpenses = toSafeNumber(totalsDisplay?.totalExtraExpensesUsd);
    const totCostUsd = toSafeNumber(totalsDisplay?.totalCostUsd ?? shipment.total_cost_usd);
    const totCostUzs = toSafeNumber(totalsDisplay?.totalCostUzs ?? shipment.total_cost_uzs);

    const totalRow = itemsSheet.addRow({
      index: '',
      productName: 'ИТОГО ПО ПОСТАВКЕ',
      categoryName: '',
      supplierName: '',
      boxesCount: sumBoxes,
      unitsPerBox: '',
      totalUnits: sumTotalUnits,
      dimensions: '',
      boxCbm: '',
      totalCbm: totCbm ?? '',
      cbmShare: totCbm !== null && totCbm > 0 ? 1 : '',
      unitPurchaseCny: '',
      unitPurchaseUsd: '',
      unitLandedUsd: '',
      unitLandedUzs: '',
      totalPurchaseCny: totPurchaseCny ?? '',
      totalPurchaseUsd: totPurchaseUsd ?? '',
      baseDeliveryUsd: totBaseDelivery ?? '',
      extraExpensesUsd: totExtraExpenses ?? '',
      totalCostUsd: totCostUsd ?? '',
      totalCostUzs: totCostUzs ?? '',
    });
    styleTotalsRow(totalRow);
    totalRow.getCell('boxesCount').numFmt = FMT_INT;
    totalRow.getCell('totalUnits').numFmt = FMT_INT;
    if (totCbm !== null) {
      totalRow.getCell('totalCbm').numFmt = FMT_CBM;
      if (totCbm > 0) {
        totalRow.getCell('cbmShare').numFmt = FMT_PERCENT;
      }
    }
    if (totPurchaseCny !== null) totalRow.getCell('totalPurchaseCny').numFmt = FMT_CURRENCY_DEC;
    if (totPurchaseUsd !== null) totalRow.getCell('totalPurchaseUsd').numFmt = FMT_CURRENCY_DEC;
    if (totBaseDelivery !== null) totalRow.getCell('baseDeliveryUsd').numFmt = FMT_CURRENCY_DEC;
    if (totExtraExpenses !== null) totalRow.getCell('extraExpensesUsd').numFmt = FMT_CURRENCY_DEC;
    if (totCostUsd !== null) totalRow.getCell('totalCostUsd').numFmt = FMT_CURRENCY_DEC;
    if (totCostUzs !== null) totalRow.getCell('totalCostUzs').numFmt = FMT_UZS;
  }

  // --------------------------------------------------------------------------
  // Лист 3: Дополнительные расходы из снимка ревизии
  // --------------------------------------------------------------------------
  const expensesSheet = workbook.addWorksheet('Доп. расходы', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  expensesSheet.columns = [
    { header: '№', key: 'index', width: 6 },
    { header: 'Статья расхода', key: 'title', width: 34 },
    { header: 'Сумма', key: 'amount', width: 18 },
    { header: 'Валюта', key: 'currency', width: 12 },
    { header: 'Применённый курс', key: 'appliedRate', width: 18 },
    { header: 'Эквивалент (USD)', key: 'amountUsd', width: 18 },
  ];
  styleHeaderRow(expensesSheet.getRow(1));

  expenses.forEach((exp: DbShipmentExpense, idx: number) => {
    const origNum = toSafeNumber(exp.amount) ?? 0;
    const rateNum = toSafeNumber(exp.applied_rate);
    const usdNum = toSafeNumber(exp.amount_usd);

    const row = expensesSheet.addRow({
      index: idx + 1,
      title: exp.title,
      amount: origNum,
      currency: exp.currency,
      appliedRate: rateNum ?? '—',
      amountUsd: usdNum ?? '—',
    });

    row.getCell('index').numFmt = FMT_INT;
    row.getCell('amount').numFmt = exp.currency === 'UZS' ? FMT_UZS : FMT_CURRENCY_DEC;
    if (typeof rateNum === 'number') {
      row.getCell('appliedRate').numFmt = FMT_RATE;
    }
    if (typeof usdNum === 'number') {
      row.getCell('amountUsd').numFmt = FMT_CURRENCY_DEC;
    }
  });

  const totExpUsd = toSafeNumber(totalsDisplay?.totalExtraExpensesUsd);
  if (expenses.length > 0 && totExpUsd !== null) {
    const totalExpRow = expensesSheet.addRow({
      index: '',
      title: 'ИТОГО ДОП. РАСХОДОВ',
      amount: '',
      currency: '',
      appliedRate: '',
      amountUsd: totExpUsd,
    });
    styleTotalsRow(totalExpRow);
    totalExpRow.getCell('amountUsd').numFmt = FMT_CURRENCY_DEC;
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer as ArrayBuffer);
}

/**
 * Генерирует .xlsx-файл со списком поставок и сводной таблицей всех товарных позиций.
 */
export async function exportShipmentsListToXlsxBuffer(
  detailsList: ShipmentDetails[]
): Promise<Uint8Array> {
  const workbook = await createWorkbook();

  const listSheet = workbook.addWorksheet('Список поставок', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  listSheet.columns = [
    { header: '№', key: 'index', width: 6 },
    { header: 'Название / номер поставки', key: 'title', width: 32 },
    { header: 'Дата поставки', key: 'shipmentDate', width: 15 },
    { header: 'Статус', key: 'status', width: 14 },
    { header: 'Ревизия', key: 'revision', width: 12 },
    { header: 'Позиций', key: 'itemsCount', width: 11 },
    { header: 'Поставщиков', key: 'suppliersCount', width: 14 },
    { header: 'Объём (CBM)', key: 'totalCbm', width: 15 },
    { header: 'Тариф ($/CBM)', key: 'cargoRate', width: 15 },
    { header: 'Курс CNY/USD', key: 'cnyUsd', width: 14 },
    { header: 'Курс USD/UZS', key: 'usdUzs', width: 16 },
    { header: 'Закупка (CNY)', key: 'purchaseCny', width: 18 },
    { header: 'Закупка (USD)', key: 'purchaseUsd', width: 18 },
    { header: 'Доставка карго (USD)', key: 'deliveryUsd', width: 20 },
    { header: 'Доп. расходы (USD)', key: 'extraUsd', width: 18 },
    { header: 'Полная себест. (USD)', key: 'totalCostUsd', width: 20 },
    { header: 'Полная себест. (UZS)', key: 'totalCostUzs', width: 22 },
    { header: 'Примечания', key: 'notes', width: 28 },
  ];
  styleHeaderRow(listSheet.getRow(1));

  let grandCbm = new CalcDecimal(0);
  let grandPurchaseCny = new CalcDecimal(0);
  let grandPurchaseUsd = new CalcDecimal(0);
  let grandDeliveryUsd = new CalcDecimal(0);
  let grandExtraUsd = new CalcDecimal(0);
  let grandTotalUsd = new CalcDecimal(0);
  let grandTotalUzs = new CalcDecimal(0);

  detailsList.forEach((details, idx) => {
    const { shipment, items, expenses, revisions } = details;
    const calc = details.calculation ?? calculateDbShipmentRecords(shipment, items, expenses);
    const latestRev =
      revisions.length > 0
        ? Math.max(...revisions.map((r) => r.revision_number))
        : shipment.status === 'saved'
          ? shipment.version
          : 0;

    const cbmNum = calc
      ? calc.totalsDisplay.totalCbmDetail.toNumber()
      : toSafeNumber(shipment.total_cbm) ?? 0;
    const purchaseCnyNum = calc ? calc.totalsDisplay.totalPurchaseCny.toNumber() : null;
    const purchaseUsdNum = calc ? calc.totalsDisplay.totalPurchaseUsd.toNumber() : null;
    const deliveryUsdNum = calc ? calc.totalsDisplay.totalBaseDeliveryUsd.toNumber() : null;
    const extraUsdNum = calc ? calc.totalsDisplay.totalExtraExpensesUsd.toNumber() : null;
    const totalUsdNum = calc
      ? calc.totalsDisplay.totalCostUsd.toNumber()
      : toSafeNumber(shipment.total_cost_usd) ?? 0;
    const totalUzsNum = calc
      ? calc.totalsDisplay.totalCostUzs.toNumber()
      : toSafeNumber(shipment.total_cost_uzs) ?? 0;

    grandCbm = grandCbm.plus(calc ? calc.exact.totalCbm : cbmNum);
    if (calc) {
      grandPurchaseCny = grandPurchaseCny.plus(calc.totalsDisplay.totalPurchaseCny);
      grandPurchaseUsd = grandPurchaseUsd.plus(calc.totalsDisplay.totalPurchaseUsd);
      grandDeliveryUsd = grandDeliveryUsd.plus(calc.totalsDisplay.totalBaseDeliveryUsd);
      grandExtraUsd = grandExtraUsd.plus(calc.totalsDisplay.totalExtraExpensesUsd);
    }
    grandTotalUsd = grandTotalUsd.plus(totalUsdNum);
    grandTotalUzs = grandTotalUzs.plus(totalUzsNum);

    const cargoRateNum = toSafeNumber(shipment.cargo_rate_per_cbm);
    const cnyRateNum = toSafeNumber(shipment.cny_usd_rate);
    const uzsRateNum = toSafeNumber(shipment.usd_uzs_rate);

    const row = listSheet.addRow({
      index: idx + 1,
      title: shipment.title || 'Черновик без названия',
      shipmentDate: shipment.shipment_date || 'Не указана',
      status: formatStatusRu(shipment.status),
      revision: latestRev > 0 ? `v${latestRev}` : 'Черновик',
      itemsCount: items.length,
      suppliersCount: countUniqueSuppliers(items),
      totalCbm: cbmNum,
      cargoRate: cargoRateNum ?? '—',
      cnyUsd: cnyRateNum ?? '—',
      usdUzs: uzsRateNum ?? '—',
      purchaseCny: purchaseCnyNum ?? '—',
      purchaseUsd: purchaseUsdNum ?? '—',
      deliveryUsd: deliveryUsdNum ?? '—',
      extraUsd: extraUsdNum ?? '—',
      totalCostUsd: totalUsdNum,
      totalCostUzs: totalUzsNum,
      notes: shipment.notes || '',
    });

    row.getCell('index').numFmt = FMT_INT;
    row.getCell('itemsCount').numFmt = FMT_INT;
    row.getCell('suppliersCount').numFmt = FMT_INT;
    row.getCell('totalCbm').numFmt = FMT_CBM;
    if (typeof cargoRateNum === 'number') row.getCell('cargoRate').numFmt = FMT_CURRENCY_DEC;
    if (typeof cnyRateNum === 'number') row.getCell('cnyUsd').numFmt = FMT_RATE;
    if (typeof uzsRateNum === 'number') row.getCell('usdUzs').numFmt = FMT_CURRENCY_DEC;
    if (purchaseCnyNum !== null) row.getCell('purchaseCny').numFmt = FMT_CURRENCY_DEC;
    if (purchaseUsdNum !== null) row.getCell('purchaseUsd').numFmt = FMT_CURRENCY_DEC;
    if (deliveryUsdNum !== null) row.getCell('deliveryUsd').numFmt = FMT_CURRENCY_DEC;
    if (extraUsdNum !== null) row.getCell('extraUsd').numFmt = FMT_CURRENCY_DEC;
    row.getCell('totalCostUsd').numFmt = FMT_CURRENCY_DEC;
    row.getCell('totalCostUzs').numFmt = FMT_UZS;
  });

  if (detailsList.length > 0) {
    const totalRow = listSheet.addRow({
      index: '',
      title: 'ИТОГО ПО СПИСКУ',
      shipmentDate: '',
      status: '',
      revision: '',
      itemsCount: detailsList.reduce((sum, d) => sum + d.items.length, 0),
      suppliersCount: '',
      totalCbm: roundCbmForDetail(grandCbm).toNumber(),
      cargoRate: '',
      cnyUsd: '',
      usdUzs: '',
      purchaseCny: roundForDisplay(grandPurchaseCny, 'CNY').toNumber(),
      purchaseUsd: roundForDisplay(grandPurchaseUsd, 'USD').toNumber(),
      deliveryUsd: roundForDisplay(grandDeliveryUsd, 'USD').toNumber(),
      extraUsd: roundForDisplay(grandExtraUsd, 'USD').toNumber(),
      totalCostUsd: roundForDisplay(grandTotalUsd, 'USD').toNumber(),
      totalCostUzs: roundForDisplay(grandTotalUzs, 'UZS').toNumber(),
      notes: '',
    });
    styleTotalsRow(totalRow);
    totalRow.getCell('itemsCount').numFmt = FMT_INT;
    totalRow.getCell('totalCbm').numFmt = FMT_CBM;
    totalRow.getCell('purchaseCny').numFmt = FMT_CURRENCY_DEC;
    totalRow.getCell('purchaseUsd').numFmt = FMT_CURRENCY_DEC;
    totalRow.getCell('deliveryUsd').numFmt = FMT_CURRENCY_DEC;
    totalRow.getCell('extraUsd').numFmt = FMT_CURRENCY_DEC;
    totalRow.getCell('totalCostUsd').numFmt = FMT_CURRENCY_DEC;
    totalRow.getCell('totalCostUzs').numFmt = FMT_UZS;
  }

  // Лист 2: Детализация позиций по всем выгруженным поставкам
  const allItemsSheet = workbook.addWorksheet('Все позиции поставок', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });
  allItemsSheet.columns = [
    { header: 'Поставка', key: 'shipmentTitle', width: 28 },
    { header: 'Дата', key: 'shipmentDate', width: 13 },
    { header: 'Товар', key: 'productName', width: 26 },
    { header: 'Категория', key: 'categoryName', width: 18 },
    { header: 'Поставщик', key: 'supplierName', width: 20 },
    { header: 'Коробок', key: 'boxesCount', width: 10 },
    { header: 'Всего шт', key: 'totalUnits', width: 11 },
    { header: 'Объём (CBM)', key: 'totalCbm', width: 14 },
    { header: 'Закуп 1 шт (CNY)', key: 'unitPurchaseCny', width: 16 },
    { header: 'Закуп 1 шт (USD)', key: 'unitPurchaseUsd', width: 16 },
    { header: 'Себест. 1 шт (USD)', key: 'unitLandedUsd', width: 17 },
    { header: 'Себест. 1 шт (UZS)', key: 'unitLandedUzs', width: 18 },
    { header: 'Итого себест. (USD)', key: 'totalCostUsd', width: 18 },
    { header: 'Итого себест. (UZS)', key: 'totalCostUzs', width: 20 },
  ];
  styleHeaderRow(allItemsSheet.getRow(1));

  for (const details of detailsList) {
    const calc =
      details.calculation ??
      calculateDbShipmentRecords(details.shipment, details.items, details.expenses);
    const calcItemsById = new Map((calc?.items ?? []).map((ci) => [ci.exact.id, ci]));

    for (const item of details.items) {
      const calcItem = calcItemsById.get(item.id);
      const row = allItemsSheet.addRow({
        shipmentTitle: details.shipment.title || 'Черновик без названия',
        shipmentDate: details.shipment.shipment_date || 'Не указана',
        productName: item.product_name || 'Без названия',
        categoryName: item.category_name || 'Без категории',
        supplierName: item.supplier_name || 'Не указан',
        boxesCount: item.boxes_count,
        totalUnits: item.boxes_count * item.units_per_box,
        totalCbm: calcItem
          ? calcItem.allocated.totalCbmDetail.toNumber()
          : new CalcDecimal(item.boxes_count)
              .mul(item.box_cbm)
              .toDecimalPlaces(6, CalcDecimal.ROUND_HALF_UP)
              .toNumber(),
        unitPurchaseCny: calcItem?.displayUnitPrices.purchaseCny
          ? calcItem.displayUnitPrices.purchaseCny.toNumber()
          : toSafeNumber(item.unit_price_cny),
        unitPurchaseUsd: calcItem?.displayUnitPrices.purchaseUsd
          ? calcItem.displayUnitPrices.purchaseUsd.toNumber()
          : null,
        unitLandedUsd: calcItem?.displayUnitPrices.landedUsd
          ? calcItem.displayUnitPrices.landedUsd.toNumber()
          : null,
        unitLandedUzs: calcItem?.displayUnitPrices.landedUzs
          ? calcItem.displayUnitPrices.landedUzs.toNumber()
          : null,
        totalCostUsd: calcItem ? calcItem.allocated.totalCostUsd.toNumber() : null,
        totalCostUzs: calcItem ? calcItem.allocated.totalCostUzs.toNumber() : null,
      });

      row.getCell('boxesCount').numFmt = FMT_INT;
      row.getCell('totalUnits').numFmt = FMT_INT;
      row.getCell('totalCbm').numFmt = FMT_CBM;
      row.getCell('unitPurchaseCny').numFmt = FMT_CURRENCY_DEC;
      if (calcItem?.displayUnitPrices.purchaseUsd) {
        row.getCell('unitPurchaseUsd').numFmt = FMT_CURRENCY_DEC;
      }
      if (calcItem?.displayUnitPrices.landedUsd) {
        row.getCell('unitLandedUsd').numFmt = FMT_CURRENCY_DEC;
      }
      if (calcItem?.displayUnitPrices.landedUzs) {
        row.getCell('unitLandedUzs').numFmt = FMT_UZS;
      }
      if (calcItem) {
        row.getCell('totalCostUsd').numFmt = FMT_CURRENCY_DEC;
        row.getCell('totalCostUzs').numFmt = FMT_UZS;
      }
    }
  }

  const buffer = await workbook.xlsx.writeBuffer();
  return new Uint8Array(buffer as ArrayBuffer);
}

export function triggerBrowserFileDownload(
  bytes: Uint8Array | string,
  fileName: string,
  mimeType: string
) {
  const blobPart: BlobPart =
    typeof bytes === 'string'
      ? bytes
      : new Uint8Array(bytes).buffer;
  const blob = new Blob([blobPart], { type: mimeType });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export async function downloadShipmentDetailsXlsx(details: ShipmentDetails): Promise<string> {
  const bytes = await exportShipmentDetailsToXlsxBuffer(details);
  const datePart =
    details.shipment.shipment_date || new Date().toISOString().slice(0, 10);
  const fileName = `postavka-${sanitizeFileSegment(details.shipment.title)}-${datePart}.xlsx`;
  triggerBrowserFileDownload(
    bytes,
    fileName,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  return fileName;
}

export async function downloadShipmentRevisionSnapshotXlsx(
  snapshot: ShipmentRevisionSnapshot,
  revisionNumber?: number
): Promise<string> {
  const bytes = await exportShipmentRevisionSnapshotToXlsxBuffer(snapshot, revisionNumber);
  const fileName = buildShipmentRevisionXlsxFileName(snapshot, revisionNumber);
  triggerBrowserFileDownload(
    bytes,
    fileName,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  return fileName;
}

export async function loadAllShipmentDetailsForUser(
  userId: string
): Promise<ShipmentDetails[]> {
  const shipments = await listShipments(userId);
  const allDetails = await Promise.all(
    shipments.map((s) => getShipmentDetails(userId, s.id))
  );
  return allDetails.filter((d): d is ShipmentDetails => d !== null);
}

export async function downloadShipmentsListXlsx(
  userId: string
): Promise<{ fileName: string; count: number }> {
  const detailsList = await loadAllShipmentDetailsForUser(userId);
  if (detailsList.length === 0) {
    throw new Error('Нет активных поставок для экспорта в Excel.');
  }
  const bytes = await exportShipmentsListToXlsxBuffer(detailsList);
  const datePart = new Date().toISOString().slice(0, 10);
  const fileName = `cargo-postavki-${datePart}.xlsx`;
  triggerBrowserFileDownload(
    bytes,
    fileName,
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
  return { fileName, count: detailsList.length };
}
