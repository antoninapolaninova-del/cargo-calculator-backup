import { Router, type Request, type Response } from 'express';

export type FxRemoteSource = 'cbu' | 'market';

export interface FxRatePayload {
  source: FxRemoteSource;
  indicative: boolean;
  pair: 'USD/UZS';
  rate: number;
  sourceDate: string;
  fetchedAt: string;
  cached: boolean;
  stale: boolean;
  disclaimer?: string;
  warning?: string;
}

export interface FxCacheRecord {
  rate: number;
  sourceDate: string;
  fetchedAt: string;
  cachedAtMs: number;
}

export type FxCacheStore = Record<FxRemoteSource, FxCacheRecord | null>;

export interface FxProxyOptions {
  cache?: FxCacheStore;
  ttlMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  nowMs?: () => number;
}

const CBU_URL = 'https://cbu.uz/ru/arkhiv-kursov-valyut/json/';
const MARKET_URL = 'https://open.er-api.com/v6/latest/USD';
const MARKET_DISCLAIMER =
  'Индикативный рыночный курс (open.er-api.com). Является ориентировочным и может отличаться от фактического курса банка или обменного пункта.';

const DEFAULT_TTL_MS = 15 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 6000;

export function createFxCache(): FxCacheStore {
  return {
    cbu: null,
    market: null,
  };
}

export class FxSourceUnavailableError extends Error {
  readonly statusCode: number;
  readonly source: FxRemoteSource;

  constructor(source: FxRemoteSource, message: string, statusCode = 503) {
    super(message);
    this.name = 'FxSourceUnavailableError';
    this.source = source;
    this.statusCode = statusCode;
  }
}

async function fetchJsonWithTimeout(
  url: string,
  timeoutMs: number,
  fetchImpl: typeof fetch
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}

function parseCbuUsdPayload(data: unknown): { rate: number; sourceDate: string } {
  if (!Array.isArray(data)) {
    throw new Error('Некорректный формат ответа ЦБ РУз');
  }

  const usdEntry = data.find(
    (entry): entry is Record<string, unknown> =>
      typeof entry === 'object' && entry !== null && (entry as Record<string, unknown>).Ccy === 'USD'
  );

  if (!usdEntry) {
    throw new Error('В ответе ЦБ РУз не найдена валюта USD');
  }

  const rawRate = typeof usdEntry.Rate === 'string' || typeof usdEntry.Rate === 'number'
    ? Number(String(usdEntry.Rate).replace(',', '.').trim())
    : NaN;

  if (!Number.isFinite(rawRate) || rawRate <= 0) {
    throw new Error('Некорректное значение курса USD в ответе ЦБ РУз');
  }

  const sourceDate = typeof usdEntry.Date === 'string' && usdEntry.Date.trim()
    ? usdEntry.Date.trim()
    : new Date().toISOString();

  return { rate: rawRate, sourceDate };
}

function parseMarketUsdPayload(data: unknown): { rate: number; sourceDate: string } {
  if (typeof data !== 'object' || data === null) {
    throw new Error('Некорректный формат ответа рыночного API');
  }

  const record = data as Record<string, unknown>;
  const rates = record.rates;
  if (typeof rates !== 'object' || rates === null) {
    throw new Error('В ответе рыночного API отсутствует объект rates');
  }

  const uzsRaw = (rates as Record<string, unknown>).UZS;
  const rate = typeof uzsRaw === 'number' || typeof uzsRaw === 'string' ? Number(uzsRaw) : NaN;

  if (!Number.isFinite(rate) || rate <= 0) {
    throw new Error('Некорректное значение курса UZS в ответе рыночного API');
  }

  const sourceDate =
    typeof record.time_last_update_utc === 'string' && record.time_last_update_utc.trim()
      ? record.time_last_update_utc.trim()
      : new Date().toISOString();

  return { rate, sourceDate };
}

export async function getCbuRate(
  options: FxProxyOptions & { forceRefresh?: boolean } = {}
): Promise<FxRatePayload> {
  const cache = options.cache ?? sharedFxCache;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = (options.nowMs ?? Date.now)();

  const existing = cache.cbu;
  if (!options.forceRefresh && existing && now - existing.cachedAtMs < ttlMs) {
    return {
      source: 'cbu',
      indicative: false,
      pair: 'USD/UZS',
      rate: existing.rate,
      sourceDate: existing.sourceDate,
      fetchedAt: existing.fetchedAt,
      cached: true,
      stale: false,
    };
  }

  try {
    const raw = await fetchJsonWithTimeout(CBU_URL, timeoutMs, fetchImpl);
    const parsed = parseCbuUsdPayload(raw);
    const fetchedAt = new Date(now).toISOString();

    cache.cbu = {
      rate: parsed.rate,
      sourceDate: parsed.sourceDate,
      fetchedAt,
      cachedAtMs: now,
    };

    return {
      source: 'cbu',
      indicative: false,
      pair: 'USD/UZS',
      rate: parsed.rate,
      sourceDate: parsed.sourceDate,
      fetchedAt,
      cached: false,
      stale: false,
    };
  } catch (err) {
    if (existing) {
      return {
        source: 'cbu',
        indicative: false,
        pair: 'USD/UZS',
        rate: existing.rate,
        sourceDate: existing.sourceDate,
        fetchedAt: existing.fetchedAt,
        cached: true,
        stale: true,
        warning: `Источник ЦБ РУз временно недоступен (${err instanceof Error ? err.message : 'ошибка сети'}). Возвращён последний кэшированный курс.`,
      };
    }

    throw new FxSourceUnavailableError(
      'cbu',
      'Не удалось получить официальный курс ЦБ РУз (cbu.uz), и локальный серверный кэш отсутствует. Введите курс вручную или повторите попытку позже.'
    );
  }
}

export async function getMarketRate(
  options: FxProxyOptions & { forceRefresh?: boolean } = {}
): Promise<FxRatePayload> {
  const cache = options.cache ?? sharedFxCache;
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = (options.nowMs ?? Date.now)();

  const existing = cache.market;
  if (!options.forceRefresh && existing && now - existing.cachedAtMs < ttlMs) {
    return {
      source: 'market',
      indicative: true,
      pair: 'USD/UZS',
      rate: existing.rate,
      sourceDate: existing.sourceDate,
      fetchedAt: existing.fetchedAt,
      cached: true,
      stale: false,
      disclaimer: MARKET_DISCLAIMER,
    };
  }

  try {
    const raw = await fetchJsonWithTimeout(MARKET_URL, timeoutMs, fetchImpl);
    const parsed = parseMarketUsdPayload(raw);
    const fetchedAt = new Date(now).toISOString();

    cache.market = {
      rate: parsed.rate,
      sourceDate: parsed.sourceDate,
      fetchedAt,
      cachedAtMs: now,
    };

    return {
      source: 'market',
      indicative: true,
      pair: 'USD/UZS',
      rate: parsed.rate,
      sourceDate: parsed.sourceDate,
      fetchedAt,
      cached: false,
      stale: false,
      disclaimer: MARKET_DISCLAIMER,
    };
  } catch (err) {
    if (existing) {
      return {
        source: 'market',
        indicative: true,
        pair: 'USD/UZS',
        rate: existing.rate,
        sourceDate: existing.sourceDate,
        fetchedAt: existing.fetchedAt,
        cached: true,
        stale: true,
        disclaimer: MARKET_DISCLAIMER,
        warning: `Индикативный источник open.er-api.com временно недоступен (${err instanceof Error ? err.message : 'ошибка сети'}). Возвращён последний кэшированный курс.`,
      };
    }

    throw new FxSourceUnavailableError(
      'market',
      'Не удалось получить индикативный рыночный курс (open.er-api.com), и локальный серверный кэш отсутствует. Выберите другой источник или введите курс вручную.'
    );
  }
}

const sharedFxCache = createFxCache();

export function createFxRouter(options: FxProxyOptions = {}): Router {
  const router = Router();
  const cache = options.cache ?? createFxCache();

  router.get('/cbu', async (req: Request, res: Response) => {
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    try {
      const payload = await getCbuRate({ ...options, cache, forceRefresh });
      res.json(payload);
    } catch (error) {
      if (error instanceof FxSourceUnavailableError) {
        res.status(error.statusCode).json({
          error: error.message,
          source: error.source,
          stale: false,
        });
        return;
      }
      res.status(502).json({
        error: 'Ошибка при обращении к сервису ЦБ РУз',
        source: 'cbu',
        stale: false,
      });
    }
  });

  router.get('/market', async (req: Request, res: Response) => {
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    try {
      const payload = await getMarketRate({ ...options, cache, forceRefresh });
      res.json(payload);
    } catch (error) {
      if (error instanceof FxSourceUnavailableError) {
        res.status(error.statusCode).json({
          error: error.message,
          source: error.source,
          stale: false,
        });
        return;
      }
      res.status(502).json({
        error: 'Ошибка при обращении к индикативному рыночному API',
        source: 'market',
        stale: false,
      });
    }
  });

  return router;
}
