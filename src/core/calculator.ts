import Decimal from 'decimal.js';

export const CalcDecimal = Decimal.clone({
  precision: 20,
  rounding: Decimal.ROUND_HALF_UP,
});

const ZERO = new CalcDecimal(0);
const ONE = new CalcDecimal(1);

export type CurrencyCode = 'CNY' | 'USD' | 'UZS';
export type DecimalInput = Decimal.Value;

export interface ShipmentItemInput {
  id: string;
  productName: string;
  categoryName?: string | null;
  supplierName?: string | null;
  boxesCount: DecimalInput;
  unitsPerBox: DecimalInput;
  boxCbm: DecimalInput;
  unitPriceCny: DecimalInput;
}

export interface ShipmentExpenseInput {
  id: string;
  title: string;
  amount: DecimalInput;
  currency: CurrencyCode;
}

export interface ShipmentCalculationInput {
  cargoRatePerCbm: DecimalInput;
  cnyUsdRate: DecimalInput;
  usdUzsRate: DecimalInput;
  items: ShipmentItemInput[];
  expenses: ShipmentExpenseInput[];
}

export interface CalculatedExpense {
  id: string;
  title: string;
  currency: CurrencyCode;
  originalAmount: Decimal;
  appliedRate: Decimal;
  amountUsd: Decimal;
}

export interface CalculatedUnitPrices {
  /** Цена №1: Закупочная цена 1 шт в CNY */
  purchaseCny: Decimal | null;
  /** Цена №2: Закупочная цена 1 шт в USD */
  purchaseUsd: Decimal | null;
  /** Цена №3: Полная себестоимость 1 шт в USD */
  landedUsd: Decimal | null;
  /** Цена №4: Полная себестоимость 1 шт в UZS */
  landedUzs: Decimal | null;
}

export interface CalculatedShipmentItem {
  id: string;
  productName: string;
  categoryName: string | null;
  supplierName: string | null;
  boxesCount: Decimal;
  unitsPerBox: Decimal;
  boxCbm: Decimal;
  unitPriceCny: Decimal;
  /** Q_i = B_i * U_i */
  totalUnits: Decimal;
  /** V_i = B_i * V_box,i */
  totalCbm: Decimal;
  /** S_i = V_i / V_total (0 если V_total = 0) */
  cbmShare: Decimal;
  /** C_cny,i = Q_i * P_cny,i */
  purchaseTotalCny: Decimal;
  /** C_usd,i = C_cny,i / R_cny_usd */
  purchaseTotalUsd: Decimal;
  /** D_base,i = V_i * T_cbm */
  baseDeliveryUsd: Decimal;
  /** d_base,i = D_base,i / Q_i (null если Q_i = 0) */
  baseDeliveryPerUnitUsd: Decimal | null;
  /** D_extra,i = E_total * S_i */
  extraExpensesUsd: Decimal;
  /** d_extra,i = D_extra,i / Q_i (null если Q_i = 0) */
  extraExpensesPerUnitUsd: Decimal | null;
  /** 4 цены за 1 шт (все null при Q_i = 0) */
  unitPrices: CalculatedUnitPrices;
  hasZeroQuantity: boolean;
  hasZeroCbm: boolean;
  /** C_total_usd,i = C_usd,i + D_base,i + D_extra,i */
  totalCostUsd: Decimal;
  /** C_total_uzs,i = C_total_usd,i * R_usd_uzs */
  totalCostUzs: Decimal;
}

export interface CalculatedShipment {
  cargoRatePerCbm: Decimal;
  cnyUsdRate: Decimal;
  usdUzsRate: Decimal;
  /** V_total = сумма V_i */
  totalCbm: Decimal;
  /** D_base_total = V_total * T_cbm */
  totalBaseDeliveryUsd: Decimal;
  /** E_total = сумма E_usd,e */
  totalExtraExpensesUsd: Decimal;
  /** Суммарная закупка в CNY */
  totalPurchaseCny: Decimal;
  /** Суммарная закупка в USD */
  totalPurchaseUsd: Decimal;
  /** Точная полная стоимость партии (USD) */
  totalCostUsd: Decimal;
  /** Точная полная стоимость партии (UZS) */
  totalCostUzs: Decimal;
  expenses: CalculatedExpense[];
  items: CalculatedShipmentItem[];
}

function toDecimal(value: DecimalInput, fieldName: string): Decimal {
  try {
    const d = value instanceof CalcDecimal ? value : new CalcDecimal(value);
    if (!d.isFinite()) {
      throw new Error(`Некорректное числовое значение поля "${fieldName}"`);
    }
    return d;
  } catch {
    throw new Error(`Некорректное числовое значение поля "${fieldName}"`);
  }
}

export function calculateUnitBoxCbmDecimal(
  lengthCm: DecimalInput,
  widthCm: DecimalInput,
  heightCm: DecimalInput
): Decimal {
  const l = toDecimal(lengthCm, 'lengthCm');
  const w = toDecimal(widthCm, 'widthCm');
  const h = toDecimal(heightCm, 'heightCm');

  if (l.lte(0) || w.lte(0) || h.lte(0)) {
    return ZERO;
  }

  return l.mul(w).mul(h).div(1_000_000).toDecimalPlaces(6, CalcDecimal.ROUND_HALF_UP);
}

export function convertExpenseToUsd(
  expense: ShipmentExpenseInput,
  cnyUsdRate: Decimal,
  usdUzsRate: Decimal
): CalculatedExpense {
  const originalAmount = toDecimal(expense.amount, `expense(${expense.title}).amount`);
  if (originalAmount.lt(0)) {
    throw new Error(`Сумма расхода "${expense.title}" не может быть отрицательной`);
  }

  let appliedRate: Decimal;
  let amountUsd: Decimal;

  switch (expense.currency) {
    case 'CNY':
      appliedRate = cnyUsdRate;
      amountUsd = originalAmount.div(cnyUsdRate);
      break;
    case 'USD':
      appliedRate = ONE;
      amountUsd = originalAmount;
      break;
    case 'UZS':
      appliedRate = usdUzsRate;
      amountUsd = originalAmount.div(usdUzsRate);
      break;
    default:
      throw new Error(`Неподдерживаемая валюта расхода: ${String(expense.currency)}`);
  }

  return {
    id: expense.id,
    title: expense.title,
    currency: expense.currency,
    originalAmount,
    appliedRate,
    amountUsd,
  };
}

export function calculateShipment(input: ShipmentCalculationInput): CalculatedShipment {
  const cargoRatePerCbm = toDecimal(input.cargoRatePerCbm, 'cargoRatePerCbm');
  const cnyUsdRate = toDecimal(input.cnyUsdRate, 'cnyUsdRate');
  const usdUzsRate = toDecimal(input.usdUzsRate, 'usdUzsRate');

  if (cargoRatePerCbm.lt(0)) {
    throw new Error('Тариф карго за 1 CBM не может быть отрицательным');
  }
  if (cnyUsdRate.lte(0)) {
    throw new Error('Курс CNY/USD должен быть строго больше 0');
  }
  if (usdUzsRate.lte(0)) {
    throw new Error('Курс USD/UZS должен быть строго больше 0');
  }

  let totalCbm = ZERO;
  const parsedItems = input.items.map((item) => {
    const boxesCount = toDecimal(item.boxesCount, `${item.productName}.boxesCount`);
    const unitsPerBox = toDecimal(item.unitsPerBox, `${item.productName}.unitsPerBox`);
    const boxCbm = toDecimal(item.boxCbm, `${item.productName}.boxCbm`);
    const unitPriceCny = toDecimal(item.unitPriceCny, `${item.productName}.unitPriceCny`);

    if (boxesCount.lt(0) || !boxesCount.isInteger()) {
      throw new Error(`Количество коробок для "${item.productName}" должно быть целым неотрицательным числом`);
    }
    if (unitsPerBox.lt(0) || !unitsPerBox.isInteger()) {
      throw new Error(`Количество штук в коробке для "${item.productName}" должно быть целым неотрицательным числом`);
    }
    if (boxCbm.lt(0)) {
      throw new Error(`Кубатура коробки для "${item.productName}" не может быть отрицательной`);
    }
    if (unitPriceCny.lt(0)) {
      throw new Error(`Закупочная цена для "${item.productName}" не может быть отрицательной`);
    }

    const totalUnits = boxesCount.mul(unitsPerBox);
    const itemTotalCbm = boxesCount.mul(boxCbm);
    totalCbm = totalCbm.plus(itemTotalCbm);

    return {
      id: item.id,
      productName: item.productName,
      categoryName: item.categoryName ?? null,
      supplierName: item.supplierName ?? null,
      boxesCount,
      unitsPerBox,
      boxCbm,
      unitPriceCny,
      totalUnits,
      totalCbm: itemTotalCbm,
    };
  });

  let totalExtraExpensesUsd = ZERO;
  const calculatedExpenses = input.expenses.map((expense) => {
    const converted = convertExpenseToUsd(expense, cnyUsdRate, usdUzsRate);
    totalExtraExpensesUsd = totalExtraExpensesUsd.plus(converted.amountUsd);
    return converted;
  });

  let totalPurchaseCny = ZERO;
  let totalPurchaseUsd = ZERO;
  let totalCostUsd = ZERO;
  const hasPositiveTotalCbm = totalCbm.gt(0);

  const items: CalculatedShipmentItem[] = parsedItems.map((item) => {
    const cbmShare = hasPositiveTotalCbm ? item.totalCbm.div(totalCbm) : ZERO;
    const purchaseTotalCny = item.totalUnits.mul(item.unitPriceCny);
    const purchaseTotalUsd = purchaseTotalCny.div(cnyUsdRate);
    const baseDeliveryUsd = item.totalCbm.mul(cargoRatePerCbm);
    const extraExpensesUsd = hasPositiveTotalCbm ? totalExtraExpensesUsd.mul(cbmShare) : ZERO;

    const hasZeroQuantity = item.totalUnits.eq(0);
    const hasZeroCbm = item.totalCbm.eq(0);

    let baseDeliveryPerUnitUsd: Decimal | null = null;
    let extraExpensesPerUnitUsd: Decimal | null = null;
    let unitPrices: CalculatedUnitPrices;

    if (hasZeroQuantity) {
      unitPrices = {
        purchaseCny: null,
        purchaseUsd: null,
        landedUsd: null,
        landedUzs: null,
      };
    } else {
      const purchaseUsd = item.unitPriceCny.div(cnyUsdRate);
      baseDeliveryPerUnitUsd = baseDeliveryUsd.div(item.totalUnits);
      extraExpensesPerUnitUsd = extraExpensesUsd.div(item.totalUnits);
      const landedUsd = purchaseUsd.plus(baseDeliveryPerUnitUsd).plus(extraExpensesPerUnitUsd);
      const landedUzs = landedUsd.mul(usdUzsRate);

      unitPrices = {
        purchaseCny: item.unitPriceCny,
        purchaseUsd,
        landedUsd,
        landedUzs,
      };
    }

    const itemTotalCostUsd = purchaseTotalUsd.plus(baseDeliveryUsd).plus(extraExpensesUsd);
    const itemTotalCostUzs = itemTotalCostUsd.mul(usdUzsRate);

    totalPurchaseCny = totalPurchaseCny.plus(purchaseTotalCny);
    totalPurchaseUsd = totalPurchaseUsd.plus(purchaseTotalUsd);
    totalCostUsd = totalCostUsd.plus(itemTotalCostUsd);

    return {
      id: item.id,
      productName: item.productName,
      categoryName: item.categoryName,
      supplierName: item.supplierName,
      boxesCount: item.boxesCount,
      unitsPerBox: item.unitsPerBox,
      boxCbm: item.boxCbm,
      unitPriceCny: item.unitPriceCny,
      totalUnits: item.totalUnits,
      totalCbm: item.totalCbm,
      cbmShare,
      purchaseTotalCny,
      purchaseTotalUsd,
      baseDeliveryUsd,
      baseDeliveryPerUnitUsd,
      extraExpensesUsd,
      extraExpensesPerUnitUsd,
      unitPrices,
      hasZeroQuantity,
      hasZeroCbm,
      totalCostUsd: itemTotalCostUsd,
      totalCostUzs: itemTotalCostUzs,
    };
  });

  const totalBaseDeliveryUsd = totalCbm.mul(cargoRatePerCbm);
  const totalCostUzs = totalCostUsd.mul(usdUzsRate);

  return {
    cargoRatePerCbm,
    cnyUsdRate,
    usdUzsRate,
    totalCbm,
    totalBaseDeliveryUsd,
    totalExtraExpensesUsd,
    totalPurchaseCny,
    totalPurchaseUsd,
    totalCostUsd,
    totalCostUzs,
    expenses: calculatedExpenses,
    items,
  };
}

export interface RemainderAllocationItem {
  id: string;
  exactValue: Decimal;
}

/**
 * Largest Remainder Method (метод наибольшего остатка)
 * Применяется исключительно к отображаемым отчётным суммам (таблицы/Excel),
 * чтобы сумма видимых строк сходилась с округлённым итогом поставки.
 * При равенстве остатков используется детерминированный tie-breaker по возрастанию id (UUID).
 */
export function allocateLargestRemainder(
  entries: RemainderAllocationItem[],
  exactTotal: Decimal,
  decimals: number
): Map<string, Decimal> {
  const result = new Map<string, Decimal>();
  if (entries.length === 0) {
    return result;
  }

  if (!Number.isInteger(decimals) || decimals < 0) {
    throw new Error('Параметр decimals должен быть целым неотрицательным числом');
  }

  const scale = new CalcDecimal(10).pow(decimals);
  const roundedTotal = exactTotal.toDecimalPlaces(decimals, CalcDecimal.ROUND_HALF_UP);
  const targetSteps = roundedTotal.mul(scale);

  const prepared = entries.map((entry) => {
    const scaled = entry.exactValue.mul(scale);
    const baseSteps = scaled.floor();
    const remainder = scaled.minus(baseSteps);
    return {
      id: entry.id,
      baseSteps,
      remainder,
    };
  });

  const sumBaseSteps = prepared.reduce((sum, item) => sum.plus(item.baseSteps), new CalcDecimal(0));
  const missingSteps = targetSteps.minus(sumBaseSteps).toNumber();

  const sortedForAllocation = [...prepared].sort((a, b) => {
    const cmp = b.remainder.comparedTo(a.remainder);
    if (cmp !== 0) {
      return cmp;
    }
    if (a.id < b.id) return -1;
    if (a.id > b.id) return 1;
    return 0;
  });

  const finalStepsById = new Map<string, Decimal>();
  for (const item of prepared) {
    finalStepsById.set(item.id, item.baseSteps);
  }

  if (missingSteps > 0) {
    for (let i = 0; i < missingSteps; i++) {
      const target = sortedForAllocation[i % sortedForAllocation.length];
      finalStepsById.set(target.id, (finalStepsById.get(target.id) ?? new CalcDecimal(0)).plus(1));
    }
  } else if (missingSteps < 0) {
    const ascForSubtraction = [...sortedForAllocation].reverse();
    for (let i = 0; i < Math.abs(missingSteps); i++) {
      const target = ascForSubtraction[i % ascForSubtraction.length];
      finalStepsById.set(target.id, (finalStepsById.get(target.id) ?? new CalcDecimal(0)).minus(1));
    }
  }

  for (const entry of entries) {
    const steps = finalStepsById.get(entry.id) ?? new CalcDecimal(0);
    result.set(entry.id, steps.div(scale));
  }

  return result;
}

export function roundForDisplay(value: Decimal, currency: CurrencyCode): Decimal {
  const decimals = currency === 'UZS' ? 0 : 2;
  return value.toDecimalPlaces(decimals, CalcDecimal.ROUND_HALF_UP);
}

export function roundCbmForCard(value: Decimal): Decimal {
  return value.toDecimalPlaces(3, CalcDecimal.ROUND_HALF_UP);
}

export function roundCbmForDetail(value: Decimal): Decimal {
  return value.toDecimalPlaces(6, CalcDecimal.ROUND_HALF_UP);
}
