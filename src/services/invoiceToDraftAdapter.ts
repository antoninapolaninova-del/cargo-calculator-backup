import { CalcDecimal, type CurrencyCode } from '../core/calculator';
import type {
  ShipmentEditorDraftExpense,
  ShipmentEditorDraftItem,
  ShipmentEditorDraftRecord,
} from '../db/cargoDb';
import type { ExchangeRates } from '../types/cargo';
import type {
  InvoiceDraftTransferResult,
  InvoiceItemLogisticsMeta,
  InvoiceValidationIssue,
  InvoiceValidationResult,
  ValidatedInvoiceItem,
} from '../types/invoiceImport';
import {
  buildInitialEditorDraft,
  createClientEntityId,
  toCbmInputString,
} from '../utils/shipmentHelpers';
import { calculateUnitBoxCbm } from '../utils/cbm';

export interface TransferSupplierInvoiceOptions {
  userId: string;
  rates: ExchangeRates;
  /**
   * Обязательное явное подтверждение пользователя.
   * Без userConfirmed === true перенос блокируется (инвариант безопасности Этапа 8).
   */
  userConfirmed: boolean;
  /** Подставлять CBM и габариты из совпавшего товара каталога, если в инвойсе их нет */
  applyCatalogCbmIfMissing?: boolean;
  /** Добавлять ли [SKU] в название позиции (по умолчанию false, так как SKU пишется в отдельное поле sku) */
  includeSkuInProductName?: boolean;
  /** Добавлять сводку по номеру инвойса, весу и SKU в поле примечаний черновика */
  appendLogisticsNotes?: boolean;
  /** Валюта по умолчанию для строк, где валюта не определена */
  fallbackCurrency?: CurrencyCode;
  /** Переопределение названия поставки */
  titleOverride?: string;
  /** Ограничить перенос только указанными ID позиций */
  selectedItemIds?: string[];
  /** Ограничить перенос только указанными ID расходов */
  selectedExpenseIds?: string[];
}

export interface ApplyCargoInvoiceOptions {
  userId: string;
  /** Обязательное явное подтверждение пользователя */
  userConfirmed: boolean;
  /** Перезаписывать ли существующий тариф карго (USD/CBM) */
  overwriteCargoRate?: boolean;
  /**
   * 'auto': если тариф в USD/CBM — заполняет cargoRateRaw; если по весу/в др. валюте/фиксом — добавляет как доп. расход.
   * 'always_as_expense': всегда добавляет сумму фрахта как отдельный доп. расход.
   */
  freightExpenseMode?: 'auto' | 'always_as_expense';
  selectedExpenseIds?: string[];
}

function assertUserConfirmed(userConfirmed: boolean): void {
  if (userConfirmed !== true) {
    throw new Error(
      'Перенос данных инвойса невозможен без явного подтверждения пользователя.'
    );
  }
}

function formatProductNameWithOptionalSku(
  baseName: string,
  sku: string | null,
  includeSku: boolean
): string {
  const cleanName = baseName.trim();
  if (!includeSku || !sku || !sku.trim()) {
    return cleanName;
  }
  const cleanSku = sku.trim();
  if (cleanName.toLowerCase().includes(cleanSku.toLowerCase())) {
    return cleanName;
  }
  return `[${cleanSku}] ${cleanName}`;
}

function resolveUnitPriceForDraft(item: ValidatedInvoiceItem): string {
  if (item.resolvedUnitPrice === null) {
    return '';
  }
  // Если валидатор определил, что цена в документе указана за коробку, а штук в коробке > 1 —
  // переводим в точную цену за 1 шт через CalcDecimal без потери точности.
  if (
    item.inferredPriceBasis === 'per_box' &&
    item.resolvedUnitsPerBox !== null &&
    item.resolvedUnitsPerBox > 1
  ) {
    return new CalcDecimal(item.resolvedUnitPrice)
      .div(item.resolvedUnitsPerBox)
      .toDecimalPlaces(6, CalcDecimal.ROUND_HALF_UP)
      .toString();
  }
  return item.resolvedUnitPrice;
}

/**
 * Формирует ShipmentEditorDraftRecord из проверенного инвойса поставщика (или смешанного инвойса).
 * НЕ сохраняет поставку в Dexie и НЕ вызывает upsertShipment — результат передаётся в ShipmentEditor.
 */
export function buildShipmentDraftFromSupplierInvoice(
  validation: InvoiceValidationResult,
  options: TransferSupplierInvoiceOptions
): InvoiceDraftTransferResult {
  assertUserConfirmed(options.userConfirmed);

  const applyCatalogCbm = options.applyCatalogCbmIfMissing ?? true;
  const includeSku = options.includeSkuInProductName ?? false;
  const appendNotes = options.appendLogisticsNotes ?? true;
  const fallbackCurrency: CurrencyCode = options.fallbackCurrency ?? 'CNY';

  const allowedItemIds = options.selectedItemIds ? new Set(options.selectedItemIds) : null;
  const allowedExpenseIds = options.selectedExpenseIds ? new Set(options.selectedExpenseIds) : null;

  const selectedItems = validation.items.filter((item) =>
    allowedItemIds ? allowedItemIds.has(item.id) : item.selected
  );
  if (selectedItems.length === 0) {
    throw new Error('Выберите хотя бы одну товарную позицию инвойса для переноса в поставку.');
  }

  const selectedExpenses = validation.expenses.filter((exp) =>
    allowedExpenseIds ? allowedExpenseIds.has(exp.id) : exp.selected
  );

  const baseDraft = buildInitialEditorDraft(options.userId, options.rates);
  const logisticsMetaByItemId: Record<string, InvoiceItemLogisticsMeta> = {};
  const transferWarnings: InvoiceValidationIssue[] = [];

  const draftItems: ShipmentEditorDraftItem[] = selectedItems.map((item) => {
    const draftItemId = createClientEntityId();
    const match = item.catalogMatch;

    let boxesCount = item.resolvedBoxesCount;
    let unitsPerBox = item.resolvedUnitsPerBox;

    // Не подставляем «1» автоматически: подстановка упаковки из каталога возможна только при applyCatalogCbm
    if (boxesCount === null && unitsPerBox === null && item.resolvedTotalUnits !== null) {
      if (
        applyCatalogCbm &&
        match?.catalogUnitsPerBox &&
        match.catalogUnitsPerBox > 0 &&
        item.resolvedTotalUnits % match.catalogUnitsPerBox === 0
      ) {
        unitsPerBox = match.catalogUnitsPerBox;
        boxesCount = item.resolvedTotalUnits / match.catalogUnitsPerBox;
      }
    } else if (
      boxesCount !== null &&
      unitsPerBox === null &&
      applyCatalogCbm &&
      match?.catalogUnitsPerBox &&
      match.catalogUnitsPerBox > 0
    ) {
      unitsPerBox = match.catalogUnitsPerBox;
    }

    const dims =
      item.resolvedDimensionsCm ?? (applyCatalogCbm ? match?.catalogDimensionsCm ?? null : null);

    let boxCbmRaw = item.resolvedBoxCbm ?? '';
    if (!boxCbmRaw && applyCatalogCbm && match?.catalogBoxCbm) {
      boxCbmRaw = match.catalogBoxCbm;
    }
    if (!boxCbmRaw && dims) {
      boxCbmRaw = toCbmInputString(
        calculateUnitBoxCbm(dims.lengthCm, dims.widthCm, dims.heightCm)
      );
    }

    const computedFromDims = dims
      ? calculateUnitBoxCbm(dims.lengthCm, dims.widthCm, dims.heightCm)
      : null;
    const isManualCbmOverride =
      computedFromDims !== null &&
      boxCbmRaw !== '' &&
      Math.abs(computedFromDims - Number(boxCbmRaw)) > 1e-7;

    const supplierId =
      item.supplierMatch?.supplierId ??
      match?.supplierId ??
      validation.documentSupplierMatch?.supplierId ??
      null;
    const supplierName =
      item.supplierMatch?.supplierName ??
      item.supplierName ??
      match?.supplierName ??
      validation.documentSupplierMatch?.supplierName ??
      validation.extraction.supplierName?.trim() ??
      null;

    const productName = formatProductNameWithOptionalSku(
      item.displayName || match?.productName || 'Товар из инвойса',
      item.sku,
      includeSku
    );

    const priceCurrency: CurrencyCode = item.resolvedCurrency ?? fallbackCurrency;
    const priceValueRaw = resolveUnitPriceForDraft(item);

    logisticsMetaByItemId[draftItemId] = {
      sku: item.sku,
      weightKg: item.resolvedWeightKg,
      originalName: item.raw.originalName,
      sourcePage: item.raw.sourcePage ?? null,
    };

    for (const issue of item.issues) {
      if (issue.severity === 'error' || issue.severity === 'warning') {
        if (issue.code === 'MISSING_CBM' && boxCbmRaw !== '') {
          continue;
        }
        transferWarnings.push(issue);
      }
    }

    return {
      id: draftItemId,
      productId: match?.productId ?? null,
      supplierId,
      productName,
      categoryName: item.categoryName ?? match?.categoryName ?? null,
      supplierName,
      boxesCountRaw: boxesCount !== null ? String(boxesCount) : '',
      unitsPerBoxRaw: unitsPerBox !== null ? String(unitsPerBox) : '',
      boxLengthRaw: dims ? String(dims.lengthCm) : '',
      boxWidthRaw: dims ? String(dims.widthCm) : '',
      boxHeightRaw: dims ? String(dims.heightCm) : '',
      boxCbmRaw,
      isManualCbmOverride,
      priceCurrency,
      priceValueRaw,
      sku: item.sku?.trim() ? item.sku.trim() : null,
      weight_kg: item.resolvedWeightKg ?? null,
    };
  });

  const draftExpenses: ShipmentEditorDraftExpense[] = selectedExpenses
    .filter((exp) => exp.resolvedAmount !== null)
    .map((exp) => ({
      id: createClientEntityId(),
      title: exp.title,
      amountRaw: exp.resolvedAmount!,
      currency: exp.resolvedCurrency ?? fallbackCurrency,
    }));

  // Если это смешанный инвойс с карго-секцией — подтягиваем ставку USD/CBM или фрахт
  let cargoRateRaw = baseDraft.cargoRateRaw;
  if (validation.cargo) {
    if (
      validation.cargo.ratePerCbm !== null &&
      (validation.cargo.rateCurrency === 'USD' || validation.cargo.rateCurrency === null)
    ) {
      cargoRateRaw = validation.cargo.ratePerCbm;
    } else if (
      validation.cargo.declaredFreightTotal !== null ||
      validation.cargo.expectedFreightTotal !== null
    ) {
      const freightAmount =
        validation.cargo.declaredFreightTotal ?? validation.cargo.expectedFreightTotal!;
      draftExpenses.push({
        id: createClientEntityId(),
        title: validation.cargo.carrierName
          ? `Доставка карго (${validation.cargo.carrierName})`
          : 'Доставка карго из инвойса',
        amountRaw: freightAmount,
        currency: validation.cargo.rateCurrency ?? fallbackCurrency,
      });
    }
  }

  // Название и дата поставки
  const docTitleParts = [
    validation.extraction.supplierName?.trim() ||
      validation.documentSupplierMatch?.supplierName ||
      'Инвойс',
    validation.extraction.documentNumber?.trim()
      ? `№${validation.extraction.documentNumber.trim()}`
      : null,
  ].filter(Boolean);

  const title =
    options.titleOverride?.trim() ||
    (docTitleParts.length > 0 ? docTitleParts.join(' ') : 'Поставка из инвойса');

  const shipmentDate =
    validation.extraction.documentDate?.trim() &&
    /^\d{4}-\d{2}-\d{2}$/.test(validation.extraction.documentDate.trim())
      ? validation.extraction.documentDate.trim()
      : baseDraft.shipmentDate;

  for (const docIssue of validation.issues) {
    if (
      !docIssue.itemId &&
      !docIssue.expenseId &&
      (docIssue.severity === 'error' || docIssue.severity === 'warning')
    ) {
      transferWarnings.push(docIssue);
    }
  }

  const notesLines: string[] = [];
  if (appendNotes) {
    if (validation.extraction.documentNumber?.trim()) {
      notesLines.push(`Инвойс №${validation.extraction.documentNumber.trim()}`);
    }
    if (validation.summary.declaredTotalCbm) {
      const suffix = validation.summary.itemsComputedTotalCbm ? '' : ' (не распределён по позициям)';
      notesLines.push(`Общий объём по инвойсу: ${validation.summary.declaredTotalCbm} м³${suffix}`);
    }
    const effectiveWeight =
      validation.summary.declaredTotalWeightKg ?? validation.summary.computedTotalWeightKg;
    if (effectiveWeight) {
      notesLines.push(`Вес по инвойсу: ${effectiveWeight} кг`);
    }
    const skuCount = Object.values(logisticsMetaByItemId).filter((m) => Boolean(m.sku)).length;
    if (skuCount > 0) {
      notesLines.push(`Позиций с артикулом (SKU): ${skuCount}`);
    }
  }

  const draft: ShipmentEditorDraftRecord = {
    ...baseDraft,
    title,
    shipmentDate,
    cargoRateRaw,
    notes: notesLines.join(' · '),
    items: draftItems,
    expenses: draftExpenses,
    savedAt: new Date().toISOString(),
  };

  return {
    draft,
    logisticsMetaByItemId,
    appliedItemsCount: draftItems.length,
    appliedExpensesCount: draftExpenses.length,
    warnings: transferWarnings,
  };
}

/**
 * Применяет проверенный инвойс карго-компании к существующему черновику поставки
 * (возвращает новый ShipmentEditorDraftRecord, не мутируя исходный объект и не записывая в БД).
 */
export function applyCargoInvoiceToDraft(
  targetDraft: ShipmentEditorDraftRecord,
  validation: InvoiceValidationResult,
  options: ApplyCargoInvoiceOptions
): InvoiceDraftTransferResult {
  assertUserConfirmed(options.userConfirmed);

  if (targetDraft.userId !== options.userId) {
    throw new Error('Нет доступа к черновику поставки другого пользователя.');
  }

  const overwriteCargoRate = options.overwriteCargoRate ?? true;
  const freightMode = options.freightExpenseMode ?? 'auto';
  const allowedExpenseIds = options.selectedExpenseIds ? new Set(options.selectedExpenseIds) : null;

  const warnings: InvoiceValidationIssue[] = [];
  const nextExpenses: ShipmentEditorDraftExpense[] = [...targetDraft.expenses];
  let nextCargoRateRaw = targetDraft.cargoRateRaw;
  let addedExpensesCount = 0;

  const cargo = validation.cargo;

  // 1. Сверяем общий CBM карго-инвойса с суммарным CBM позиций в целевом черновике
  if (cargo?.totalCbm) {
    let draftTotalCbm = new CalcDecimal(0);
    for (const item of targetDraft.items) {
      const boxes = Number(item.boxesCountRaw);
      const boxCbm = Number(item.boxCbmRaw);
      if (Number.isFinite(boxes) && boxes > 0 && Number.isFinite(boxCbm) && boxCbm > 0) {
        draftTotalCbm = draftTotalCbm.plus(new CalcDecimal(boxes).mul(boxCbm));
      }
    }
    if (draftTotalCbm.gt(0)) {
      const cargoCbm = new CalcDecimal(cargo.totalCbm);
      const relDiff = cargoCbm.minus(draftTotalCbm).abs().div(cargoCbm);
      if (relDiff.gt('0.05')) {
        warnings.push({
          code: 'CARGO_CBM_DIFFERS_FROM_ITEMS',
          severity: 'warning',
          field: 'cargo.totalCbm',
          message: `Объём в карго-инвойсе (${cargoCbm.toString()} м³) отличается от суммарного CBM позиций поставки (${draftTotalCbm.toDecimalPlaces(4, CalcDecimal.ROUND_HALF_UP).toString()} м³) более чем на 5%.`,
        });
      }
    }
  }

  // 2. Тариф карго (USD/CBM) или перенос фрахта в доп. расходы
  if (cargo) {
    const canSetUsdCbmRate =
      freightMode === 'auto' &&
      cargo.ratePerCbm !== null &&
      (cargo.rateCurrency === 'USD' || cargo.rateCurrency === null);

    if (canSetUsdCbmRate) {
      if (overwriteCargoRate || !nextCargoRateRaw.trim()) {
        nextCargoRateRaw = cargo.ratePerCbm!;
      }
    } else if (cargo.declaredFreightTotal !== null || cargo.expectedFreightTotal !== null) {
      const freightAmount = cargo.declaredFreightTotal ?? cargo.expectedFreightTotal!;
      const labelSuffix = cargo.ratePerKg
        ? ' (по весу)'
        : cargo.carrierName
          ? ` (${cargo.carrierName})`
          : '';
      nextExpenses.push({
        id: createClientEntityId(),
        title: `Доставка карго${labelSuffix}`,
        amountRaw: freightAmount,
        currency: cargo.rateCurrency ?? 'USD',
      });
      addedExpensesCount += 1;
    }

    for (const issue of cargo.issues) {
      if (issue.severity === 'error' || issue.severity === 'warning') {
        warnings.push(issue);
      }
    }
  }

  // 3. Дополнительные сборы из карго-инвойса (обрешётка, упаковка, страховка и т.д.)
  const selectedExpenses = validation.expenses.filter((exp) =>
    allowedExpenseIds ? allowedExpenseIds.has(exp.id) : exp.selected
  );
  for (const exp of selectedExpenses) {
    if (exp.resolvedAmount === null) {
      continue;
    }
    nextExpenses.push({
      id: createClientEntityId(),
      title: exp.title,
      amountRaw: exp.resolvedAmount,
      currency: exp.resolvedCurrency ?? cargo?.rateCurrency ?? 'USD',
    });
    addedExpensesCount += 1;
  }

  // 4. Добавляем трек / перевозчика / вес в примечания поставки
  const cargoNoteParts = [
    cargo?.carrierName ? `Карго: ${cargo.carrierName}` : null,
    cargo?.trackingCode ? `Трек: ${cargo.trackingCode}` : null,
    cargo?.totalWeightKg ? `Вес карго: ${cargo.totalWeightKg} кг` : null,
    cargo?.totalCbm ? `Объём карго: ${cargo.totalCbm} м³` : null,
  ].filter(Boolean);

  const mergedNotes = [targetDraft.notes.trim(), cargoNoteParts.join(', ')]
    .filter(Boolean)
    .join(' · ');

  const nextDraft: ShipmentEditorDraftRecord = {
    ...targetDraft,
    cargoRateRaw: nextCargoRateRaw,
    expenses: nextExpenses,
    notes: mergedNotes,
    savedAt: new Date().toISOString(),
  };

  return {
    draft: nextDraft,
    logisticsMetaByItemId: {},
    appliedItemsCount: 0,
    appliedExpensesCount: addedExpensesCount,
    warnings,
  };
}
