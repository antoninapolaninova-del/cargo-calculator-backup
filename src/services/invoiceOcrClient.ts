import { parseRawInvoiceExtraction } from '../core/invoiceImportSchema';
import type { RawInvoiceExtraction } from '../types/invoiceImport';
import {
  prepareStagedFilesSequentially,
  type StagedMediaItem,
} from './invoiceMediaPreprocessor';

export type GeminiInvoiceModelId = 'gemini-4-hydrogen' | 'gemini-3.5-flash-lite';
export type GeminiBillingTier = 'free' | 'paid';

export const INVOICE_OCR_CONSENT_VERSION = '2026-12-v1';

export interface InvoiceOcrStatus {
  configured: boolean;
  billingTier: GeminiBillingTier;
  defaultModel: GeminiInvoiceModelId;
  availableModels: GeminiInvoiceModelId[];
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

export interface InvoiceOcrMeta {
  model: GeminiInvoiceModelId;
  billingTier: GeminiBillingTier;
  durationMs: number;
  filesCount: number;
  totalPages: number;
  usesFilesApi: false;
  storeEnabled: false;
}

export type InvoiceOcrStage = 'compressing' | 'uploading' | 'recognizing' | 'validating';

export interface InvoiceOcrProgressEvent {
  stage: InvoiceOcrStage;
  currentFile?: number;
  totalFiles?: number;
}

export class InvoiceOcrClientError extends Error {
  status: number;
  code: string;
  retryAfterSec?: number;

  constructor(message: string, status: number, code: string, retryAfterSec?: number) {
    super(message);
    this.name = 'InvoiceOcrClientError';
    this.status = status;
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}

export const INVOICE_MODEL_LABELS: Record<
  GeminiInvoiceModelId,
  { name: string; caption: string }
> = {
  'gemini-4-hydrogen': {
    name: 'gemini-4-hydrogen (основная)',
    caption: 'Высокая точность таблиц, китайского/английского OCR и многостраничных PDF',
  },
  'gemini-3.5-flash-lite': {
    name: 'gemini-3.5-flash-lite (альтернатива)',
    caption: 'Быстрая облегчённая модель для сравнения точности распознавания',
  },
};

function createRequestId(): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 12);
  return `inv_${Date.now().toString(36)}_${randomPart}`;
}

/**
 * Запрашивает безопасные метаданные конфигурации серверного OCR-прокси.
 */
export async function fetchInvoiceOcrStatus(signal?: AbortSignal): Promise<InvoiceOcrStatus> {
  const response = await fetch('/api/invoices/status', {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal,
  });

  if (!response.ok) {
    throw new InvoiceOcrClientError(
      'Не удалось получить статус сервиса распознавания инвойсов.',
      response.status,
      'STATUS_ERROR'
    );
  }

  return (await response.json()) as InvoiceOcrStatus;
}

export interface ParseMediaInvoiceParams {
  items: StagedMediaItem[];
  model: GeminiInvoiceModelId;
  consentAccepted: boolean;
  consentVersion?: string;
  documentHint?: 'auto' | 'supplier_invoice' | 'cargo_invoice' | 'mixed';
  signal?: AbortSignal;
  onProgress?: (event: InvoiceOcrProgressEvent) => void;
}

/**
 * Подготавливает фото/PDF последовательно в RAM, отправляет на серверный /api/invoices/parse
 * и обязательно валидирует результат через общую Zod-схему Подэтапа 8.1 (parseRawInvoiceExtraction).
 */
export async function parseMediaInvoiceViaProxy(
  params: ParseMediaInvoiceParams
): Promise<{ extraction: RawInvoiceExtraction; meta: InvoiceOcrMeta }> {
  const {
    items,
    model,
    consentAccepted,
    consentVersion = INVOICE_OCR_CONSENT_VERSION,
    documentHint = 'auto',
    signal,
    onProgress,
  } = params;

  if (!consentAccepted) {
    throw new InvoiceOcrClientError(
      'Перед отправкой документов необходимо подтвердить согласие на обработку в Gemini API.',
      400,
      'CONSENT_REQUIRED'
    );
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new InvoiceOcrClientError(
      'Нет подключения к интернету. Распознавание фото и PDF работает только онлайн. Локальный импорт таблиц Excel (.xlsx) и CSV (.csv) доступен офлайн.',
      0,
      'OFFLINE'
    );
  }

  onProgress?.({ stage: 'compressing', currentFile: 1, totalFiles: items.length });

  const prepared = await prepareStagedFilesSequentially(
    items,
    (current, total) => {
      onProgress?.({ stage: 'compressing', currentFile: current, totalFiles: total });
    },
    signal
  );

  const hasPdf = prepared.files.some((f) => f.mimeType === 'application/pdf');
  const clientTimeoutMs = hasPdf ? 100_000 : 70_000;

  const combinedController = new AbortController();
  const timeoutId = window.setTimeout(() => combinedController.abort(), clientTimeoutMs);

  const handleExternalAbort = () => combinedController.abort();
  if (signal) {
    if (signal.aborted) {
      window.clearTimeout(timeoutId);
      throw new InvoiceOcrClientError('Распознавание отменено пользователем.', 0, 'ABORTED');
    }
    signal.addEventListener('abort', handleExternalAbort, { once: true });
  }

  try {
    onProgress?.({ stage: 'uploading', currentFile: prepared.files.length, totalFiles: prepared.files.length });

    const requestBody = {
      requestId: createRequestId(),
      consentAccepted: true,
      consentVersion,
      model,
      documentHint,
      files: prepared.files.map((f) => ({
        fileName: f.fileName,
        mimeType: f.mimeType,
        dataBase64: f.dataBase64,
        pageOrder: f.pageOrder,
      })),
    };

    onProgress?.({ stage: 'recognizing' });

    const response = await fetch('/api/invoices/parse', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(requestBody),
      signal: combinedController.signal,
    });

    const json = (await response.json().catch(() => null)) as
      | {
          extraction?: unknown;
          meta?: InvoiceOcrMeta;
          error?: string;
          code?: string;
          retryAfterSec?: number;
        }
      | null;

    if (!response.ok) {
      const retryHeader = Number(response.headers.get('Retry-After'));
      const retryAfterSec =
        typeof json?.retryAfterSec === 'number'
          ? json.retryAfterSec
          : Number.isFinite(retryHeader) && retryHeader > 0
            ? retryHeader
            : undefined;

      throw new InvoiceOcrClientError(
        json?.error || `Ошибка сервиса распознавания (HTTP ${response.status}).`,
        response.status,
        json?.code || 'HTTP_ERROR',
        retryAfterSec
      );
    }

    if (!json?.extraction || !json?.meta) {
      throw new InvoiceOcrClientError(
        'Сервер вернул неполный ответ распознавания. Повторите попытку.',
        502,
        'INCOMPLETE_RESPONSE'
      );
    }

    onProgress?.({ stage: 'validating' });

    // Строго прогоняем ответ через каноническую Zod-схему Подэтапа 8.1
    const validatedExtraction = parseRawInvoiceExtraction(json.extraction);

    return {
      extraction: validatedExtraction,
      meta: json.meta,
    };
  } catch (err) {
    if (err instanceof InvoiceOcrClientError) {
      throw err;
    }
    if (err instanceof Error && err.name === 'AbortError') {
      if (signal?.aborted) {
        throw new InvoiceOcrClientError('Распознавание отменено пользователем.', 0, 'ABORTED');
      }
      throw new InvoiceOcrClientError(
        'Превышено время ожидания ответа от сервиса распознавания. Попробуйте отправить меньше страниц за один раз.',
        504,
        'CLIENT_TIMEOUT'
      );
    }
    throw new InvoiceOcrClientError(
      err instanceof Error
        ? err.message
        : 'Сетевая ошибка при отправке файлов на распознавание.',
      0,
      'NETWORK_ERROR'
    );
  } finally {
    window.clearTimeout(timeoutId);
    if (signal) {
      signal.removeEventListener('abort', handleExternalAbort);
    }
  }
}
