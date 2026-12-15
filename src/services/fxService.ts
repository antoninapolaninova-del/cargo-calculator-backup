import { cargoDb, type CargoDatabase, type DbFxCache, type FxSourceKey } from '../db/cargoDb';

export type FxRemoteSource = FxSourceKey;

export interface FxRateResponse {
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

export interface FxCacheEntry {
  source: FxRemoteSource;
  indicative: boolean;
  rate: number;
  sourceDate: string;
  fetchedAt: string;
  stale: boolean;
  disclaimer?: string;
  warning?: string;
}

export type FxClientCache = Record<FxRemoteSource, FxCacheEntry | null>;

export type FxFetchResult =
  | {
      ok: true;
      data: FxRateResponse;
      fromClientCache: boolean;
    }
  | {
      ok: false;
      source: FxRemoteSource;
      error: string;
    };

const DEFAULT_CLIENT_TIMEOUT_MS = 8000;

export const MARKET_INDICATIVE_DISCLAIMER =
  'Индикативный рыночный курс (open.er-api.com). Является ориентировочным и может отличаться от фактического курса банка или обменного пункта.';

function dbRowToFxCacheEntry(row: DbFxCache | undefined): FxCacheEntry | null {
  if (!row || !Number.isFinite(row.rate) || row.rate <= 0) {
    return null;
  }
  return {
    source: row.source,
    indicative: row.indicative,
    rate: row.rate,
    sourceDate: row.source_date,
    fetchedAt: row.fetched_at,
    stale: row.stale,
    disclaimer: row.disclaimer,
    warning: row.warning,
  };
}

export async function loadClientFxCache(db: CargoDatabase = cargoDb): Promise<FxClientCache> {
  try {
    const [cbuRow, marketRow] = await Promise.all([
      db.fx_cache.get('cbu'),
      db.fx_cache.get('market'),
    ]);

    return {
      cbu: dbRowToFxCacheEntry(cbuRow),
      market: dbRowToFxCacheEntry(marketRow),
    };
  } catch {
    return { cbu: null, market: null };
  }
}

export async function saveClientFxCacheEntry(
  entry: FxCacheEntry,
  db: CargoDatabase = cargoDb
): Promise<void> {
  const row: DbFxCache = {
    source: entry.source,
    indicative: entry.source === 'market',
    pair: 'USD/UZS',
    rate: entry.rate,
    source_date: entry.sourceDate,
    fetched_at: entry.fetchedAt,
    stale: entry.stale,
    disclaimer: entry.disclaimer,
    warning: entry.warning,
  };
  await db.fx_cache.put(row);
}

export async function fetchUsdUzsFromProxy(
  source: FxRemoteSource,
  options: {
    forceRefresh?: boolean;
    fetchImpl?: typeof fetch;
    timeoutMs?: number;
    db?: CargoDatabase;
  } = {}
): Promise<FxFetchResult> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_CLIENT_TIMEOUT_MS;
  const db = options.db ?? cargoDb;

  const endpoint = `/api/fx/${source}${options.forceRefresh ? '?refresh=1' : ''}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(endpoint, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });

    const json = (await response.json().catch(() => null)) as
      | Partial<FxRateResponse>
      | { error?: string }
      | null;

    if (!response.ok || !json || !('rate' in json) || typeof json.rate !== 'number' || json.rate <= 0) {
      const serverMessage =
        json && 'error' in json && typeof json.error === 'string'
          ? json.error
          : `Сервер курсов вернул ошибку (${response.status})`;
      throw new Error(serverMessage);
    }

    const normalized: FxRateResponse = {
      source,
      indicative: source === 'market',
      pair: 'USD/UZS',
      rate: json.rate,
      sourceDate: typeof json.sourceDate === 'string' ? json.sourceDate : new Date().toISOString(),
      fetchedAt: typeof json.fetchedAt === 'string' ? json.fetchedAt : new Date().toISOString(),
      cached: Boolean(json.cached),
      stale: Boolean(json.stale),
      disclaimer:
        source === 'market'
          ? typeof json.disclaimer === 'string'
            ? json.disclaimer
            : MARKET_INDICATIVE_DISCLAIMER
          : undefined,
      warning: typeof json.warning === 'string' ? json.warning : undefined,
    };

    await saveClientFxCacheEntry(
      {
        source,
        indicative: normalized.indicative,
        rate: normalized.rate,
        sourceDate: normalized.sourceDate,
        fetchedAt: normalized.fetchedAt,
        stale: normalized.stale,
        disclaimer: normalized.disclaimer,
        warning: normalized.warning,
      },
      db
    );

    return {
      ok: true,
      data: normalized,
      fromClientCache: false,
    };
  } catch (err) {
    const cachedRow = await db.fx_cache.get(source).catch(() => undefined);
    const cachedEntry = dbRowToFxCacheEntry(cachedRow);

    if (cachedEntry) {
      const warning = `Нет связи с источником (${err instanceof Error ? err.message : 'офлайн'}). Используется сохранённый кэш IndexedDB.`;
      await saveClientFxCacheEntry(
        {
          ...cachedEntry,
          stale: true,
          warning,
        },
        db
      ).catch(() => undefined);

      return {
        ok: true,
        fromClientCache: true,
        data: {
          source,
          indicative: source === 'market',
          pair: 'USD/UZS',
          rate: cachedEntry.rate,
          sourceDate: cachedEntry.sourceDate,
          fetchedAt: cachedEntry.fetchedAt,
          cached: true,
          stale: true,
          disclaimer:
            source === 'market'
              ? cachedEntry.disclaimer ?? MARKET_INDICATIVE_DISCLAIMER
              : undefined,
          warning,
        },
      };
    }

    return {
      ok: false,
      source,
      error:
        err instanceof Error
          ? err.message
          : 'Не удалось загрузить курс валюты, а локальный кэш отсутствует.',
    };
  } finally {
    clearTimeout(timer);
  }
}
