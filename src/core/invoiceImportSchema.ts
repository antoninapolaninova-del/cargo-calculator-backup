import { z } from 'zod';
import { CalcDecimal, type CurrencyCode } from './calculator';
import { currencyCodeSchema } from './validation';
import type { RawInvoiceExtraction } from '../types/invoiceImport';

export const invoiceDocumentTypeSchema = z.enum([
  'supplier_invoice',
  'cargo_invoice',
  'mixed',
  'unknown',
]);

export const invoiceSourceFormatSchema = z.enum(['image', 'pdf', 'xlsx', 'csv']);

export const invoiceLanguageHintSchema = z.enum(['zh', 'en', 'ru', 'mixed', 'unknown']);

export const invoicePriceBasisSchema = z.enum(['per_unit', 'per_box', 'unknown']);

const rawNumericValueSchema = z.union([z.number(), z.string()]).nullable().optional();

export const invoiceSourcePageMetaSchema = z.object({
  pageNumber: z.number().int().min(1),
  fileName: z.string().trim().min(1, 'Укажите имя исходного файла'),
  sheetName: z.string().trim().nullable().optional(),
  format: invoiceSourceFormatSchema,
});

export const rawExtractedInvoiceItemSchema = z.object({
  id: z.string().trim().min(1, 'Идентификатор позиции инвойса обязателен'),
  sourcePage: z.number().int().min(1).nullable().optional(),
  sourceRow: z.number().int().min(1).nullable().optional(),
  rawText: z.string().nullable().optional(),
  originalName: z.string().default(''),
  translatedName: z.string().nullable().optional(),
  sku: z.string().nullable().optional(),
  supplierName: z.string().nullable().optional(),
  categoryName: z.string().nullable().optional(),
  boxesCount: rawNumericValueSchema,
  unitsPerBox: rawNumericValueSchema,
  totalQty: rawNumericValueSchema,
  unitLabel: z.string().nullable().optional(),
  unitPrice: rawNumericValueSchema,
  priceBasis: invoicePriceBasisSchema.optional().default('unknown'),
  currency: currencyCodeSchema.nullable().optional(),
  rawCurrencyText: z.string().nullable().optional(),
  lineTotal: rawNumericValueSchema,
  boxLengthCm: rawNumericValueSchema,
  boxWidthCm: rawNumericValueSchema,
  boxHeightCm: rawNumericValueSchema,
  dimensionsRaw: z.string().nullable().optional(),
  boxCbm: rawNumericValueSchema,
  totalCbm: rawNumericValueSchema,
  grossWeightKg: rawNumericValueSchema,
  netWeightKg: rawNumericValueSchema,
  confidence: z.number().finite().min(0).max(1).nullable().optional(),
  notes: z.string().nullable().optional(),
});

export const rawExtractedInvoiceExpenseSchema = z.object({
  id: z.string().trim().min(1, 'Идентификатор расхода инвойса обязателен'),
  title: z.string().default(''),
  amount: rawNumericValueSchema,
  currency: currencyCodeSchema.nullable().optional(),
  rawCurrencyText: z.string().nullable().optional(),
  sourcePage: z.number().int().min(1).nullable().optional(),
  confidence: z.number().finite().min(0).max(1).nullable().optional(),
  notes: z.string().nullable().optional(),
});

export const rawExtractedCargoInfoSchema = z.object({
  carrierName: z.string().nullable().optional(),
  trackingCode: z.string().nullable().optional(),
  totalBoxes: rawNumericValueSchema,
  totalCbm: rawNumericValueSchema,
  totalWeightKg: rawNumericValueSchema,
  ratePerCbm: rawNumericValueSchema,
  ratePerKg: rawNumericValueSchema,
  rateCurrency: currencyCodeSchema.nullable().optional(),
  rawRateCurrencyText: z.string().nullable().optional(),
  declaredFreightTotal: rawNumericValueSchema,
  declaredGrandTotal: rawNumericValueSchema,
  notes: z.string().nullable().optional(),
});

export const rawInvoiceExtractionSchema = z.object({
  id: z.string().trim().min(1, 'Идентификатор сессии импорта обязателен'),
  sourceFormat: invoiceSourceFormatSchema,
  sourceFiles: z
    .array(invoiceSourcePageMetaSchema)
    .min(1, 'Необходимо указать хотя бы один исходный файл или страницу'),
  detectedLanguage: invoiceLanguageHintSchema.default('unknown'),
  documentType: invoiceDocumentTypeSchema.default('unknown'),
  documentNumber: z.string().nullable().optional(),
  documentDate: z.string().nullable().optional(),
  supplierName: z.string().nullable().optional(),
  supplierContact: z.string().nullable().optional(),
  defaultCurrency: currencyCodeSchema.nullable().optional(),
  rawDefaultCurrencyText: z.string().nullable().optional(),
  declaredSubtotal: rawNumericValueSchema,
  declaredGrandTotal: rawNumericValueSchema,
  declaredTotalBoxes: rawNumericValueSchema,
  declaredTotalCbm: rawNumericValueSchema,
  declaredTotalWeightKg: rawNumericValueSchema,
  cargo: rawExtractedCargoInfoSchema.nullable().optional(),
  items: z.array(rawExtractedInvoiceItemSchema).default([]),
  expenses: z.array(rawExtractedInvoiceExpenseSchema).default([]),
  parserWarnings: z.array(z.string()).optional().default([]),
  extractedAt: z.string().trim().min(1, 'Укажите время извлечения документа'),
});

/**
 * Переводит полноширинные китайские цифры и разделители в стандартный ASCII.
 */
export function normalizeFullWidthChars(raw: string): string {
  return raw
    .replace(/[\uFF10-\uFF19]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[\uFF0E\u3002]/g, '.')
    .replace(/[\uFF0C\u3001]/g, ',')
    .replace(/[\uFF0D\u2212]/g, '-');
}

/**
 * Преобразует сырую числовую строку из инвойса (в т.ч. «¥1,250.50», «1 250,50», «RMB 38.5»,
 * «0.085 CBM», «12.5kg») в точную десятичную строку через CalcDecimal.
 */
export function normalizeInvoiceDecimalString(
  raw: number | string | null | undefined
): string | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) {
      return null;
    }
    return new CalcDecimal(raw).toString();
  }

  let cleaned = normalizeFullWidthChars(raw).trim();
  if (!cleaned) {
    return null;
  }

  // Убираем символы валют и единицы измерения, оставляя цифры, знаки и разделители
  cleaned = cleaned
    .replace(
      /(?:RMB|CNY|USD|US\$|UZS|SUM|EUR|RUB|PCS|CTNS?|BOXES?|SETS?|CBM|M3|M³|KG|KGS|CM|MM|元|人民币|美元|美金|件|箱|个|套|只|方|立方|公斤|千克|сум|сўм|шт|кор|кг|см|м3|м³)/gi,
      ''
    )
    .replace(/[¥￥$€₽]/g, '')
    .replace(/[\s\u00A0_']/g, '');

  if (!cleaned) {
    return null;
  }

  const hasComma = cleaned.includes(',');
  const hasDot = cleaned.includes('.');

  if (hasComma && hasDot) {
    // Определяем десятичный разделитель по последнему вхождению
    const lastComma = cleaned.lastIndexOf(',');
    const lastDot = cleaned.lastIndexOf('.');
    if (lastComma > lastDot) {
      // Формат 1.250,50
      cleaned = cleaned.replace(/\./g, '').replace(',', '.');
    } else {
      // Формат 1,250.50
      cleaned = cleaned.replace(/,/g, '');
    }
  } else if (hasComma) {
    const parts = cleaned.split(',');
    if (parts.length === 2 && parts[1].length !== 3) {
      // Например, «12,5» или «12,50» -> десятичная запятая
      cleaned = `${parts[0]}.${parts[1]}`;
    } else if (parts.length >= 2 && parts.slice(1).every((p) => p.length === 3)) {
      // Разделитель тысяч «1,250» или «1,250,000»
      cleaned = parts.join('');
    } else {
      cleaned = cleaned.replace(',', '.');
    }
  }

  // Строгая проверка формата числа
  if (!/^-?\d+(?:\.\d+)?$/.test(cleaned)) {
    return null;
  }

  try {
    const dec = new CalcDecimal(cleaned);
    if (!dec.isFinite()) {
      return null;
    }
    return dec.toString();
  } catch {
    return null;
  }
}

export interface CurrencyNormalizationResult {
  currency: CurrencyCode | null;
  unsupportedText: string | null;
}

/**
 * Распознаёт поддерживаемую валюту Cargo Calculator (CNY / USD / UZS)
 * из китайских, английских и русских обозначений.
 */
export function normalizeInvoiceCurrency(
  explicit: CurrencyCode | null | undefined,
  rawText?: string | null
): CurrencyNormalizationResult {
  if (explicit === 'CNY' || explicit === 'USD' || explicit === 'UZS') {
    return { currency: explicit, unsupportedText: null };
  }

  if (!rawText || !rawText.trim()) {
    return { currency: null, unsupportedText: null };
  }

  const text = normalizeFullWidthChars(rawText).trim();
  const upper = text.toUpperCase();

  if (
    upper.includes('CNY') ||
    upper.includes('RMB') ||
    text.includes('¥') ||
    text.includes('￥') ||
    text.includes('人民币') ||
    text.includes('元') ||
    upper.includes('YUAN') ||
    upper.includes('ЮАН')
  ) {
    return { currency: 'CNY', unsupportedText: null };
  }

  if (
    upper.includes('USD') ||
    upper.includes('US$') ||
    text.includes('$') ||
    text.includes('美元') ||
    text.includes('美金') ||
    upper.includes('DOLLAR') ||
    upper.includes('ДОЛЛ')
  ) {
    return { currency: 'USD', unsupportedText: null };
  }

  if (
    upper.includes('UZS') ||
    upper.includes('SUM') ||
    upper.includes('SOUM') ||
    upper.includes('СУМ') ||
    upper.includes('СЎМ')
  ) {
    return { currency: 'UZS', unsupportedText: null };
  }

  // Явно указана другая неподдерживаемая валюта (EUR, RUB, KZT и т.д.)
  if (/(?:EUR|€|RUB|₽|KZT|GBP|£|TRY|KRW|JPY)/i.test(text)) {
    return { currency: null, unsupportedText: text };
  }

  return { currency: null, unsupportedText: null };
}

/**
 * Разбирает строку габаритов вида «50*40*30cm», «50×40×30 см», «500*400*300mm», «0.5x0.4x0.3m»
 * и возвращает габариты в сантиметрах через CalcDecimal.
 */
export function parseDimensionsCmFromText(
  raw: string | null | undefined
): { lengthCm: number; widthCm: number; heightCm: number } | null {
  if (!raw || !raw.trim()) {
    return null;
  }

  const normalized = normalizeFullWidthChars(raw).trim();
  const match = normalized.match(
    /(\d+(?:[.,]\d+)?)\s*[*×xXхХ]\s*(\d+(?:[.,]\d+)?)\s*[*×xXхХ]\s*(\d+(?:[.,]\d+)?)\s*(mm|мм|cm|см|m|м)?/i
  );
  if (!match) {
    return null;
  }

  const lRaw = normalizeInvoiceDecimalString(match[1]);
  const wRaw = normalizeInvoiceDecimalString(match[2]);
  const hRaw = normalizeInvoiceDecimalString(match[3]);
  if (!lRaw || !wRaw || !hRaw) {
    return null;
  }

  const unit = (match[4] ?? 'cm').toLowerCase();
  let factor = new CalcDecimal(1);
  if (unit === 'mm' || unit === 'мм') {
    factor = new CalcDecimal('0.1');
  } else if (unit === 'm' || unit === 'м') {
    factor = new CalcDecimal(100);
  }

  const l = new CalcDecimal(lRaw).mul(factor);
  const w = new CalcDecimal(wRaw).mul(factor);
  const h = new CalcDecimal(hRaw).mul(factor);

  if (l.lte(0) || w.lte(0) || h.lte(0)) {
    return null;
  }

  return {
    lengthCm: l.toDecimalPlaces(3, CalcDecimal.ROUND_HALF_UP).toNumber(),
    widthCm: w.toDecimalPlaces(3, CalcDecimal.ROUND_HALF_UP).toNumber(),
    heightCm: h.toDecimalPlaces(3, CalcDecimal.ROUND_HALF_UP).toNumber(),
  };
}

export function parseRawInvoiceExtraction(input: unknown): RawInvoiceExtraction {
  const parsed = rawInvoiceExtractionSchema.safeParse(input);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const pathText = first?.path?.length ? ` (${first.path.join('.')})` : '';
    throw new Error(
      `Некорректная структура извлечённого инвойса${pathText}: ${first?.message ?? 'проверьте формат данных'}`
    );
  }
  return parsed.data as RawInvoiceExtraction;
}
