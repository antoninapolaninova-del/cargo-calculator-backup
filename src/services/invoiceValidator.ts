import { CalcDecimal, type CurrencyCode } from '../core/calculator';
import {
  normalizeInvoiceCurrency,
  normalizeInvoiceDecimalString,
  parseDimensionsCmFromText,
  parseRawInvoiceExtraction,
} from '../core/invoiceImportSchema';
import type {
  InvoiceDocumentType,
  InvoicePriceBasis,
  InvoiceValidationIssue,
  InvoiceValidationResult,
  RawExtractedCargoInfo,
  RawExtractedInvoiceExpense,
  RawExtractedInvoiceItem,
  RawInvoiceExtraction,
  ValidatedCargoSummary,
  ValidatedInvoiceExpense,
  ValidatedInvoiceItem,
} from '../types/invoiceImport';
import {
  matchProductInCatalog,
  matchSupplierInCatalog,
  normalizeCatalogMatchText,
  normalizeSkuToken,
  type UserCatalogSnapshot,
} from './invoiceCatalogMatcher';

const LOW_CONFIDENCE_THRESHOLD = 0.75;
const CBM_DIVISOR = new CalcDecimal(1_000_000);
const RELATIVE_MONEY_TOLERANCE = new CalcDecimal('0.005'); // 0.5%
const ABS_MONEY_TOLERANCE = new CalcDecimal('0.05');
const RELATIVE_CBM_TOLERANCE = new CalcDecimal('0.02'); // 2%
const ABS_BOX_CBM_TOLERANCE = new CalcDecimal('0.0005');
const ABS_TOTAL_CBM_TOLERANCE = new CalcDecimal('0.002');

export interface ValidateInvoiceOptions {
  catalog?: UserCatalogSnapshot | null;
}

function isNonEmptyRaw(raw: number | string | null | undefined): boolean {
  if (raw === null || raw === undefined) {
    return false;
  }
  if (typeof raw === 'number') {
    return true;
  }
  return raw.trim().length > 0;
}

function parseNonNegativeInt(
  raw: number | string | null | undefined
): { value: number | null; invalid: boolean } {
  if (!isNonEmptyRaw(raw)) {
    return { value: null, invalid: false };
  }
  const normalized = normalizeInvoiceDecimalString(raw);
  if (!normalized) {
    return { value: null, invalid: true };
  }
  const dec = new CalcDecimal(normalized);
  if (!dec.isFinite() || dec.lt(0) || !dec.isInteger()) {
    return { value: null, invalid: true };
  }
  return { value: dec.toNumber(), invalid: false };
}

function parseNonNegativeDecimal(
  raw: number | string | null | undefined
): { value: string | null; invalid: boolean } {
  if (!isNonEmptyRaw(raw)) {
    return { value: null, invalid: false };
  }
  const normalized = normalizeInvoiceDecimalString(raw);
  if (!normalized) {
    return { value: null, invalid: true };
  }
  const dec = new CalcDecimal(normalized);
  if (!dec.isFinite() || dec.lt(0)) {
    return { value: null, invalid: true };
  }
  return { value: dec.toString(), invalid: false };
}

function parsePositiveDecimal(
  raw: number | string | null | undefined
): { value: string | null; invalid: boolean } {
  if (!isNonEmptyRaw(raw)) {
    return { value: null, invalid: false };
  }
  const normalized = normalizeInvoiceDecimalString(raw);
  if (!normalized) {
    return { value: null, invalid: true };
  }
  const dec = new CalcDecimal(normalized);
  if (!dec.isFinite() || dec.lte(0)) {
    return { value: null, invalid: true };
  }
  return { value: dec.toString(), invalid: false };
}

type DecimalInstance = InstanceType<typeof CalcDecimal>;

function withinMoneyTolerance(expected: DecimalInstance, declared: DecimalInstance): boolean {
  const diff = expected.minus(declared).abs();
  const relTol = declared.abs().mul(RELATIVE_MONEY_TOLERANCE);
  const threshold = CalcDecimal.max(ABS_MONEY_TOLERANCE, relTol);
  return diff.lte(threshold);
}

function withinCbmTolerance(
  expected: DecimalInstance,
  declared: DecimalInstance,
  absTolerance: DecimalInstance
): boolean {
  const diff = expected.minus(declared).abs();
  const relTol = declared.abs().mul(RELATIVE_CBM_TOLERANCE);
  const threshold = CalcDecimal.max(absTolerance, relTol);
  return diff.lte(threshold);
}

function hasCargoContent(cargo: RawExtractedCargoInfo | null | undefined): boolean {
  if (!cargo) {
    return false;
  }
  return Boolean(
    cargo.carrierName?.trim() ||
      cargo.trackingCode?.trim() ||
      isNonEmptyRaw(cargo.ratePerCbm) ||
      isNonEmptyRaw(cargo.ratePerKg) ||
      isNonEmptyRaw(cargo.declaredFreightTotal) ||
      isNonEmptyRaw(cargo.totalCbm) ||
      isNonEmptyRaw(cargo.totalWeightKg)
  );
}

const CARGO_KEYWORD_REGEX =
  /(?:货运|物流|货代|运费|空运|海运|陆运|卡航|方数|木架|打木架|保险费|清关|cargo|freight|logistics|forwarder|waybill|shipping|карго|доставка|обрешёт|обрешет)/i;

/**
 * Определяет или уточняет тип документа: инвойс поставщика, инвойс карго-компании,
 * смешанный документ или неизвестный.
 */
export function resolveInvoiceDocumentType(
  extraction: RawInvoiceExtraction
): InvoiceDocumentType {
  const hasItems = extraction.items.length > 0;
  const hasCargo = hasCargoContent(extraction.cargo);

  if (extraction.documentType === 'mixed') {
    return 'mixed';
  }
  if (extraction.documentType === 'cargo_invoice') {
    return hasItems && hasCargo ? 'mixed' : 'cargo_invoice';
  }
  if (extraction.documentType === 'supplier_invoice') {
    if (
      hasItems &&
      hasCargo &&
      (isNonEmptyRaw(extraction.cargo?.ratePerCbm) ||
        isNonEmptyRaw(extraction.cargo?.ratePerKg) ||
        isNonEmptyRaw(extraction.cargo?.declaredFreightTotal))
    ) {
      return 'mixed';
    }
    return 'supplier_invoice';
  }

  // documentType === 'unknown': эвристическая классификация
  if (hasItems && hasCargo) {
    return 'mixed';
  }
  if (hasCargo && !hasItems) {
    return 'cargo_invoice';
  }

  const headerText = [
    extraction.supplierName ?? '',
    extraction.documentNumber ?? '',
    ...extraction.expenses.map((e) => e.title),
  ].join(' ');

  if (!hasItems && (extraction.expenses.length > 0 || CARGO_KEYWORD_REGEX.test(headerText))) {
    return 'cargo_invoice';
  }
  if (hasItems) {
    return 'supplier_invoice';
  }
  return 'unknown';
}

function validateCargoSection(
  cargo: RawExtractedCargoInfo | null | undefined,
  defaultCurrency: CurrencyCode | null
): ValidatedCargoSummary | null {
  if (!hasCargoContent(cargo)) {
    return null;
  }
  const src = cargo!;
  const issues: InvoiceValidationIssue[] = [];

  const totalBoxesRes = parseNonNegativeInt(src.totalBoxes);
  if (totalBoxesRes.invalid) {
    issues.push({
      code: 'INVALID_NUMBER',
      severity: 'error',
      field: 'cargo.totalBoxes',
      message: 'Карго: некорректное количество мест/коробок.',
    });
  }

  const totalCbmRes = parsePositiveDecimal(src.totalCbm);
  if (totalCbmRes.invalid) {
    issues.push({
      code: 'INVALID_NUMBER',
      severity: 'error',
      field: 'cargo.totalCbm',
      message: 'Карго: некорректное значение общего объёма CBM.',
    });
  }

  const totalWeightRes = parsePositiveDecimal(src.totalWeightKg);
  if (totalWeightRes.invalid) {
    issues.push({
      code: 'INVALID_NUMBER',
      severity: 'warning',
      field: 'cargo.totalWeightKg',
      message: 'Карго: некорректное значение общего веса (кг).',
    });
  }

  const ratePerCbmRes = parseNonNegativeDecimal(src.ratePerCbm);
  if (ratePerCbmRes.invalid) {
    issues.push({
      code: 'INVALID_NUMBER',
      severity: 'error',
      field: 'cargo.ratePerCbm',
      message: 'Карго: некорректный тариф за 1 CBM.',
    });
  }

  const ratePerKgRes = parseNonNegativeDecimal(src.ratePerKg);
  if (ratePerKgRes.invalid) {
    issues.push({
      code: 'INVALID_NUMBER',
      severity: 'warning',
      field: 'cargo.ratePerKg',
      message: 'Карго: некорректный тариф за 1 кг.',
    });
  }

  const freightTotalRes = parseNonNegativeDecimal(src.declaredFreightTotal);
  if (freightTotalRes.invalid) {
    issues.push({
      code: 'INVALID_NUMBER',
      severity: 'error',
      field: 'cargo.declaredFreightTotal',
      message: 'Карго: некорректная итоговая сумма доставки.',
    });
  }

  const grandTotalRes = parseNonNegativeDecimal(src.declaredGrandTotal);
  if (grandTotalRes.invalid) {
    issues.push({
      code: 'INVALID_NUMBER',
      severity: 'warning',
      field: 'cargo.declaredGrandTotal',
      message: 'Карго: некорректная итоговая сумма накладной.',
    });
  }

  const rateCurrencyNorm = normalizeInvoiceCurrency(src.rateCurrency, src.rawRateCurrencyText);
  const resolvedRateCurrency = rateCurrencyNorm.currency ?? defaultCurrency;
  if (rateCurrencyNorm.unsupportedText) {
    issues.push({
      code: 'UNSUPPORTED_CURRENCY',
      severity: 'warning',
      field: 'cargo.rateCurrency',
      message: `Карго: неподдерживаемая валюта тарифа «${rateCurrencyNorm.unsupportedText}». Укажите CNY, USD или UZS.`,
    });
  } else if (
    !resolvedRateCurrency &&
    (ratePerCbmRes.value !== null || ratePerKgRes.value !== null || freightTotalRes.value !== null)
  ) {
    issues.push({
      code: 'MISSING_CURRENCY',
      severity: 'warning',
      field: 'cargo.rateCurrency',
      message: 'Карго: не определена валюта тарифа или суммы доставки.',
    });
  }

  if (ratePerCbmRes.value !== null && resolvedRateCurrency && resolvedRateCurrency !== 'USD') {
    issues.push({
      code: 'CARGO_NON_USD_RATE',
      severity: 'warning',
      field: 'cargo.ratePerCbm',
      message: `Тариф карго указан в ${resolvedRateCurrency}, тогда как в Cargo Calculator ставка за CBM задаётся в USD/CBM. При переносе сумма будет добавлена как доп. расход в ${resolvedRateCurrency}.`,
    });
  }

  if (ratePerCbmRes.value === null && ratePerKgRes.value !== null) {
    issues.push({
      code: 'CARGO_WEIGHT_PRICED_ONLY',
      severity: 'warning',
      field: 'cargo.ratePerKg',
      message:
        'Инвойс карго рассчитан по весу (за кг), а не по CBM. Математическое ядро распределяет расходы по CBM — доставка будет перенесена как доп. расход, чтобы не менять формулы.',
    });
  }

  let expectedFreightTotal: string | null = null;
  if (totalCbmRes.value && ratePerCbmRes.value) {
    const expected = new CalcDecimal(totalCbmRes.value).mul(ratePerCbmRes.value);
    expectedFreightTotal = expected.toDecimalPlaces(2, CalcDecimal.ROUND_HALF_UP).toString();
    if (freightTotalRes.value) {
      const declared = new CalcDecimal(freightTotalRes.value);
      if (!withinMoneyTolerance(expected, declared)) {
        issues.push({
          code: 'CARGO_FREIGHT_TOTAL_MISMATCH',
          severity: 'warning',
          field: 'cargo.declaredFreightTotal',
          message: `Расхождение суммы карго: ${totalCbmRes.value} CBM × ${ratePerCbmRes.value} = ${expectedFreightTotal}, а в документе указано ${freightTotalRes.value}.`,
          details: {
            expected: expectedFreightTotal,
            declared: freightTotalRes.value,
          },
        });
      }
    }
  } else if (totalWeightRes.value && ratePerKgRes.value) {
    const expected = new CalcDecimal(totalWeightRes.value).mul(ratePerKgRes.value);
    expectedFreightTotal = expected.toDecimalPlaces(2, CalcDecimal.ROUND_HALF_UP).toString();
    if (freightTotalRes.value) {
      const declared = new CalcDecimal(freightTotalRes.value);
      if (!withinMoneyTolerance(expected, declared)) {
        issues.push({
          code: 'CARGO_FREIGHT_TOTAL_MISMATCH',
          severity: 'warning',
          field: 'cargo.declaredFreightTotal',
          message: `Расхождение суммы карго по весу: ${totalWeightRes.value} кг × ${ratePerKgRes.value} = ${expectedFreightTotal}, а в документе указано ${freightTotalRes.value}.`,
          details: {
            expected: expectedFreightTotal,
            declared: freightTotalRes.value,
          },
        });
      }
    }
  }

  return {
    carrierName: src.carrierName?.trim() || null,
    trackingCode: src.trackingCode?.trim() || null,
    totalBoxes: totalBoxesRes.value,
    totalCbm: totalCbmRes.value,
    totalWeightKg: totalWeightRes.value,
    ratePerCbm: ratePerCbmRes.value,
    ratePerKg: ratePerKgRes.value,
    rateCurrency: resolvedRateCurrency,
    declaredFreightTotal: freightTotalRes.value,
    expectedFreightTotal,
    declaredGrandTotal: grandTotalRes.value,
    issues,
  };
}

function validateItem(
  item: RawExtractedInvoiceItem,
  index: number,
  extraction: RawInvoiceExtraction,
  defaultCurrency: CurrencyCode | null,
  documentSupplierMatchId: string | null,
  catalog: UserCatalogSnapshot | null | undefined
): ValidatedInvoiceItem {
  const issues: InvoiceValidationIssue[] = [];
  const translated = item.translatedName?.trim() || '';
  const original = item.originalName?.trim() || '';
  const displayName = translated || original;
  const sku = item.sku?.trim() || null;

  if (!displayName) {
    issues.push({
      code: 'MISSING_PRODUCT_NAME',
      severity: 'error',
      field: 'originalName',
      itemId: item.id,
      message: `Позиция №${index + 1}: не распознано название товара.`,
    });
  }

  // Сопоставление поставщика и товара со справочниками пользователя
  const itemSupplierName = item.supplierName?.trim() || extraction.supplierName?.trim() || null;
  const supplierMatch = matchSupplierInCatalog(itemSupplierName, catalog);
  const catalogMatch = matchProductInCatalog(
    item,
    catalog,
    supplierMatch?.supplierId ?? documentSupplierMatchId
  );

  // 1. Количество и упаковка
  const boxesRes = parseNonNegativeInt(item.boxesCount);
  const unitsPerBoxRes = parseNonNegativeInt(item.unitsPerBox);
  const totalQtyRes = parseNonNegativeInt(item.totalQty);

  if (boxesRes.invalid) {
    issues.push({
      code: 'INVALID_NUMBER',
      severity: 'error',
      field: 'boxesCount',
      itemId: item.id,
      message: `«${displayName || `Позиция №${index + 1}`}»: количество коробок должно быть целым неотрицательным числом.`,
    });
  }
  if (unitsPerBoxRes.invalid) {
    issues.push({
      code: 'INVALID_NUMBER',
      severity: 'error',
      field: 'unitsPerBox',
      itemId: item.id,
      message: `«${displayName || `Позиция №${index + 1}`}»: количество штук в коробке должно быть целым неотрицательным числом.`,
    });
  }
  if (totalQtyRes.invalid) {
    issues.push({
      code: 'INVALID_NUMBER',
      severity: 'error',
      field: 'totalQty',
      itemId: item.id,
      message: `«${displayName || `Позиция №${index + 1}`}»: общее количество должно быть целым неотрицательным числом.`,
    });
  }

  const recognizedBoxesCount = boxesRes.value && boxesRes.value > 0 ? boxesRes.value : null;
  const recognizedUnitsPerBox =
    unitsPerBoxRes.value && unitsPerBoxRes.value > 0 ? unitsPerBoxRes.value : null;
  const recognizedTotalUnits = totalQtyRes.value && totalQtyRes.value > 0 ? totalQtyRes.value : null;

  let computedBoxesCount: number | null = null;
  let computedUnitsPerBox: number | null = null;
  let computedTotalUnits: number | null = null;

  // Сохраняем распознанные значения упаковки отдельно от расчётных — не подставляем «1» или догадки
  const resolvedBoxesCount = recognizedBoxesCount;
  const resolvedUnitsPerBox = recognizedUnitsPerBox;
  let resolvedTotalUnits = recognizedTotalUnits;

  if (recognizedBoxesCount !== null && recognizedUnitsPerBox !== null) {
    const productUnits = new CalcDecimal(recognizedBoxesCount)
      .mul(recognizedUnitsPerBox)
      .toNumber();
    computedTotalUnits = productUnits;
    if (recognizedTotalUnits !== null && recognizedTotalUnits !== productUnits) {
      issues.push({
        code: 'PACKAGING_QTY_MISMATCH',
        severity: 'error',
        field: 'totalQty',
        itemId: item.id,
        message: `Противоречие упаковки: ${recognizedBoxesCount} кор × ${recognizedUnitsPerBox} шт = ${productUnits} шт, а в инвойсе указано всего ${recognizedTotalUnits} шт.`,
        details: {
          boxesCount: recognizedBoxesCount,
          unitsPerBox: recognizedUnitsPerBox,
          computedUnits: productUnits,
          declaredTotalQty: recognizedTotalUnits,
        },
      });
    } else if (recognizedTotalUnits === null) {
      resolvedTotalUnits = productUnits;
    }
  } else if (recognizedBoxesCount !== null && recognizedTotalUnits !== null) {
    if (recognizedTotalUnits % recognizedBoxesCount === 0) {
      computedUnitsPerBox = recognizedTotalUnits / recognizedBoxesCount;
      issues.push({
        code: 'MISSING_PACKAGING_BREAKDOWN',
        severity: 'warning',
        field: 'unitsPerBox',
        itemId: item.id,
        message: `Указано ${recognizedBoxesCount} кор. и всего ${recognizedTotalUnits} шт., но количество штук в коробке в документе не указано (расчётно: ${computedUnitsPerBox} шт./кор. — не подтверждено). Заполните вручную.`,
        details: {
          boxesCount: recognizedBoxesCount,
          totalUnits: recognizedTotalUnits,
          computedUnitsPerBox,
        },
      });
    } else {
      issues.push({
        code: 'PACKAGING_QTY_MISMATCH',
        severity: 'warning',
        field: 'unitsPerBox',
        itemId: item.id,
        message: `Общее количество (${recognizedTotalUnits} шт) не делится нацело на количество коробок (${recognizedBoxesCount} кор). Проверьте упаковку вручную.`,
      });
    }
  } else if (recognizedUnitsPerBox !== null && recognizedTotalUnits !== null) {
    if (recognizedTotalUnits % recognizedUnitsPerBox === 0) {
      computedBoxesCount = recognizedTotalUnits / recognizedUnitsPerBox;
      issues.push({
        code: 'MISSING_PACKAGING_BREAKDOWN',
        severity: 'warning',
        field: 'boxesCount',
        itemId: item.id,
        message: `Указано всего ${recognizedTotalUnits} шт. и ${recognizedUnitsPerBox} шт./кор., но количество коробок в документе не указано (расчётно: ${computedBoxesCount} кор. — не подтверждено).`,
        details: {
          unitsPerBox: recognizedUnitsPerBox,
          totalUnits: recognizedTotalUnits,
          computedBoxesCount,
        },
      });
    } else {
      issues.push({
        code: 'PACKAGING_QTY_MISMATCH',
        severity: 'warning',
        field: 'boxesCount',
        itemId: item.id,
        message: `Общее количество (${recognizedTotalUnits} шт) не делится нацело на вложение в коробку (${recognizedUnitsPerBox} шт/кор).`,
      });
    }
  } else if (recognizedTotalUnits !== null) {
    issues.push({
      code: 'MISSING_PACKAGING_BREAKDOWN',
      severity: 'warning',
      field: 'boxesCount',
      itemId: item.id,
      message: `Указано только общее количество (${recognizedTotalUnits} шт) без разбивки на коробки и шт/кор. Уточните упаковку для корректного расчёта CBM.`,
    });
  } else if (recognizedBoxesCount !== null) {
    issues.push({
      code: 'MISSING_PACKAGING_BREAKDOWN',
      severity: 'warning',
      field: 'unitsPerBox',
      itemId: item.id,
      message: `Указано ${recognizedBoxesCount} кор., но не указано количество штук в коробке (поле оставлено неопределённым).`,
    });
  } else {
    issues.push({
      code: 'MISSING_QUANTITY',
      severity: 'error',
      field: 'totalQty',
      itemId: item.id,
      message: `«${displayName || `Позиция №${index + 1}`}»: не указано количество товара.`,
    });
  }

  // 2. Габариты и объём CBM (строго через CalcDecimal)
  const lenRes = parsePositiveDecimal(item.boxLengthCm);
  const widRes = parsePositiveDecimal(item.boxWidthCm);
  const heiRes = parsePositiveDecimal(item.boxHeightCm);

  if (lenRes.invalid || widRes.invalid || heiRes.invalid) {
    issues.push({
      code: 'INVALID_NUMBER',
      severity: 'warning',
      field: 'dimensions',
      itemId: item.id,
      message: 'Некорректные габариты упаковки (Д×Ш×В).',
    });
  }

  let resolvedDimensionsCm: { lengthCm: number; widthCm: number; heightCm: number } | null = null;
  if (lenRes.value && widRes.value && heiRes.value) {
    resolvedDimensionsCm = {
      lengthCm: Number(lenRes.value),
      widthCm: Number(widRes.value),
      heightCm: Number(heiRes.value),
    };
  } else if (item.dimensionsRaw) {
    resolvedDimensionsCm = parseDimensionsCmFromText(item.dimensionsRaw);
  }

  const boxCbmRes = parsePositiveDecimal(item.boxCbm);
  const totalCbmRes = parsePositiveDecimal(item.totalCbm);

  if (boxCbmRes.invalid) {
    issues.push({
      code: 'INVALID_NUMBER',
      severity: 'warning',
      field: 'boxCbm',
      itemId: item.id,
      message: 'Некорректное значение CBM одной коробки.',
    });
  }
  if (totalCbmRes.invalid) {
    issues.push({
      code: 'INVALID_NUMBER',
      severity: 'warning',
      field: 'totalCbm',
      itemId: item.id,
      message: 'Некорректное значение общего объёма CBM позиции.',
    });
  }

  const dimBoxCbmDec = resolvedDimensionsCm
    ? new CalcDecimal(resolvedDimensionsCm.lengthCm)
        .mul(resolvedDimensionsCm.widthCm)
        .mul(resolvedDimensionsCm.heightCm)
        .div(CBM_DIVISOR)
    : null;

  let resolvedBoxCbm: string | null = null;
  let resolvedTotalCbm: string | null = totalCbmRes.value;

  if (dimBoxCbmDec && boxCbmRes.value) {
    const declaredBoxCbm = new CalcDecimal(boxCbmRes.value);
    if (!withinCbmTolerance(dimBoxCbmDec, declaredBoxCbm, ABS_BOX_CBM_TOLERANCE)) {
      issues.push({
        code: 'DIMENSIONS_CBM_MISMATCH',
        severity: 'warning',
        field: 'boxCbm',
        itemId: item.id,
        message: `CBM по габаритам (${dimBoxCbmDec.toDecimalPlaces(6, CalcDecimal.ROUND_HALF_UP).toString()} м³) расходится с указанным CBM коробки (${declaredBoxCbm.toString()} м³).`,
        details: {
          fromDimensions: dimBoxCbmDec.toDecimalPlaces(6, CalcDecimal.ROUND_HALF_UP).toString(),
          declaredBoxCbm: declaredBoxCbm.toString(),
        },
      });
    }
    resolvedBoxCbm = declaredBoxCbm.toString();
  } else if (boxCbmRes.value) {
    resolvedBoxCbm = boxCbmRes.value;
  } else if (dimBoxCbmDec) {
    resolvedBoxCbm = dimBoxCbmDec.toDecimalPlaces(6, CalcDecimal.ROUND_HALF_UP).toString();
  }

  if (resolvedBoxCbm && resolvedBoxesCount !== null) {
    const computedTotalCbm = new CalcDecimal(resolvedBoxCbm).mul(resolvedBoxesCount);
    if (totalCbmRes.value) {
      const declaredTotalCbm = new CalcDecimal(totalCbmRes.value);
      if (!withinCbmTolerance(computedTotalCbm, declaredTotalCbm, ABS_TOTAL_CBM_TOLERANCE)) {
        issues.push({
          code: 'TOTAL_CBM_MISMATCH',
          severity: 'warning',
          field: 'totalCbm',
          itemId: item.id,
          message: `Расхождение объёма позиции: ${resolvedBoxesCount} кор × ${resolvedBoxCbm} м³ = ${computedTotalCbm.toDecimalPlaces(4, CalcDecimal.ROUND_HALF_UP).toString()} м³, а в инвойсе указано ${declaredTotalCbm.toString()} м³.`,
        });
      }
      resolvedTotalCbm = declaredTotalCbm.toString();
    } else {
      resolvedTotalCbm = computedTotalCbm.toDecimalPlaces(6, CalcDecimal.ROUND_HALF_UP).toString();
    }
  } else if (!resolvedBoxCbm && totalCbmRes.value && resolvedBoxesCount !== null) {
    resolvedBoxCbm = new CalcDecimal(totalCbmRes.value)
      .div(resolvedBoxesCount)
      .toDecimalPlaces(6, CalcDecimal.ROUND_HALF_UP)
      .toString();
  }

  if (!resolvedBoxCbm && !resolvedTotalCbm) {
    if (catalogMatch?.catalogBoxCbm) {
      issues.push({
        code: 'CATALOG_CBM_AVAILABLE',
        severity: 'info',
        field: 'boxCbm',
        itemId: item.id,
        message: `В инвойсе нет CBM, но в каталоге найден товар «${catalogMatch.productName}» (${catalogMatch.catalogBoxCbm} м³/кор) — можно подставить автоматически.`,
        details: {
          catalogBoxCbm: catalogMatch.catalogBoxCbm,
          productId: catalogMatch.productId,
        },
      });
    }
    issues.push({
      code: 'MISSING_CBM',
      severity: 'warning',
      field: 'boxCbm',
      itemId: item.id,
      message:
        'Не указан объём CBM или габариты коробки (требуется для распределения доставки карго).',
    });
  }

  // 3. Валюта, цена и математическая сверка суммы строки
  const itemCurrencyNorm = normalizeInvoiceCurrency(item.currency, item.rawCurrencyText);
  const resolvedCurrency = itemCurrencyNorm.currency ?? defaultCurrency;

  if (itemCurrencyNorm.unsupportedText) {
    issues.push({
      code: 'UNSUPPORTED_CURRENCY',
      severity: 'warning',
      field: 'currency',
      itemId: item.id,
      message: `Неподдерживаемая валюта «${itemCurrencyNorm.unsupportedText}». Cargo Calculator поддерживает CNY, USD и UZS.`,
    });
  } else if (!resolvedCurrency) {
    issues.push({
      code: 'MISSING_CURRENCY',
      severity: 'warning',
      field: 'currency',
      itemId: item.id,
      message: 'Валюта цены не определена — выберите CNY, USD или UZS перед переносом.',
    });
  }

  const unitPriceRes = parseNonNegativeDecimal(item.unitPrice);
  const lineTotalRes = parseNonNegativeDecimal(item.lineTotal);

  if (unitPriceRes.invalid) {
    issues.push({
      code: 'INVALID_NUMBER',
      severity: 'error',
      field: 'unitPrice',
      itemId: item.id,
      message: 'Некорректная цена за единицу.',
    });
  } else if (unitPriceRes.value === null) {
    issues.push({
      code: 'MISSING_PRICE',
      severity: 'error',
      field: 'unitPrice',
      itemId: item.id,
      message: 'Не указана цена товара.',
    });
  }

  if (lineTotalRes.invalid) {
    issues.push({
      code: 'INVALID_NUMBER',
      severity: 'warning',
      field: 'lineTotal',
      itemId: item.id,
      message: 'Некорректная сумма по строке в инвойсе.',
    });
  }

  let inferredPriceBasis: InvoicePriceBasis = item.priceBasis ?? 'unknown';
  let expectedLineTotal: string | null = null;
  let lineTotalDiff: string | null = null;

  if (unitPriceRes.value !== null && resolvedTotalUnits !== null && resolvedTotalUnits > 0) {
    const unitPriceDec = new CalcDecimal(unitPriceRes.value);
    const expectedByUnits = unitPriceDec.mul(resolvedTotalUnits);
    expectedLineTotal = expectedByUnits.toDecimalPlaces(2, CalcDecimal.ROUND_HALF_UP).toString();

    if (lineTotalRes.value !== null) {
      const declaredDec = new CalcDecimal(lineTotalRes.value);
      const diffDec = expectedByUnits.minus(declaredDec);
      lineTotalDiff = diffDec.toDecimalPlaces(2, CalcDecimal.ROUND_HALF_UP).toString();

      if (withinMoneyTolerance(expectedByUnits, declaredDec)) {
        inferredPriceBasis = 'per_unit';
      } else {
        // Проверяем частую ловушку китайских инвойсов: указана цена за КОРОБКУ, а не за штуку
        const canCheckBoxPrice =
          resolvedBoxesCount !== null &&
          resolvedBoxesCount > 0 &&
          resolvedBoxesCount !== resolvedTotalUnits;

        if (
          canCheckBoxPrice &&
          withinMoneyTolerance(unitPriceDec.mul(resolvedBoxesCount!), declaredDec)
        ) {
          inferredPriceBasis = 'per_box';
          const unitsHint = resolvedUnitsPerBox ?? computedUnitsPerBox;
          const suggestedUnitPrice =
            unitsHint && unitsHint > 0
              ? unitPriceDec
                  .div(unitsHint)
                  .toDecimalPlaces(4, CalcDecimal.ROUND_HALF_UP)
                  .toString()
              : null;
          issues.push({
            code: 'PRICE_LIKELY_PER_BOX',
            severity: 'warning',
            field: 'unitPrice',
            itemId: item.id,
            message: `Похоже, цена ${unitPriceRes.value} указана за коробку (${resolvedBoxesCount} кор × ${unitPriceRes.value} = ${declaredDec.toString()}), а не за штуку${suggestedUnitPrice ? ` (цена 1 шт ≈ ${suggestedUnitPrice})` : ''}. Проверьте перед переносом.`,
            details: {
              boxesCount: resolvedBoxesCount,
              unitsPerBox: unitsHint,
              suggestedUnitPrice,
            },
          });
        } else {
          issues.push({
            code: 'LINE_TOTAL_MISMATCH',
            severity: 'error',
            field: 'lineTotal',
            itemId: item.id,
            message: `Расхождение суммы строки: ${resolvedTotalUnits} шт × ${unitPriceRes.value} = ${expectedLineTotal}, а в документе указано ${lineTotalRes.value} (разница ${lineTotalDiff}).`,
            details: {
              expectedLineTotal,
              declaredLineTotal: lineTotalRes.value,
              diff: lineTotalDiff,
            },
          });
        }
      }
    }
  } else if (
    unitPriceRes.value !== null &&
    resolvedBoxesCount !== null &&
    resolvedBoxesCount > 0 &&
    lineTotalRes.value !== null
  ) {
    const expectedByBoxes = new CalcDecimal(unitPriceRes.value).mul(resolvedBoxesCount);
    const declaredDec = new CalcDecimal(lineTotalRes.value);
    if (withinMoneyTolerance(expectedByBoxes, declaredDec)) {
      inferredPriceBasis = 'per_box';
    }
  }

  // 4. Вес (справочно)
  const grossWeightRes = parsePositiveDecimal(item.grossWeightKg);
  const netWeightRes = parsePositiveDecimal(item.netWeightKg);
  if (grossWeightRes.invalid || netWeightRes.invalid) {
    issues.push({
      code: 'INVALID_NUMBER',
      severity: 'info',
      field: 'weightKg',
      itemId: item.id,
      message: 'Некорректное значение веса позиции (кг).',
    });
  }
  const resolvedWeightKg = grossWeightRes.value ?? netWeightRes.value ?? null;

  // 5. Уверенность распознавания
  if (typeof item.confidence === 'number' && item.confidence < LOW_CONFIDENCE_THRESHOLD) {
    issues.push({
      code: 'LOW_CONFIDENCE',
      severity: 'warning',
      field: 'confidence',
      itemId: item.id,
      message: `Низкая уверенность распознавания строки (${Math.round(item.confidence * 100)}%) — сверьте цифры с оригиналом.`,
      details: { confidence: item.confidence },
    });
  }

  return {
    id: item.id,
    raw: item,
    selected: true,
    displayName,
    sku,
    supplierName: supplierMatch?.supplierName ?? itemSupplierName,
    categoryName: item.categoryName?.trim() || catalogMatch?.categoryName || null,
    recognizedBoxesCount,
    recognizedUnitsPerBox,
    recognizedTotalUnits,
    computedBoxesCount,
    computedUnitsPerBox,
    computedTotalUnits,
    resolvedBoxesCount,
    resolvedUnitsPerBox,
    resolvedTotalUnits,
    resolvedUnitPrice: unitPriceRes.value,
    resolvedCurrency,
    inferredPriceBasis,
    declaredLineTotal: lineTotalRes.value,
    expectedLineTotal,
    lineTotalDiff,
    resolvedDimensionsCm,
    resolvedBoxCbm,
    resolvedTotalCbm,
    resolvedWeightKg,
    catalogMatch,
    supplierMatch,
    issues,
  };
}

function validateExpense(
  expense: RawExtractedInvoiceExpense,
  index: number,
  defaultCurrency: CurrencyCode | null
): ValidatedInvoiceExpense {
  const issues: InvoiceValidationIssue[] = [];
  const title = expense.title.trim() || `Доп. расход №${index + 1}`;
  const amountRes = parseNonNegativeDecimal(expense.amount);

  if (amountRes.invalid || amountRes.value === null) {
    issues.push({
      code: 'INVALID_NUMBER',
      severity: 'error',
      field: 'amount',
      expenseId: expense.id,
      message: `Расход «${title}»: некорректная или пустая сумма.`,
    });
  }

  const currencyNorm = normalizeInvoiceCurrency(expense.currency, expense.rawCurrencyText);
  const resolvedCurrency = currencyNorm.currency ?? defaultCurrency;
  if (currencyNorm.unsupportedText) {
    issues.push({
      code: 'UNSUPPORTED_CURRENCY',
      severity: 'warning',
      field: 'currency',
      expenseId: expense.id,
      message: `Расход «${title}»: неподдерживаемая валюта «${currencyNorm.unsupportedText}».`,
    });
  } else if (!resolvedCurrency) {
    issues.push({
      code: 'MISSING_CURRENCY',
      severity: 'warning',
      field: 'currency',
      expenseId: expense.id,
      message: `Расход «${title}»: не указана валюта.`,
    });
  }

  if (typeof expense.confidence === 'number' && expense.confidence < LOW_CONFIDENCE_THRESHOLD) {
    issues.push({
      code: 'LOW_CONFIDENCE',
      severity: 'warning',
      field: 'confidence',
      expenseId: expense.id,
      message: `Расход «${title}»: низкая уверенность распознавания (${Math.round(expense.confidence * 100)}%).`,
    });
  }

  return {
    id: expense.id,
    raw: expense,
    selected: true,
    title,
    resolvedAmount: amountRes.value,
    resolvedCurrency,
    issues,
  };
}

/**
 * Детерминированная проверка извлечённого инвойса с использованием Decimal.js и Zod.
 * Не изменяет существующие данные и не выполняет расчёт себестоимости.
 */
export function validateExtractedInvoice(
  input: unknown,
  options: ValidateInvoiceOptions = {}
): InvoiceValidationResult {
  const extraction = parseRawInvoiceExtraction(input);
  const resolvedDocumentType = resolveInvoiceDocumentType(extraction);
  const documentIssues: InvoiceValidationIssue[] = [];

  if (resolvedDocumentType === 'unknown') {
    documentIssues.push({
      code: 'UNKNOWN_DOCUMENT_TYPE',
      severity: 'warning',
      field: 'documentType',
      message:
        'Не удалось однозначно определить тип документа (инвойс поставщика или карго). Выберите тип вручную на экране проверки.',
    });
  }

  const defaultCurrencyNorm = normalizeInvoiceCurrency(
    extraction.defaultCurrency,
    extraction.rawDefaultCurrencyText
  );
  const defaultCurrency = defaultCurrencyNorm.currency;
  if (defaultCurrencyNorm.unsupportedText) {
    documentIssues.push({
      code: 'UNSUPPORTED_CURRENCY',
      severity: 'warning',
      field: 'defaultCurrency',
      message: `В документе указана неподдерживаемая валюта «${defaultCurrencyNorm.unsupportedText}». Поддерживаются CNY, USD и UZS.`,
    });
  }

  const documentSupplierMatch = matchSupplierInCatalog(extraction.supplierName, options.catalog);

  const items = extraction.items.map((item, idx) =>
    validateItem(
      item,
      idx,
      extraction,
      defaultCurrency,
      documentSupplierMatch?.supplierId ?? null,
      options.catalog
    )
  );

  // Обнаружение потенциальных дублей позиций (например, при нахлёсте двух фотографий одного инвойса)
  const seenKeys = new Map<string, string>();
  for (const item of items) {
    const skuKey = normalizeSkuToken(item.sku);
    const nameKey = normalizeCatalogMatchText(item.displayName);
    const priceKey = item.resolvedUnitPrice ?? '';
    const compositeKey =
      skuKey.length >= 3
        ? `sku:${skuKey}|p:${priceKey}`
        : nameKey.length >= 3
          ? `name:${nameKey}|p:${priceKey}`
          : '';
    if (!compositeKey) {
      continue;
    }
    const existingItemId = seenKeys.get(compositeKey);
    if (existingItemId) {
      item.issues.push({
        code: 'DUPLICATE_LINE_CANDIDATE',
        severity: 'warning',
        field: 'originalName',
        itemId: item.id,
        message: `Возможный дубль позиции «${item.displayName}» (совпадает с другой строкой по названию/артикулу и цене — проверьте стык страниц).`,
        details: { duplicateOfItemId: existingItemId },
      });
    } else {
      seenKeys.set(compositeKey, item.id);
    }
  }

  const expenses = extraction.expenses.map((exp, idx) =>
    validateExpense(exp, idx, defaultCurrency)
  );

  const cargo = validateCargoSection(extraction.cargo, defaultCurrency);

  // Сверка итогов документа (только если позиции в одной валюте)
  const itemCurrencies = new Set<CurrencyCode>();
  let itemsSumDec = new CalcDecimal(0);
  let hasAnyItemSum = false;
  let totalCbmDec = new CalcDecimal(0);
  let hasAnyItemCbm = false;
  let totalWeightDec = new CalcDecimal(0);
  let hasAnyWeight = false;

  for (const item of items) {
    if (item.resolvedCurrency) {
      itemCurrencies.add(item.resolvedCurrency);
    }
    const effectiveLine = item.declaredLineTotal ?? item.expectedLineTotal;
    if (effectiveLine !== null) {
      itemsSumDec = itemsSumDec.plus(effectiveLine);
      hasAnyItemSum = true;
    }
    if (item.resolvedTotalCbm !== null) {
      totalCbmDec = totalCbmDec.plus(item.resolvedTotalCbm);
      hasAnyItemCbm = true;
    }
    if (item.resolvedWeightKg !== null) {
      totalWeightDec = totalWeightDec.plus(item.resolvedWeightKg);
      hasAnyWeight = true;
    }
  }

  // Распознанные итоги уровня документа (хранятся отдельно от сумм позиций)
  const declaredBoxesRes = parseNonNegativeInt(extraction.declaredTotalBoxes);
  if (declaredBoxesRes.invalid) {
    documentIssues.push({
      code: 'INVALID_NUMBER',
      severity: 'warning',
      field: 'declaredTotalBoxes',
      message: 'Некорректное общее количество коробок в шапке/итогах документа.',
    });
  }
  const declaredCbmRes = parsePositiveDecimal(extraction.declaredTotalCbm);
  if (declaredCbmRes.invalid) {
    documentIssues.push({
      code: 'INVALID_NUMBER',
      severity: 'warning',
      field: 'declaredTotalCbm',
      message: 'Некорректное значение общего объёма (CBM) в шапке/итогах документа.',
    });
  }
  const declaredWeightRes = parsePositiveDecimal(extraction.declaredTotalWeightKg);
  if (declaredWeightRes.invalid) {
    documentIssues.push({
      code: 'INVALID_NUMBER',
      severity: 'warning',
      field: 'declaredTotalWeightKg',
      message: 'Некорректное значение общего веса (кг) в шапке/итогах документа.',
    });
  }

  const declaredTotalBoxes = declaredBoxesRes.value ?? cargo?.totalBoxes ?? null;
  const declaredTotalCbm = declaredCbmRes.value ?? cargo?.totalCbm ?? null;
  const declaredTotalWeightKg = declaredWeightRes.value ?? cargo?.totalWeightKg ?? null;

  const itemsComputedTotalCbm = hasAnyItemCbm
    ? totalCbmDec.toDecimalPlaces(6, CalcDecimal.ROUND_HALF_UP).toString()
    : null;
  const itemsComputedTotalWeightKg = hasAnyWeight
    ? totalWeightDec.toDecimalPlaces(3, CalcDecimal.ROUND_HALF_UP).toString()
    : null;

  const itemsCurrency: CurrencyCode | 'MIXED' | null =
    itemCurrencies.size === 0
      ? defaultCurrency
      : itemCurrencies.size === 1
        ? Array.from(itemCurrencies)[0]
        : 'MIXED';

  let expensesInItemsCurrencyDec = new CalcDecimal(0);
  if (itemsCurrency && itemsCurrency !== 'MIXED') {
    for (const exp of expenses) {
      if (exp.resolvedAmount !== null && exp.resolvedCurrency === itemsCurrency) {
        expensesInItemsCurrencyDec = expensesInItemsCurrencyDec.plus(exp.resolvedAmount);
      }
    }
  }

  const declaredSubtotalRes = parseNonNegativeDecimal(extraction.declaredSubtotal);
  const declaredGrandTotalRes = parseNonNegativeDecimal(extraction.declaredGrandTotal);
  const declaredTotalStr = declaredGrandTotalRes.value ?? declaredSubtotalRes.value ?? null;

  let grandTotalDiff: string | null = null;
  if (
    hasAnyItemSum &&
    itemsCurrency &&
    itemsCurrency !== 'MIXED' &&
    declaredTotalStr !== null
  ) {
    const declaredDec = new CalcDecimal(declaredTotalStr);
    const sumItemsOnly = itemsSumDec;
    const sumWithExpenses = itemsSumDec.plus(expensesInItemsCurrencyDec);

    const matchesItemsOnly = withinMoneyTolerance(sumItemsOnly, declaredDec);
    const matchesWithExpenses = withinMoneyTolerance(sumWithExpenses, declaredDec);

    if (!matchesItemsOnly && !matchesWithExpenses) {
      const diffDec = sumWithExpenses.minus(declaredDec);
      grandTotalDiff = diffDec.toDecimalPlaces(2, CalcDecimal.ROUND_HALF_UP).toString();
      documentIssues.push({
        code: 'GRAND_TOTAL_MISMATCH',
        severity: 'warning',
        field: 'declaredGrandTotal',
        message: `Сумма распознанных строк (${sumWithExpenses.toDecimalPlaces(2, CalcDecimal.ROUND_HALF_UP).toString()} ${itemsCurrency}) не совпадает с итогом в документе (${declaredDec.toString()} ${itemsCurrency}, разница ${grandTotalDiff}). Возможно, пропущена строка, страница или скидка.`,
        details: {
          computedTotal: sumWithExpenses.toDecimalPlaces(2, CalcDecimal.ROUND_HALF_UP).toString(),
          declaredTotal: declaredDec.toString(),
          diff: grandTotalDiff,
        },
      });
    }
  }

  // Если смешанный инвойс содержит и товары с CBM, и общий CBM карго — сверяем их
  let cargoCbmDiffWarned = false;
  if (cargo?.totalCbm && totalCbmDec.gt(0)) {
    const cargoCbmDec = new CalcDecimal(cargo.totalCbm);
    const relDiff = cargoCbmDec.minus(totalCbmDec).abs().div(cargoCbmDec);
    if (relDiff.gt('0.05')) {
      cargoCbmDiffWarned = true;
      documentIssues.push({
        code: 'CARGO_CBM_DIFFERS_FROM_ITEMS',
        severity: 'warning',
        field: 'cargo.totalCbm',
        message: `Общий CBM в карго-части (${cargoCbmDec.toString()} м³) отличается от суммы CBM позиций (${totalCbmDec.toDecimalPlaces(4, CalcDecimal.ROUND_HALF_UP).toString()} м³) более чем на 5%.`,
      });
    }
  }

  // Предупреждения, если общий объём или вес документа известен, но не может быть автоматически распределён по позициям
  const hasMissingCbmItems = items.some((i) => i.resolvedBoxCbm === null);
  if (declaredTotalCbm !== null && items.length > 0) {
    if (!hasAnyItemCbm || hasMissingCbmItems) {
      documentIssues.push({
        code: 'DOCUMENT_CBM_NOT_DISTRIBUTED',
        severity: 'warning',
        field: 'declaredTotalCbm',
        message: `В документе указан общий объём ${declaredTotalCbm} м³, но объём/габариты по отдельным позициям отсутствуют. Общий CBM сохранён отдельно и не распределён автоматически по товарам — укажите CBM или габариты коробок вручную.`,
        details: {
          declaredTotalCbm,
          itemsComputedTotalCbm,
        },
      });
    } else if (!cargoCbmDiffWarned) {
      const docCbmDec = new CalcDecimal(declaredTotalCbm);
      const relDiff = docCbmDec.minus(totalCbmDec).abs().div(docCbmDec);
      if (relDiff.gt('0.05')) {
        documentIssues.push({
          code: 'TOTAL_CBM_MISMATCH',
          severity: 'warning',
          field: 'declaredTotalCbm',
          message: `Общий CBM в документе (${docCbmDec.toString()} м³) отличается от суммы CBM позиций (${totalCbmDec.toDecimalPlaces(4, CalcDecimal.ROUND_HALF_UP).toString()} м³) более чем на 5%.`,
        });
      }
    }
  }

  if (declaredTotalWeightKg !== null && items.length > 0 && !hasAnyWeight) {
    documentIssues.push({
      code: 'DOCUMENT_WEIGHT_NOT_DISTRIBUTED',
      severity: 'warning',
      field: 'declaredTotalWeightKg',
      message: `В документе указан общий вес ${declaredTotalWeightKg} кг, но вес по отдельным позициям отсутствует. Общий вес сохранён отдельно без автоматического распределения по товарам.`,
      details: {
        declaredTotalWeightKg,
      },
    });
  }

  const allIssues: InvoiceValidationIssue[] = [
    ...documentIssues,
    ...items.flatMap((i) => i.issues),
    ...expenses.flatMap((e) => e.issues),
    ...(cargo?.issues ?? []),
  ];

  const errorCount = allIssues.filter((i) => i.severity === 'error').length;
  const warningCount = allIssues.filter((i) => i.severity === 'warning').length;
  const infoCount = allIssues.filter((i) => i.severity === 'info').length;

  const canTransferToDraft =
    resolvedDocumentType === 'cargo_invoice'
      ? cargo !== null || expenses.length > 0
      : items.length > 0;

  return {
    extraction,
    resolvedDocumentType,
    items,
    expenses,
    cargo,
    documentSupplierMatch,
    issues: allIssues,
    summary: {
      totalItems: items.length,
      selectedItems: items.filter((i) => i.selected).length,
      totalExpenses: expenses.length,
      errorCount,
      warningCount,
      infoCount,
      itemsCurrency,
      computedItemsTotal: hasAnyItemSum
        ? itemsSumDec.toDecimalPlaces(2, CalcDecimal.ROUND_HALF_UP).toString()
        : null,
      computedExpensesInItemsCurrency:
        itemsCurrency && itemsCurrency !== 'MIXED' && expensesInItemsCurrencyDec.gt(0)
          ? expensesInItemsCurrencyDec.toDecimalPlaces(2, CalcDecimal.ROUND_HALF_UP).toString()
          : null,
      declaredGrandTotal: declaredTotalStr,
      grandTotalDiff,
      declaredTotalBoxes,
      declaredTotalCbm,
      declaredTotalWeightKg,
      itemsComputedTotalCbm,
      itemsComputedTotalWeightKg,
      effectiveTotalCbm: itemsComputedTotalCbm ?? declaredTotalCbm ?? null,
      computedTotalCbm: itemsComputedTotalCbm ?? '0',
      computedTotalWeightKg: itemsComputedTotalWeightKg ?? declaredTotalWeightKg ?? null,
      hasMissingCbmItems,
      canTransferToDraft,
    },
  };
}
