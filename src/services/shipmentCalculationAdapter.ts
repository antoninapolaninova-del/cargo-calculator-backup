import type Decimal from 'decimal.js';
import {
  CalcDecimal,
  allocateLargestRemainder,
  calculateShipment,
  roundCbmForCard,
  roundCbmForDetail,
  roundForDisplay,
  type CalculatedExpense,
  type CalculatedShipment,
  type CalculatedShipmentItem,
  type CurrencyCode,
  type DecimalInput,
} from '../core/calculator';
import type {
  DbShipment,
  DbShipmentExpense,
  DbShipmentItem,
} from '../db/cargoDb';

export interface AdapterShipmentItemInput {
  id: string;
  productId?: string | null;
  supplierId?: string | null;
  productName: string;
  categoryName?: string | null;
  supplierName?: string | null;
  boxesCount: DecimalInput;
  unitsPerBox: DecimalInput;
  boxCbm: DecimalInput;
  unitPriceCny: DecimalInput;
}

export interface AdapterShipmentExpenseInput {
  id: string;
  title: string;
  amount: DecimalInput;
  currency: CurrencyCode;
}

export interface AdapterCalculationInput {
  cargoRatePerCbm: DecimalInput;
  cnyUsdRate: DecimalInput;
  usdUzsRate: DecimalInput;
  items: AdapterShipmentItemInput[];
  expenses: AdapterShipmentExpenseInput[];
}

export interface AllocatedItemColumns {
  totalCbmCard: Decimal;
  totalCbmDetail: Decimal;
  purchaseCny: Decimal;
  purchaseUsd: Decimal;
  baseDeliveryUsd: Decimal;
  extraExpensesUsd: Decimal;
  totalCostUsd: Decimal;
  totalCostUzs: Decimal;
}

export interface DisplayUnitPrices {
  /** Цена №1: Закупочная цена 1 шт в CNY */
  purchaseCny: Decimal | null;
  /** Цена №2: Закупочная цена 1 шт в USD */
  purchaseUsd: Decimal | null;
  /** Цена №3: Полная себестоимость 1 шт в USD */
  landedUsd: Decimal | null;
  /** Цена №4: Полная себестоимость 1 шт в UZS */
  landedUzs: Decimal | null;
}

export interface CalculatedItemWithAllocation {
  exact: CalculatedShipmentItem;
  allocated: AllocatedItemColumns;
  displayUnitPrices: DisplayUnitPrices;
}

export interface AdaptedExpenseCalculation {
  exact: CalculatedExpense;
  displayAmountOriginal: Decimal;
  displayAmountUsd: Decimal;
}

export interface ShipmentTotalsDisplay {
  totalCbmCard: Decimal;
  totalCbmDetail: Decimal;
  totalPurchaseCny: Decimal;
  totalPurchaseUsd: Decimal;
  totalBaseDeliveryUsd: Decimal;
  totalExtraExpensesUsd: Decimal;
  totalCostUsd: Decimal;
  totalCostUzs: Decimal;
}

export interface AdaptedShipmentCalculation {
  exact: CalculatedShipment;
  totalsDisplay: ShipmentTotalsDisplay;
  items: CalculatedItemWithAllocation[];
  expenses: AdaptedExpenseCalculation[];
}

function zeroDecimal(): Decimal {
  return new CalcDecimal(0);
}

/**
 * Адаптер расчёта поставки поверх src/core/calculator.ts.
 * Промежуточные вычисления выполняются в Decimal.js без округления;
 * округление для отображения и экспорта согласуется по строкам через Largest Remainder Method.
 */
export function calculateShipmentWithLrm(
  input: AdapterCalculationInput
): AdaptedShipmentCalculation {
  const exact = calculateShipment({
    cargoRatePerCbm: input.cargoRatePerCbm,
    cnyUsdRate: input.cnyUsdRate,
    usdUzsRate: input.usdUzsRate,
    items: input.items.map((item) => ({
      id: item.id,
      productName: item.productName,
      categoryName: item.categoryName ?? null,
      supplierName: item.supplierName ?? null,
      boxesCount: item.boxesCount,
      unitsPerBox: item.unitsPerBox,
      boxCbm: item.boxCbm,
      unitPriceCny: item.unitPriceCny,
    })),
    expenses: input.expenses.map((exp) => ({
      id: exp.id,
      title: exp.title,
      amount: exp.amount,
      currency: exp.currency,
    })),
  });

  const allocatedPurchaseCnyMap = allocateLargestRemainder(
    exact.items.map((item) => ({ id: item.id, exactValue: item.purchaseTotalCny })),
    exact.totalPurchaseCny,
    2
  );
  const allocatedPurchaseUsdMap = allocateLargestRemainder(
    exact.items.map((item) => ({ id: item.id, exactValue: item.purchaseTotalUsd })),
    exact.totalPurchaseUsd,
    2
  );
  const allocatedBaseDeliveryUsdMap = allocateLargestRemainder(
    exact.items.map((item) => ({ id: item.id, exactValue: item.baseDeliveryUsd })),
    exact.totalBaseDeliveryUsd,
    2
  );
  const allocatedExtraExpensesUsdMap = allocateLargestRemainder(
    exact.items.map((item) => ({ id: item.id, exactValue: item.extraExpensesUsd })),
    exact.totalExtraExpensesUsd,
    2
  );
  const allocatedTotalUsdMap = allocateLargestRemainder(
    exact.items.map((item) => ({ id: item.id, exactValue: item.totalCostUsd })),
    exact.totalCostUsd,
    2
  );
  const allocatedTotalUzsMap = allocateLargestRemainder(
    exact.items.map((item) => ({ id: item.id, exactValue: item.totalCostUzs })),
    exact.totalCostUzs,
    0
  );

  const items: CalculatedItemWithAllocation[] = exact.items.map((item) => ({
    exact: item,
    allocated: {
      totalCbmCard: roundCbmForCard(item.totalCbm),
      totalCbmDetail: roundCbmForDetail(item.totalCbm),
      purchaseCny: allocatedPurchaseCnyMap.get(item.id) ?? zeroDecimal(),
      purchaseUsd: allocatedPurchaseUsdMap.get(item.id) ?? zeroDecimal(),
      baseDeliveryUsd: allocatedBaseDeliveryUsdMap.get(item.id) ?? zeroDecimal(),
      extraExpensesUsd: allocatedExtraExpensesUsdMap.get(item.id) ?? zeroDecimal(),
      totalCostUsd: allocatedTotalUsdMap.get(item.id) ?? zeroDecimal(),
      totalCostUzs: allocatedTotalUzsMap.get(item.id) ?? zeroDecimal(),
    },
    displayUnitPrices: {
      purchaseCny:
        item.unitPrices.purchaseCny !== null
          ? roundForDisplay(item.unitPrices.purchaseCny, 'CNY')
          : null,
      purchaseUsd:
        item.unitPrices.purchaseUsd !== null
          ? roundForDisplay(item.unitPrices.purchaseUsd, 'USD')
          : null,
      landedUsd:
        item.unitPrices.landedUsd !== null
          ? roundForDisplay(item.unitPrices.landedUsd, 'USD')
          : null,
      landedUzs:
        item.unitPrices.landedUzs !== null
          ? roundForDisplay(item.unitPrices.landedUzs, 'UZS')
          : null,
    },
  }));

  const expenses: AdaptedExpenseCalculation[] = exact.expenses.map((exp) => ({
    exact: exp,
    displayAmountOriginal: roundForDisplay(exp.originalAmount, exp.currency),
    displayAmountUsd: roundForDisplay(exp.amountUsd, 'USD'),
  }));

  const totalsDisplay: ShipmentTotalsDisplay = {
    totalCbmCard: roundCbmForCard(exact.totalCbm),
    totalCbmDetail: roundCbmForDetail(exact.totalCbm),
    totalPurchaseCny: roundForDisplay(exact.totalPurchaseCny, 'CNY'),
    totalPurchaseUsd: roundForDisplay(exact.totalPurchaseUsd, 'USD'),
    totalBaseDeliveryUsd: roundForDisplay(exact.totalBaseDeliveryUsd, 'USD'),
    totalExtraExpensesUsd: roundForDisplay(exact.totalExtraExpensesUsd, 'USD'),
    totalCostUsd: roundForDisplay(exact.totalCostUsd, 'USD'),
    totalCostUzs: roundForDisplay(exact.totalCostUzs, 'UZS'),
  };

  return {
    exact,
    totalsDisplay,
    items,
    expenses,
  };
}

/**
 * Пересчитывает сохранённую или черновую поставку из записей Dexie
 * строго по зафиксированным в поставке курсам-снимкам и параметрам.
 * Возвращает null, если у черновика ещё не заданы оба курса (CNY/USD и USD/UZS).
 */
export function calculateDbShipmentRecords(
  shipment: DbShipment,
  items: DbShipmentItem[],
  expenses: DbShipmentExpense[]
): AdaptedShipmentCalculation | null {
  if (!shipment.cny_usd_rate || !shipment.usd_uzs_rate) {
    return null;
  }

  const cnyRate = new CalcDecimal(shipment.cny_usd_rate);
  const uzsRate = new CalcDecimal(shipment.usd_uzs_rate);
  if (cnyRate.lte(0) || uzsRate.lte(0)) {
    return null;
  }

  const activeItems = items.filter((item) => item.deleted_at === null);
  const activeExpenses = expenses.filter((exp) => exp.deleted_at === null);

  return calculateShipmentWithLrm({
    cargoRatePerCbm: shipment.cargo_rate_per_cbm,
    cnyUsdRate: shipment.cny_usd_rate,
    usdUzsRate: shipment.usd_uzs_rate,
    items: activeItems.map((item) => ({
      id: item.id,
      productId: item.product_id,
      supplierId: item.supplier_id,
      productName: item.product_name,
      categoryName: item.category_name,
      supplierName: item.supplier_name,
      boxesCount: item.boxes_count,
      unitsPerBox: item.units_per_box,
      boxCbm: item.box_cbm,
      unitPriceCny: item.unit_price_cny,
    })),
    expenses: activeExpenses.map((exp) => ({
      id: exp.id,
      title: exp.title,
      amount: exp.amount,
      currency: exp.currency,
    })),
  });
}
