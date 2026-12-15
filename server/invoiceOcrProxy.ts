import crypto from 'crypto';
import express, { Router, type Request, type Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import { z } from 'zod';

export type GeminiInvoiceModelId = 'gemini-4-hydrogen' | 'gemini-3.5-flash-lite';
export type GeminiBillingTier = 'free' | 'paid';

export const ALLOWED_INVOICE_MODELS: readonly GeminiInvoiceModelId[] = [
  'gemini-4-hydrogen',
  'gemini-3.5-flash-lite',
] as const;

export const DEFAULT_INVOICE_MODEL: GeminiInvoiceModelId = 'gemini-4-hydrogen';

export const INVOICE_OCR_LIMITS = {
  maxPhotos: 10,
  maxPdfFiles: 2,
  maxPdfBytes: 12 * 1024 * 1024, // 12 МБ
  maxPdfPages: 15,
  maxSingleImageBytes: 8 * 1024 * 1024,
  maxTotalDecodedBytes: 14 * 1024 * 1024, // 14 МБ (~18.7 МБ в base64, безопасно < 20 МБ inline)
  maxJsonBodyLimit: '20mb',
  imageTimeoutMs: 60_000,
  pdfTimeoutMs: 90_000,
  rateLimitWindowMs: 60_000,
  rateLimitMaxRequests: 6,
  dedupCacheTtlMs: 15_000,
} as const;

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

export const ALLOWED_MEDIA_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
]);

export interface InvoiceOcrStatusPayload {
  configured: boolean;
  billingTier: GeminiBillingTier;
  defaultModel: GeminiInvoiceModelId;
  availableModels: readonly GeminiInvoiceModelId[];
  usesFilesApi: false;
  storeEnabled: false;
  limits: {
    maxPhotos: number;
    maxPdfFiles: number;
    maxPdfBytes: number;
    maxPdfPages: number;
    maxTotalDecodedBytes: number;
  };
}

export interface InvoiceInteractionCallParams {
  model: GeminiInvoiceModelId;
  input: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; mime_type: string; data: string }
    | { type: 'document'; mime_type: 'application/pdf'; data: string }
  >;
  system_instruction: string;
  response_format: {
    type: 'text';
    mime_type: 'application/json';
    schema: Record<string, unknown>;
  };
  store: false;
  generation_config?: {
    thinking_level?: 'low' | 'medium' | 'high';
  };
}

export interface InvoiceInteractionResult {
  output_text?: string;
}

export type InvoiceInteractionExecutor = (
  params: InvoiceInteractionCallParams,
  signal: AbortSignal
) => Promise<InvoiceInteractionResult>;

export interface InvoiceOcrProxyOptions {
  apiKey?: string | null;
  billingTier?: GeminiBillingTier;
  defaultModel?: GeminiInvoiceModelId;
  executor?: InvoiceInteractionExecutor;
  rateLimitMaxRequests?: number;
  rateLimitWindowMs?: number;
  imageTimeoutMs?: number;
  pdfTimeoutMs?: number;
  retryDelaysMs?: number[];
  nowMs?: () => number;
  logger?: (meta: Record<string, unknown>) => void;
}

const parseRequestFileSchema = z.object({
  fileName: z.string().trim().min(1).max(200),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']),
  dataBase64: z.string().min(16),
  pageOrder: z.number().int().min(1).max(50).optional(),
});

const parseRequestBodySchema = z.object({
  requestId: z
    .string()
    .trim()
    .min(6, 'Требуется корректный requestId.')
    .max(100, 'Слишком длинный requestId.')
    .regex(/^[A-Za-z0-9_-]+$/, 'Недопустимые символы в requestId.'),
  consentAccepted: z.literal(true, {
    error: 'Необходимо явное согласие пользователя перед отправкой документов в Gemini API.',
  }),
  consentVersion: z.string().trim().min(1, 'Укажите версию условий согласия.').max(64),
  model: z.enum(['gemini-4-hydrogen', 'gemini-3.5-flash-lite']).optional(),
  documentHint: z
    .enum(['auto', 'supplier_invoice', 'cargo_invoice', 'mixed'])
    .optional()
    .default('auto'),
  files: z.array(parseRequestFileSchema).min(1, 'Добавьте хотя бы один файл.').max(10),
});

// Серверная Zod-схема результата, синхронизированная с src/core/invoiceImportSchema.ts (Подэтап 8.1)
const rawNumericSchema = z.union([z.number(), z.string()]).nullable().optional();

const extractedItemServerSchema = z.object({
  id: z.string().trim().min(1).optional(),
  sourcePage: z.number().int().min(1).nullable().optional(),
  sourceRow: z.number().int().min(1).nullable().optional(),
  rawText: z.string().nullable().optional(),
  originalName: z.string().default(''),
  translatedName: z.string().nullable().optional(),
  sku: z.string().nullable().optional(),
  supplierName: z.string().nullable().optional(),
  categoryName: z.string().nullable().optional(),
  boxesCount: rawNumericSchema,
  unitsPerBox: rawNumericSchema,
  totalQty: rawNumericSchema,
  unitLabel: z.string().nullable().optional(),
  unitPrice: rawNumericSchema,
  priceBasis: z.enum(['per_unit', 'per_box', 'unknown']).optional().default('unknown'),
  currency: z.enum(['CNY', 'USD', 'UZS']).nullable().optional(),
  rawCurrencyText: z.string().nullable().optional(),
  lineTotal: rawNumericSchema,
  boxLengthCm: rawNumericSchema,
  boxWidthCm: rawNumericSchema,
  boxHeightCm: rawNumericSchema,
  dimensionsRaw: z.string().nullable().optional(),
  boxCbm: rawNumericSchema,
  totalCbm: rawNumericSchema,
  grossWeightKg: rawNumericSchema,
  netWeightKg: rawNumericSchema,
  confidence: z.number().finite().min(0).max(1).nullable().optional(),
  notes: z.string().nullable().optional(),
});

const extractedExpenseServerSchema = z.object({
  id: z.string().trim().min(1).optional(),
  title: z.string().default(''),
  amount: rawNumericSchema,
  currency: z.enum(['CNY', 'USD', 'UZS']).nullable().optional(),
  rawCurrencyText: z.string().nullable().optional(),
  sourcePage: z.number().int().min(1).nullable().optional(),
  confidence: z.number().finite().min(0).max(1).nullable().optional(),
  notes: z.string().nullable().optional(),
});

const extractedCargoServerSchema = z
  .object({
    carrierName: z.string().nullable().optional(),
    trackingCode: z.string().nullable().optional(),
    totalBoxes: rawNumericSchema,
    totalCbm: rawNumericSchema,
    totalWeightKg: rawNumericSchema,
    ratePerCbm: rawNumericSchema,
    ratePerKg: rawNumericSchema,
    rateCurrency: z.enum(['CNY', 'USD', 'UZS']).nullable().optional(),
    rawRateCurrencyText: z.string().nullable().optional(),
    declaredFreightTotal: rawNumericSchema,
    declaredGrandTotal: rawNumericSchema,
    notes: z.string().nullable().optional(),
  })
  .nullable()
  .optional();

const geminiOutputServerSchema = z.object({
  detectedLanguage: z.enum(['zh', 'en', 'ru', 'mixed', 'unknown']).default('unknown'),
  documentType: z
    .enum(['supplier_invoice', 'cargo_invoice', 'mixed', 'unknown'])
    .default('unknown'),
  documentNumber: z.string().nullable().optional(),
  documentDate: z.string().nullable().optional(),
  supplierName: z.string().nullable().optional(),
  supplierContact: z.string().nullable().optional(),
  defaultCurrency: z.enum(['CNY', 'USD', 'UZS']).nullable().optional(),
  rawDefaultCurrencyText: z.string().nullable().optional(),
  declaredSubtotal: rawNumericSchema,
  declaredGrandTotal: rawNumericSchema,
  declaredTotalBoxes: rawNumericSchema,
  declaredTotalCbm: rawNumericSchema,
  declaredTotalWeightKg: rawNumericSchema,
  cargo: extractedCargoServerSchema,
  items: z.array(extractedItemServerSchema).default([]),
  expenses: z.array(extractedExpenseServerSchema).default([]),
  parserWarnings: z.array(z.string()).optional().default([]),
});

/**
 * JSON Schema для структурированного ответа Interactions API (строчные JSON Schema типы).
 */
export const INVOICE_EXTRACTION_JSON_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    detectedLanguage: {
      type: 'string',
      enum: ['zh', 'en', 'ru', 'mixed', 'unknown'],
    },
    documentType: {
      type: 'string',
      enum: ['supplier_invoice', 'cargo_invoice', 'mixed', 'unknown'],
    },
    documentNumber: { type: 'string', nullable: true },
    documentDate: {
      type: 'string',
      nullable: true,
      description: 'ISO date YYYY-MM-DD if present in document',
    },
    supplierName: { type: 'string', nullable: true },
    supplierContact: { type: 'string', nullable: true },
    defaultCurrency: {
      type: 'string',
      enum: ['CNY', 'USD', 'UZS'],
      nullable: true,
    },
    rawDefaultCurrencyText: { type: 'string', nullable: true },
    declaredSubtotal: { type: 'string', nullable: true },
    declaredGrandTotal: { type: 'string', nullable: true },
    declaredTotalBoxes: {
      type: 'number',
      nullable: true,
      description: 'Document-level total cartons/boxes count if printed in invoice summary/footer',
    },
    declaredTotalCbm: {
      type: 'string',
      nullable: true,
      description: 'Document-level total volume in CBM (m3) if printed in invoice summary/footer',
    },
    declaredTotalWeightKg: {
      type: 'string',
      nullable: true,
      description: 'Document-level total gross/shipment weight in kg if printed in invoice summary/footer',
    },
    cargo: {
      type: 'object',
      nullable: true,
      properties: {
        carrierName: { type: 'string', nullable: true },
        trackingCode: { type: 'string', nullable: true },
        totalBoxes: { type: 'number', nullable: true },
        totalCbm: { type: 'string', nullable: true },
        totalWeightKg: { type: 'string', nullable: true },
        ratePerCbm: { type: 'string', nullable: true },
        ratePerKg: { type: 'string', nullable: true },
        rateCurrency: {
          type: 'string',
          enum: ['CNY', 'USD', 'UZS'],
          nullable: true,
        },
        rawRateCurrencyText: { type: 'string', nullable: true },
        declaredFreightTotal: { type: 'string', nullable: true },
        declaredGrandTotal: { type: 'string', nullable: true },
        notes: { type: 'string', nullable: true },
      },
    },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          sourcePage: { type: 'integer', nullable: true },
          sourceRow: { type: 'integer', nullable: true },
          originalName: { type: 'string' },
          translatedName: { type: 'string', nullable: true },
          sku: { type: 'string', nullable: true },
          supplierName: { type: 'string', nullable: true },
          categoryName: { type: 'string', nullable: true },
          boxesCount: { type: 'number', nullable: true },
          unitsPerBox: { type: 'number', nullable: true },
          totalQty: { type: 'number', nullable: true },
          unitLabel: { type: 'string', nullable: true },
          unitPrice: { type: 'string', nullable: true },
          priceBasis: {
            type: 'string',
            enum: ['per_unit', 'per_box', 'unknown'],
          },
          currency: {
            type: 'string',
            enum: ['CNY', 'USD', 'UZS'],
            nullable: true,
          },
          rawCurrencyText: { type: 'string', nullable: true },
          lineTotal: { type: 'string', nullable: true },
          boxLengthCm: { type: 'number', nullable: true },
          boxWidthCm: { type: 'number', nullable: true },
          boxHeightCm: { type: 'number', nullable: true },
          dimensionsRaw: { type: 'string', nullable: true },
          boxCbm: { type: 'string', nullable: true },
          totalCbm: { type: 'string', nullable: true },
          grossWeightKg: { type: 'string', nullable: true },
          netWeightKg: { type: 'string', nullable: true },
          confidence: { type: 'number', nullable: true },
          notes: { type: 'string', nullable: true },
        },
        required: ['originalName'],
      },
    },
    expenses: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          amount: { type: 'string', nullable: true },
          currency: {
            type: 'string',
            enum: ['CNY', 'USD', 'UZS'],
            nullable: true,
          },
          rawCurrencyText: { type: 'string', nullable: true },
          sourcePage: { type: 'integer', nullable: true },
          confidence: { type: 'number', nullable: true },
          notes: { type: 'string', nullable: true },
        },
        required: ['title'],
      },
    },
    parserWarnings: {
      type: 'array',
      items: { type: 'string' },
    },
  },
  required: ['detectedLanguage', 'documentType', 'items', 'expenses'],
};

const INVOICE_OCR_SYSTEM_INSTRUCTION = `You are a precision document extraction engine for China-to-Uzbekistan import invoices (Chinese zh-Hans, English, and Russian).
Extract ONLY facts explicitly visible in the provided invoice pages or PDF. NEVER invent, guess, or fabricate items, prices, SKU codes, dimensions, weights, or totals.

Rules:
1. Distinguish document types:
   - "supplier_invoice": factory/wholesaler commercial invoice or packing list with product rows.
   - "cargo_invoice": freight/logistics waybill charging per CBM (USD/CBM, $/方) or per KG (USD/kg) plus crate/insurance fees.
   - "mixed": contains both product rows and cargo shipping tariff/fees.
2. Document-level summary totals (CRITICAL):
   - If the invoice header or footer prints overall totals such as Total Cartons/Boxes (总箱数), Total Volume / Total CBM (总体积 / 总方数 / Total CBM), or Total Gross Weight (总毛重 / Total Weight / G.W.), ALWAYS extract them into top-level "declaredTotalBoxes", "declaredTotalCbm", and "declaredTotalWeightKg" (even for "supplier_invoice").
   - NEVER divide or distribute document-level "declaredTotalCbm" or "declaredTotalWeightKg" across individual product rows if per-item CBM, box dimensions, or per-item weight are NOT explicitly shown for those rows. Leave item "boxCbm", "totalCbm", "grossWeightKg", "netWeightKg" as null when absent on the row.
3. For each product row:
   - Preserve exact "originalName" from the document. If Chinese or English, provide a concise Russian translation in "translatedName" (if already Russian, set "translatedName" to null).
   - Extract "sku" (货号 / 型号 / 款号 / SKU / Item No / Артикул) if shown.
   - Extract "boxesCount" (箱数 / CTNS / Коробок), "unitsPerBox" (装箱数 / PCS/CTN / Шт в коробке), and "totalQty" (数量 / QTY / Всего шт) STRICTLY from what is explicitly written on the row.
   - CRITICAL for "unitsPerBox": ONLY set "unitsPerBox" when pieces-per-carton (PCS/CTN / 装箱数 / шт/кор) is explicitly written in the document. If pieces-per-carton is NOT printed in the document, you MUST set "unitsPerBox" to null. NEVER default "unitsPerBox" to 1 and NEVER guess or calculate "unitsPerBox" from totalQty / boxesCount.
   - Extract "unitPrice" and "lineTotal" as exact decimal strings without currency symbols (e.g. "18.50"). Set "priceBasis" to "per_box" if the unit price is clearly per carton/box instead of per piece, otherwise "per_unit" or "unknown".
   - Normalize currency to "CNY" (人民币/RMB/¥/元), "USD" ($/US$/美金), or "UZS" (сум/so'm). If another currency appears, set currency to null and put raw symbol/text in "rawCurrencyText".
   - Extract box dimensions in centimeters ("boxLengthCm", "boxWidthCm", "boxHeightCm") and raw text in "dimensionsRaw". Convert mm to cm (÷10) or m to cm (×100) only when unit is explicitly written.
   - Extract "boxCbm" (single carton CBM) and "totalCbm" (total CBM for the line) as decimal strings ONLY if explicitly printed for that row.
   - Extract "grossWeightKg" (毛重/G.W./Вес брутто) and "netWeightKg" (净重/N.W.) as decimal strings in kg ONLY if explicitly printed for that row.
   - Set "sourcePage" (1-based page number) and "confidence" (0..1; use <0.75 if text is blurry, skewed, or ambiguous).
4. Put shipping fees, wooden crate (打木架/木架/обрешётка), packing fees (包装费), insurance (保险), customs/handling fees into "expenses", NOT into "items".
5. Never duplicate rows across overlapping photos; if a row looks uncertain or partially cut off, add a clear Russian note to "parserWarnings".
6. Return strictly valid JSON conforming to the requested schema.`;

/**
 * Проверяет соответствие заявленного MIME-типа реальным magic bytes буфера.
 */
export function verifyFileSignature(
  buffer: Buffer,
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf'
): boolean {
  if (buffer.length < 12) {
    return false;
  }
  if (mimeType === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    );
  }
  if (mimeType === 'image/webp') {
    return (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  if (mimeType === 'application/pdf') {
    // Некоторые PDF имеют небольшой префикс/BOM перед %PDF- в первых 1024 байтах
    const head = buffer.subarray(0, Math.min(buffer.length, 1024)).toString('latin1');
    return head.includes('%PDF-');
  }
  return false;
}

/**
 * Безопасно оценивает количество страниц PDF по бинарному содержимому без сторонних зависимостей.
 */
export function countPdfPagesFromBuffer(buffer: Buffer): number {
  const latin1 = buffer.toString('latin1');
  // 1. Подсчёт объектов страниц /Type /Page (исключая /Type /Pages)
  const pageMatches = latin1.match(/\/Type\s*\/Page(?![sA-Za-z0-9])/g);
  const directCount = pageMatches ? pageMatches.length : 0;

  // 2. Максимальное значение /Count N в дереве страниц (/Type /Pages ... /Count N)
  let maxTreeCount = 0;
  const pagesTreeRegex = /\/Type\s*\/Pages\b[\s\S]{0,400}?\/Count\s+(\d+)/g;
  let match: RegExpExecArray | null = pagesTreeRegex.exec(latin1);
  while (match !== null) {
    const countVal = Number(match[1]);
    if (Number.isInteger(countVal) && countVal > maxTreeCount) {
      maxTreeCount = countVal;
    }
    match = pagesTreeRegex.exec(latin1);
  }

  return Math.max(directCount, maxTreeCount, 1);
}

function getClientIp(req: Request): string {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.trim()) {
    return forwarded.split(',')[0].trim();
  }
  return req.ip || req.socket.remoteAddress || 'unknown';
}

function resolveBillingTier(override?: GeminiBillingTier): GeminiBillingTier {
  if (override === 'free' || override === 'paid') {
    return override;
  }
  const envVal = (process.env.GEMINI_BILLING_TIER || '').trim().toLowerCase();
  return envVal === 'paid' ? 'paid' : 'free';
}

function resolveDefaultModel(override?: GeminiInvoiceModelId): GeminiInvoiceModelId {
  if (override && ALLOWED_INVOICE_MODELS.includes(override)) {
    return override;
  }
  const envVal = (process.env.GEMINI_INVOICE_MODEL || '').trim() as GeminiInvoiceModelId;
  if (ALLOWED_INVOICE_MODELS.includes(envVal)) {
    return envVal;
  }
  return DEFAULT_INVOICE_MODEL;
}

function extractUpstreamErrorStatus(err: unknown): {
  status: number;
  retryAfterSec?: number;
  rawCode?: string;
} {
  if (!err || typeof err !== 'object') {
    return { status: 502 };
  }
  const obj = err as Record<string, unknown>;
  const name = typeof obj.name === 'string' ? obj.name : '';
  const msg = typeof obj.message === 'string' ? obj.message : '';

  if (name === 'AbortError' || /abort|timed?\s*out/i.test(msg)) {
    return { status: 504, rawCode: 'TIMEOUT' };
  }

  const numericStatus =
    typeof obj.status === 'number'
      ? obj.status
      : typeof obj.statusCode === 'number'
        ? obj.statusCode
        : typeof (obj.error as Record<string, unknown> | undefined)?.code === 'number'
          ? Number((obj.error as Record<string, unknown>).code)
          : null;

  if (numericStatus === 429 || /RESOURCE_EXHAUSTED|429|quota|rate limit/i.test(msg)) {
    return { status: 429, retryAfterSec: 45, rawCode: 'RESOURCE_EXHAUSTED' };
  }
  if (numericStatus === 403 || /PERMISSION_DENIED|API_KEY_INVALID|API key not valid/i.test(msg)) {
    return { status: 403, rawCode: 'API_KEY_ERROR' };
  }
  if (numericStatus === 404 || /NOT_FOUND/i.test(msg)) {
    return { status: 404, rawCode: 'MODEL_NOT_FOUND' };
  }
  if (numericStatus === 413 || /PAYLOAD_TOO_LARGE|too large/i.test(msg)) {
    return { status: 413, rawCode: 'PAYLOAD_TOO_LARGE' };
  }
  if (numericStatus === 400 || /INVALID_ARGUMENT/i.test(msg)) {
    return { status: 400, rawCode: 'INVALID_ARGUMENT' };
  }
  if (numericStatus && numericStatus >= 500 && numericStatus <= 599) {
    return { status: numericStatus, rawCode: 'UPSTREAM_5XX' };
  }

  return { status: 502, rawCode: 'UPSTREAM_ERROR' };
}

function isRetryableStatus(status: number): boolean {
  return status === 500 || status === 502 || status === 503 || status === 504;
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
      return;
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function parseJsonFromModelText(rawText: string): unknown {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('Модель вернула пустой ответ.');
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    // Иногда модель оборачивает JSON в ```json ... ```
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced?.[1]) {
      return JSON.parse(fenced[1].trim());
    }
    throw new Error('Ответ модели не является корректным JSON.');
  }
}

function createDefaultGeminiExecutor(apiKey: string): InvoiceInteractionExecutor {
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });

  return async (params, signal) => {
    // Interactions API с обязательным store: false и прямым inline input (без Files API)
    const callPromise = (
      ai.interactions as unknown as {
        create: (body: Record<string, unknown>) => Promise<InvoiceInteractionResult>;
      }
    ).create({
      model: params.model,
      input: params.input,
      system_instruction: params.system_instruction,
      response_format: params.response_format,
      generation_config: params.generation_config,
      store: false,
    });

    if (signal.aborted) {
      throw Object.assign(new Error('Request aborted'), { name: 'AbortError' });
    }

    return await new Promise<InvoiceInteractionResult>((resolve, reject) => {
      const onAbort = () => {
        reject(Object.assign(new Error('Request timed out or aborted'), { name: 'AbortError' }));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      callPromise
        .then((res) => {
          signal.removeEventListener('abort', onAbort);
          resolve(res);
        })
        .catch((err) => {
          signal.removeEventListener('abort', onAbort);
          reject(err);
        });
    });
  };
}

export function createInvoiceOcrRouter(options: InvoiceOcrProxyOptions = {}): Router {
  const router = Router();
  const billingTier = resolveBillingTier(options.billingTier);
  const defaultModel = resolveDefaultModel(options.defaultModel);
  const rateLimitMax = options.rateLimitMaxRequests ?? INVOICE_OCR_LIMITS.rateLimitMaxRequests;
  const rateLimitWindowMs = options.rateLimitWindowMs ?? INVOICE_OCR_LIMITS.rateLimitWindowMs;
  const imageTimeoutMs = options.imageTimeoutMs ?? INVOICE_OCR_LIMITS.imageTimeoutMs;
  const pdfTimeoutMs = options.pdfTimeoutMs ?? INVOICE_OCR_LIMITS.pdfTimeoutMs;
  const retryDelaysMs = options.retryDelaysMs ?? [1500, 3500];
  const nowMs = options.nowMs ?? (() => Date.now());
  const logMeta =
    options.logger ??
    ((meta: Record<string, unknown>) => {
      console.info('[invoice-ocr]', JSON.stringify(meta));
    });

  // In-memory rate limiter (по IP) и защита от повторной отправки одного requestId
  const requestTimestampsByIp = new Map<string, number[]>();
  const inFlightRequests = new Set<string>();
  const recentResponses = new Map<string, { expiresAt: number; payload: unknown }>();

  // Локальный лимит JSON 20MB ТОЛЬКО для маршрута /api/invoices
  router.use(express.json({ limit: INVOICE_OCR_LIMITS.maxJsonBodyLimit }));

  // Обработка ошибки превышения размера тела express.json (413)
  router.use(
    (
      err: unknown,
      _req: Request,
      res: Response,
      next: express.NextFunction
    ) => {
      if (
        err &&
        typeof err === 'object' &&
        ((err as { type?: string }).type === 'entity.too.large' ||
          (err as { status?: number }).status === 413)
      ) {
        res.status(413).json({
          error:
            'Размер передаваемых файлов превышает лимит запроса (14 МБ / 20 МБ JSON). Уменьшите количество страниц или сожмите файлы.',
          code: 'PAYLOAD_TOO_LARGE',
        });
        return;
      }
      if (err instanceof SyntaxError) {
        res.status(400).json({
          error: 'Некорректный формат JSON в запросе.',
          code: 'BAD_JSON',
        });
        return;
      }
      next(err);
    }
  );

  router.get('/status', (_req: Request, res: Response) => {
    const apiKey =
      options.apiKey !== undefined ? options.apiKey : (process.env.GEMINI_API_KEY ?? '');
    const configured = Boolean(options.executor || (apiKey && apiKey.trim().length > 0));

    const payload: InvoiceOcrStatusPayload = {
      configured,
      billingTier,
      defaultModel,
      availableModels: ALLOWED_INVOICE_MODELS,
      usesFilesApi: false,
      storeEnabled: false,
      limits: {
        maxPhotos: INVOICE_OCR_LIMITS.maxPhotos,
        maxPdfFiles: INVOICE_OCR_LIMITS.maxPdfFiles,
        maxPdfBytes: INVOICE_OCR_LIMITS.maxPdfBytes,
        maxPdfPages: INVOICE_OCR_LIMITS.maxPdfPages,
        maxTotalDecodedBytes: INVOICE_OCR_LIMITS.maxTotalDecodedBytes,
      },
    };

    res.json(payload);
  });

  router.post('/parse', async (req: Request, res: Response) => {
    const startedAt = nowMs();
    const clientIp = getClientIp(req);

    // 1. Проверка структуры запроса и обязательного согласия пользователя
    const parsedBody = parseRequestBodySchema.safeParse(req.body);
    if (!parsedBody.success) {
      const firstMsg = parsedBody.error.issues[0]?.message || 'Некорректные параметры запроса.';
      res.status(400).json({
        error: firstMsg,
        code: 'VALIDATION_ERROR',
      });
      return;
    }

    const { requestId, files, documentHint } = parsedBody.data;
    const selectedModel: GeminiInvoiceModelId = parsedBody.data.model ?? defaultModel;

    // 2. Очистка просроченных записей кэша идемпотентности и проверка дубля requestId
    for (const [key, entry] of recentResponses.entries()) {
      if (entry.expiresAt <= startedAt) {
        recentResponses.delete(key);
      }
    }

    const cached = recentResponses.get(requestId);
    if (cached) {
      res.json(cached.payload);
      return;
    }

    if (inFlightRequests.has(requestId)) {
      res.status(409).json({
        error: 'Этот запрос распознавания уже выполняется. Дождитесь завершения текущей операции.',
        code: 'DUPLICATE_IN_FLIGHT',
      });
      return;
    }

    // 3. Проверка наличия ключа / исполнителя до расходования rate-limit
    const resolvedKey =
      options.apiKey !== undefined ? options.apiKey : (process.env.GEMINI_API_KEY ?? '');
    const hasConfiguredKey = Boolean(resolvedKey && resolvedKey.trim().length > 0);
    if (!options.executor && !hasConfiguredKey) {
      res.status(503).json({
        error:
          'Сервис распознавания фото и PDF не настроен на сервере (отсутствует GEMINI_API_KEY). Локальный импорт Excel/CSV работает без ограничений.',
        code: 'API_NOT_CONFIGURED',
      });
      return;
    }

    // 4. Sliding-window rate limiting по IP
    const ipWindow = (requestTimestampsByIp.get(clientIp) ?? []).filter(
      (ts) => startedAt - ts < rateLimitWindowMs
    );
    if (ipWindow.length >= rateLimitMax) {
      const oldestTs = ipWindow[0] ?? startedAt;
      const retryAfterSec = Math.max(1, Math.ceil((rateLimitWindowMs - (startedAt - oldestTs)) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: `Слишком много запросов распознавания. Повторите попытку через ${retryAfterSec} сек.`,
        code: 'RATE_LIMITED',
        retryAfterSec,
      });
      logMeta({
        event: 'rate_limited',
        requestId,
        status: 429,
        retryAfterSec,
      });
      return;
    }

    // 5. Проверка MIME, magic bytes, размеров и страниц PDF
    let photosCount = 0;
    let pdfCount = 0;
    let totalPdfPages = 0;
    let totalDecodedBytes = 0;

    const decodedFiles: Array<{
      fileName: string;
      mimeType: 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';
      base64Clean: string;
      byteLength: number;
      pageCount: number;
      pageOrder: number;
    }> = [];

    for (let idx = 0; idx < files.length; idx++) {
      const file = files[idx];
      if (!ALLOWED_MEDIA_MIME_TYPES.has(file.mimeType)) {
        res.status(400).json({
          error: `Неподдерживаемый формат файла "${file.fileName}". Разрешены только JPEG, PNG, WebP и PDF.`,
          code: 'UNSUPPORTED_MIME',
        });
        return;
      }

      const base64Clean = file.dataBase64.replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
      if (!/^[A-Za-z0-9+/=]+$/.test(base64Clean)) {
        res.status(400).json({
          error: `Файл "${file.fileName}" содержит повреждённые данные base64.`,
          code: 'INVALID_BASE64',
        });
        return;
      }

      const buf = Buffer.from(base64Clean, 'base64');
      if (!verifyFileSignature(buf, file.mimeType)) {
        res.status(400).json({
          error: `Содержимое файла "${file.fileName}" не соответствует заявленному типу ${file.mimeType}.`,
          code: 'INVALID_FILE_SIGNATURE',
        });
        return;
      }

      totalDecodedBytes += buf.length;
      if (totalDecodedBytes > INVOICE_OCR_LIMITS.maxTotalDecodedBytes) {
        res.status(413).json({
          error:
            'Общий размер выбранных файлов превышает 14 МБ. Уменьшите количество страниц или разделите документ.',
          code: 'PAYLOAD_TOO_LARGE',
        });
        return;
      }

      if (file.mimeType === 'application/pdf') {
        pdfCount += 1;
        if (pdfCount > INVOICE_OCR_LIMITS.maxPdfFiles) {
          res.status(400).json({
            error: `За одну отправку можно загрузить не более ${INVOICE_OCR_LIMITS.maxPdfFiles} PDF-файлов.`,
            code: 'TOO_MANY_FILES',
          });
          return;
        }
        if (buf.length > INVOICE_OCR_LIMITS.maxPdfBytes) {
          res.status(413).json({
            error: `PDF-файл "${file.fileName}" превышает лимит 12 МБ.`,
            code: 'PDF_TOO_LARGE',
          });
          return;
        }
        const pages = countPdfPagesFromBuffer(buf);
        totalPdfPages += pages;
        if (totalPdfPages > INVOICE_OCR_LIMITS.maxPdfPages) {
          res.status(400).json({
            error: `Превышен лимит страниц PDF: обнаружено ${totalPdfPages} стр. (максимум ${INVOICE_OCR_LIMITS.maxPdfPages} стр. за одну отправку).`,
            code: 'PDF_TOO_MANY_PAGES',
          });
          return;
        }
        decodedFiles.push({
          fileName: file.fileName,
          mimeType: file.mimeType,
          base64Clean,
          byteLength: buf.length,
          pageCount: pages,
          pageOrder: file.pageOrder ?? idx + 1,
        });
      } else {
        photosCount += 1;
        if (photosCount > INVOICE_OCR_LIMITS.maxPhotos) {
          res.status(400).json({
            error: `За одну отправку можно загрузить не более ${INVOICE_OCR_LIMITS.maxPhotos} фотографий.`,
            code: 'TOO_MANY_FILES',
          });
          return;
        }
        if (buf.length > INVOICE_OCR_LIMITS.maxSingleImageBytes) {
          res.status(413).json({
            error: `Изображение "${file.fileName}" слишком большое (макс. 8 МБ после сжатия).`,
            code: 'IMAGE_TOO_LARGE',
          });
          return;
        }
        decodedFiles.push({
          fileName: file.fileName,
          mimeType: file.mimeType,
          base64Clean,
          byteLength: buf.length,
          pageCount: 1,
          pageOrder: file.pageOrder ?? idx + 1,
        });
      }
    }

    // Фиксируем timestamp в окне rate-limiter и блокируем requestId
    ipWindow.push(startedAt);
    requestTimestampsByIp.set(clientIp, ipWindow);
    inFlightRequests.add(requestId);

    const hasPdf = pdfCount > 0;
    const timeoutMs = hasPdf ? pdfTimeoutMs : imageTimeoutMs;
    const abortController = new AbortController();
    const timeoutTimer = setTimeout(() => abortController.abort(), timeoutMs);

    const handleClientClose = () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    };
    res.on('close', handleClientClose);

    try {
      const executor =
        options.executor ?? createDefaultGeminiExecutor((resolvedKey ?? '').trim());

      const sortedFiles = [...decodedFiles].sort((a, b) => a.pageOrder - b.pageOrder);
      const fileSummaryPrompt = sortedFiles
        .map(
          (f, i) =>
            `Attachment ${i + 1}: "${f.fileName}" (${f.mimeType === 'application/pdf' ? `PDF, ~${f.pageCount} pages` : `Photo page ${i + 1}`})`
        )
        .join('\n');

      const hintLine =
        documentHint === 'auto'
          ? 'Determine automatically whether this is a supplier_invoice, cargo_invoice, or mixed document.'
          : `User hint: document is expected to be "${documentHint}", verify against actual content.`;

      const inputBlocks: InvoiceInteractionCallParams['input'] = [
        ...sortedFiles.map((f) =>
          f.mimeType === 'application/pdf'
            ? ({
                type: 'document',
                mime_type: 'application/pdf',
                data: f.base64Clean,
              } as const)
            : ({
                type: 'image',
                mime_type: f.mimeType,
                data: f.base64Clean,
              } as const)
        ),
        {
          type: 'text',
          text: `${hintLine}\nFiles in page order:\n${fileSummaryPrompt}\nExtract all invoice data into the JSON schema.`,
        },
      ];

      const callParams: InvoiceInteractionCallParams = {
        model: selectedModel,
        input: inputBlocks,
        system_instruction: INVOICE_OCR_SYSTEM_INSTRUCTION,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: INVOICE_EXTRACTION_JSON_SCHEMA,
        },
        generation_config:
          selectedModel === 'gemini-4-hydrogen' ? { thinking_level: 'low' } : undefined,
        store: false,
      };

      let parsedModelOutput: z.infer<typeof geminiOutputServerSchema> | null = null;
      let lastError: unknown = null;
      let jsonRetryCount = 0;

      const maxAttempts = retryDelaysMs.length + 1;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        try {
          const interaction = await executor(callParams, abortController.signal);
          const rawJson = parseJsonFromModelText(interaction.output_text ?? '');
          const validated = geminiOutputServerSchema.safeParse(rawJson);
          if (!validated.success) {
            if (jsonRetryCount < 1) {
              jsonRetryCount += 1;
              continue;
            }
            throw new Error('Модель вернула неполную структуру JSON, не прошедшую проверку схемы.');
          }
          parsedModelOutput = validated.data;
          break;
        } catch (err) {
          lastError = err;
          const mapped = extractUpstreamErrorStatus(err);
          // 1 повтор при ошибке парсинга JSON
          if (
            err instanceof Error &&
            /JSON|схемы/i.test(err.message) &&
            jsonRetryCount < 1 &&
            !abortController.signal.aborted
          ) {
            jsonRetryCount += 1;
            continue;
          }
          if (isRetryableStatus(mapped.status) && attempt < retryDelaysMs.length) {
            try {
              await sleepWithAbort(retryDelaysMs[attempt], abortController.signal);
              continue;
            } catch (sleepErr) {
              lastError = sleepErr;
              break;
            }
          }
          break;
        }
      }

      if (!parsedModelOutput) {
        const mapped = extractUpstreamErrorStatus(lastError);
        const durationMs = nowMs() - startedAt;

        logMeta({
          event: 'parse_error',
          requestId,
          model: selectedModel,
          fileCount: sortedFiles.length,
          totalBytes: totalDecodedBytes,
          durationMs,
          status: mapped.status,
          code: mapped.rawCode ?? 'PARSE_FAILED',
        });

        if (mapped.status === 429) {
          const retryAfter = mapped.retryAfterSec ?? 45;
          res.setHeader('Retry-After', String(retryAfter));
          res.status(429).json({
            error:
              billingTier === 'free'
                ? 'Превышен лимит запросов (RPM/RPD) бесплатного тарифа Gemini API. Подождите немного и повторите попытку.'
                : 'Превышен лимит запросов Gemini API. Повторите попытку через несколько секунд.',
            code: 'RESOURCE_EXHAUSTED',
            retryAfterSec: retryAfter,
          });
          return;
        }
        if (mapped.status === 403) {
          res.status(403).json({
            error:
              'Доступ к Gemini API отклонён (проверьте API-ключ и права доступа на сервере).',
            code: 'API_KEY_ERROR',
          });
          return;
        }
        if (mapped.status === 504) {
          res.status(504).json({
            error:
              'Превышено время ожидания распознавания документа. Попробуйте отправить меньше страниц за один раз.',
            code: 'TIMEOUT',
          });
          return;
        }
        if (mapped.status === 413) {
          res.status(413).json({
            error: 'Документ слишком велик для прямой обработки. Разбейте его на меньшие части.',
            code: 'PAYLOAD_TOO_LARGE',
          });
          return;
        }

        res.status(mapped.status >= 400 && mapped.status < 600 ? mapped.status : 502).json({
          error:
            lastError instanceof Error && /JSON|схемы/i.test(lastError.message)
              ? 'Не удалось получить корректную структуру данных от модели. Повторите попытку или проверьте чёткость фото.'
              : 'Временная ошибка при обращении к сервису распознавания. Повторите попытку позже.',
          code: mapped.rawCode ?? 'UPSTREAM_ERROR',
        });
        return;
      }

      const sourceFormat: 'pdf' | 'image' = hasPdf ? 'pdf' : 'image';
      const extractionId = crypto.randomUUID();
      const nowIso = new Date().toISOString();

      const extraction = {
        id: extractionId,
        sourceFormat,
        sourceFiles: sortedFiles.map((f, index) => ({
          pageNumber: index + 1,
          fileName: f.fileName,
          sheetName: null,
          format: f.mimeType === 'application/pdf' ? ('pdf' as const) : ('image' as const),
        })),
        detectedLanguage: parsedModelOutput.detectedLanguage,
        documentType: parsedModelOutput.documentType,
        documentNumber: parsedModelOutput.documentNumber ?? null,
        documentDate: parsedModelOutput.documentDate ?? null,
        supplierName: parsedModelOutput.supplierName ?? null,
        supplierContact: parsedModelOutput.supplierContact ?? null,
        defaultCurrency: parsedModelOutput.defaultCurrency ?? null,
        rawDefaultCurrencyText: parsedModelOutput.rawDefaultCurrencyText ?? null,
        declaredSubtotal: parsedModelOutput.declaredSubtotal ?? null,
        declaredGrandTotal: parsedModelOutput.declaredGrandTotal ?? null,
        declaredTotalBoxes:
          parsedModelOutput.declaredTotalBoxes ?? parsedModelOutput.cargo?.totalBoxes ?? null,
        declaredTotalCbm:
          parsedModelOutput.declaredTotalCbm ?? parsedModelOutput.cargo?.totalCbm ?? null,
        declaredTotalWeightKg:
          parsedModelOutput.declaredTotalWeightKg ??
          parsedModelOutput.cargo?.totalWeightKg ??
          null,
        cargo: parsedModelOutput.cargo ?? null,
        items: parsedModelOutput.items.map((item) => ({
          ...item,
          id: item.id && item.id.trim() ? item.id.trim() : crypto.randomUUID(),
        })),
        expenses: parsedModelOutput.expenses.map((exp) => ({
          ...exp,
          id: exp.id && exp.id.trim() ? exp.id.trim() : crypto.randomUUID(),
        })),
        parserWarnings: parsedModelOutput.parserWarnings ?? [],
        extractedAt: nowIso,
      };

      const durationMs = nowMs() - startedAt;
      const responsePayload = {
        extraction,
        meta: {
          model: selectedModel,
          billingTier,
          durationMs,
          filesCount: sortedFiles.length,
          totalPages: hasPdf ? totalPdfPages : sortedFiles.length,
          usesFilesApi: false,
          storeEnabled: false,
        },
      };

      recentResponses.set(requestId, {
        expiresAt: nowMs() + INVOICE_OCR_LIMITS.dedupCacheTtlMs,
        payload: responsePayload,
      });

      // Строго без содержимого документа и без секретов в логах
      logMeta({
        event: 'parse_success',
        requestId,
        model: selectedModel,
        billingTier,
        fileCount: sortedFiles.length,
        totalPages: hasPdf ? totalPdfPages : sortedFiles.length,
        totalBytes: totalDecodedBytes,
        itemsCount: extraction.items.length,
        expensesCount: extraction.expenses.length,
        durationMs,
        status: 200,
      });

      res.json(responsePayload);
    } finally {
      clearTimeout(timeoutTimer);
      res.off('close', handleClientClose);
      inFlightRequests.delete(requestId);
    }
  });

  return router;
}
