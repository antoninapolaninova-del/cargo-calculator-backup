import type { CurrencyCode } from '../core/calculator';
import type { ShipmentEditorDraftRecord } from '../db/cargoDb';

export type InvoiceDocumentType =
  | 'supplier_invoice'
  | 'cargo_invoice'
  | 'mixed'
  | 'unknown';

export type InvoiceSourceFormat = 'image' | 'pdf' | 'xlsx' | 'csv';

export type InvoiceLanguageHint = 'zh' | 'en' | 'ru' | 'mixed' | 'unknown';

export type InvoicePriceBasis = 'per_unit' | 'per_box' | 'unknown';

export type InvoiceIssueSeverity = 'error' | 'warning' | 'info';

export type InvoiceIssueCode =
  | 'MISSING_PRODUCT_NAME'
  | 'MISSING_PRICE'
  | 'MISSING_CURRENCY'
  | 'UNSUPPORTED_CURRENCY'
  | 'MISSING_QUANTITY'
  | 'MISSING_PACKAGING_BREAKDOWN'
  | 'MISSING_CBM'
  | 'INVALID_NUMBER'
  | 'LINE_TOTAL_MISMATCH'
  | 'PRICE_LIKELY_PER_BOX'
  | 'PACKAGING_QTY_MISMATCH'
  | 'DIMENSIONS_CBM_MISMATCH'
  | 'TOTAL_CBM_MISMATCH'
  | 'GRAND_TOTAL_MISMATCH'
  | 'CARGO_FREIGHT_TOTAL_MISMATCH'
  | 'CARGO_CBM_DIFFERS_FROM_ITEMS'
  | 'CARGO_WEIGHT_PRICED_ONLY'
  | 'CARGO_NON_USD_RATE'
  | 'LOW_CONFIDENCE'
  | 'AMBIGUOUS_VALUE'
  | 'DUPLICATE_LINE_CANDIDATE'
  | 'UNKNOWN_DOCUMENT_TYPE'
  | 'CATALOG_CBM_AVAILABLE'
  | 'DOCUMENT_CBM_NOT_DISTRIBUTED'
  | 'DOCUMENT_WEIGHT_NOT_DISTRIBUTED';

export interface InvoiceValidationIssue {
  code: InvoiceIssueCode;
  severity: InvoiceIssueSeverity;
  field: string;
  itemId?: string;
  expenseId?: string;
  message: string;
  details?: Record<string, string | number | null>;
}

export interface InvoiceSourcePageMeta {
  pageNumber: number;
  fileName: string;
  sheetName?: string | null;
  format: InvoiceSourceFormat;
}

/**
 * Сырая позиция товара, извлечённая парсером (Excel/CSV) или AI (фото/PDF).
 * Числовые поля принимают строки или числа, чтобы не терять десятичную точность до Decimal.js.
 */
export interface RawExtractedInvoiceItem {
  id: string;
  sourcePage?: number | null;
  sourceRow?: number | null;
  rawText?: string | null;
  originalName: string;
  translatedName?: string | null;
  sku?: string | null;
  supplierName?: string | null;
  categoryName?: string | null;
  boxesCount?: number | string | null;
  unitsPerBox?: number | string | null;
  totalQty?: number | string | null;
  unitLabel?: string | null;
  unitPrice?: number | string | null;
  priceBasis?: InvoicePriceBasis;
  currency?: CurrencyCode | null;
  rawCurrencyText?: string | null;
  lineTotal?: number | string | null;
  boxLengthCm?: number | string | null;
  boxWidthCm?: number | string | null;
  boxHeightCm?: number | string | null;
  dimensionsRaw?: string | null;
  boxCbm?: number | string | null;
  totalCbm?: number | string | null;
  grossWeightKg?: number | string | null;
  netWeightKg?: number | string | null;
  confidence?: number | null;
  notes?: string | null;
}

export interface RawExtractedInvoiceExpense {
  id: string;
  title: string;
  amount: number | string | null;
  currency?: CurrencyCode | null;
  rawCurrencyText?: string | null;
  sourcePage?: number | null;
  confidence?: number | null;
  notes?: string | null;
}

export interface RawExtractedCargoInfo {
  carrierName?: string | null;
  trackingCode?: string | null;
  totalBoxes?: number | string | null;
  totalCbm?: number | string | null;
  totalWeightKg?: number | string | null;
  ratePerCbm?: number | string | null;
  ratePerKg?: number | string | null;
  rateCurrency?: CurrencyCode | null;
  rawRateCurrencyText?: string | null;
  declaredFreightTotal?: number | string | null;
  declaredGrandTotal?: number | string | null;
  notes?: string | null;
}

export interface RawInvoiceExtraction {
  id: string;
  sourceFormat: InvoiceSourceFormat;
  sourceFiles: InvoiceSourcePageMeta[];
  detectedLanguage: InvoiceLanguageHint;
  documentType: InvoiceDocumentType;
  documentNumber?: string | null;
  documentDate?: string | null;
  supplierName?: string | null;
  supplierContact?: string | null;
  defaultCurrency?: CurrencyCode | null;
  rawDefaultCurrencyText?: string | null;
  declaredSubtotal?: number | string | null;
  declaredGrandTotal?: number | string | null;
  /** Общее количество коробок по документу (если указано в шапке/итогах инвойса) */
  declaredTotalBoxes?: number | string | null;
  /** Общий объём CBM по документу (хранится отдельно и не распределяется автоматически по позициям) */
  declaredTotalCbm?: number | string | null;
  /** Общий вес по документу в кг (хранится отдельно и не распределяется автоматически по позициям) */
  declaredTotalWeightKg?: number | string | null;
  cargo?: RawExtractedCargoInfo | null;
  items: RawExtractedInvoiceItem[];
  expenses: RawExtractedInvoiceExpense[];
  parserWarnings?: string[];
  extractedAt: string;
}

export interface CatalogProductMatch {
  productId: string;
  productName: string;
  supplierId: string | null;
  supplierName: string | null;
  categoryId: string | null;
  categoryName: string | null;
  score: number;
  reasons: string[];
  catalogBoxCbm: string | null;
  catalogUnitsPerBox: number | null;
  catalogDimensionsCm: {
    lengthCm: number;
    widthCm: number;
    heightCm: number;
  } | null;
}

export interface CatalogSupplierMatch {
  supplierId: string;
  supplierName: string;
  score: number;
  reasons: string[];
}

export interface ValidatedInvoiceItem {
  id: string;
  raw: RawExtractedInvoiceItem;
  selected: boolean;
  displayName: string;
  sku: string | null;
  supplierName: string | null;
  categoryName: string | null;
  /** Распознанные напрямую из документа значения упаковки (без подстановки и догадок) */
  recognizedBoxesCount: number | null;
  recognizedUnitsPerBox: number | null;
  recognizedTotalUnits: number | null;
  /** Расчётные/предположительные значения упаковки (хранятся отдельно от распознанных) */
  computedBoxesCount: number | null;
  computedUnitsPerBox: number | null;
  computedTotalUnits: number | null;
  resolvedBoxesCount: number | null;
  resolvedUnitsPerBox: number | null;
  resolvedTotalUnits: number | null;
  resolvedUnitPrice: string | null;
  resolvedCurrency: CurrencyCode | null;
  inferredPriceBasis: InvoicePriceBasis;
  declaredLineTotal: string | null;
  expectedLineTotal: string | null;
  lineTotalDiff: string | null;
  resolvedDimensionsCm: {
    lengthCm: number;
    widthCm: number;
    heightCm: number;
  } | null;
  resolvedBoxCbm: string | null;
  resolvedTotalCbm: string | null;
  resolvedWeightKg: string | null;
  catalogMatch: CatalogProductMatch | null;
  supplierMatch: CatalogSupplierMatch | null;
  issues: InvoiceValidationIssue[];
}

export interface ValidatedInvoiceExpense {
  id: string;
  raw: RawExtractedInvoiceExpense;
  selected: boolean;
  title: string;
  resolvedAmount: string | null;
  resolvedCurrency: CurrencyCode | null;
  issues: InvoiceValidationIssue[];
}

export interface ValidatedCargoSummary {
  carrierName: string | null;
  trackingCode: string | null;
  totalBoxes: number | null;
  totalCbm: string | null;
  totalWeightKg: string | null;
  ratePerCbm: string | null;
  ratePerKg: string | null;
  rateCurrency: CurrencyCode | null;
  declaredFreightTotal: string | null;
  expectedFreightTotal: string | null;
  declaredGrandTotal: string | null;
  issues: InvoiceValidationIssue[];
}

export interface InvoiceValidationSummary {
  totalItems: number;
  selectedItems: number;
  totalExpenses: number;
  errorCount: number;
  warningCount: number;
  infoCount: number;
  itemsCurrency: CurrencyCode | 'MIXED' | null;
  computedItemsTotal: string | null;
  computedExpensesInItemsCurrency: string | null;
  declaredGrandTotal: string | null;
  grandTotalDiff: string | null;
  /** Распознанные итоги уровня документа (хранятся отдельно от сумм позиций) */
  declaredTotalBoxes: number | null;
  declaredTotalCbm: string | null;
  declaredTotalWeightKg: string | null;
  /** Суммы, рассчитанные строго по отдельным товарным позициям (null, если у позиций нет данных) */
  itemsComputedTotalCbm: string | null;
  itemsComputedTotalWeightKg: string | null;
  /** Итоговый CBM для отображения: сумма позиций, либо (если позиции без CBM) общий CBM документа */
  effectiveTotalCbm: string | null;
  /** Обратная совместимость: строковая сумма CBM по позициям ('0', если позиции без CBM) */
  computedTotalCbm: string;
  computedTotalWeightKg: string | null;
  hasMissingCbmItems: boolean;
  canTransferToDraft: boolean;
}

export interface InvoiceValidationResult {
  extraction: RawInvoiceExtraction;
  resolvedDocumentType: InvoiceDocumentType;
  items: ValidatedInvoiceItem[];
  expenses: ValidatedInvoiceExpense[];
  cargo: ValidatedCargoSummary | null;
  documentSupplierMatch: CatalogSupplierMatch | null;
  issues: InvoiceValidationIssue[];
  summary: InvoiceValidationSummary;
}

/**
 * Дополнительные логистические метаданные позиции (SKU и вес), сохраняемые рядом с черновиком
 * до согласованного расширения схемы DbShipmentItem.
 */
export interface InvoiceItemLogisticsMeta {
  sku: string | null;
  weightKg: string | null;
  originalName: string;
  sourcePage: number | null;
}

export interface InvoiceDraftTransferResult {
  draft: ShipmentEditorDraftRecord;
  logisticsMetaByItemId: Record<string, InvoiceItemLogisticsMeta>;
  appliedItemsCount: number;
  appliedExpensesCount: number;
  warnings: InvoiceValidationIssue[];
}
