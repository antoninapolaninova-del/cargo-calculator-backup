import { indexedDB, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CargoDatabase } from '../../db/cargoDb';
import { fetchUsdUzsFromProxy, loadClientFxCache } from '../fxService';

let testDb: CargoDatabase;
let testCounter = 0;

beforeEach(() => {
  testCounter += 1;
  testDb = new CargoDatabase(`fx_service_test_${Date.now()}_${testCounter}`, {
    indexedDB,
    IDBKeyRange,
  });
});

afterEach(async () => {
  await testDb.delete();
});

describe('Client fxService (Dexie fx_cache)', () => {
  it('сохраняет успешный ответ в таблицу fx_cache Dexie раздельно по источникам', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/api/fx/cbu')) {
        return new Response(
          JSON.stringify({
            source: 'cbu',
            indicative: false,
            pair: 'USD/UZS',
            rate: 12850,
            sourceDate: '15.12.2026',
            fetchedAt: '2026-12-15T10:00:00.000Z',
            cached: false,
            stale: false,
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          source: 'market',
          indicative: true,
          pair: 'USD/UZS',
          rate: 12920,
          sourceDate: 'Tue, 15 Dec 2026 00:00:01 +0000',
          fetchedAt: '2026-12-15T10:05:00.000Z',
          cached: false,
          stale: false,
          disclaimer: 'Индикативный рыночный курс',
        }),
        { status: 200 }
      );
    });

    const cbu = await fetchUsdUzsFromProxy('cbu', {
      fetchImpl: fetchMock as unknown as typeof fetch,
      db: testDb,
    });
    expect(cbu.ok).toBe(true);
    if (cbu.ok) {
      expect(cbu.data.rate).toBe(12850);
      expect(cbu.data.indicative).toBe(false);
      expect(cbu.fromClientCache).toBe(false);
    }

    const market = await fetchUsdUzsFromProxy('market', {
      fetchImpl: fetchMock as unknown as typeof fetch,
      db: testDb,
    });
    expect(market.ok).toBe(true);
    if (market.ok) {
      expect(market.data.rate).toBe(12920);
      expect(market.data.indicative).toBe(true);
    }

    const cache = await loadClientFxCache(testDb);
    expect(cache.cbu?.rate).toBe(12850);
    expect(cache.cbu?.indicative).toBe(false);
    expect(cache.market?.rate).toBe(12920);
    expect(cache.market?.indicative).toBe(true);

    const rawCbu = await testDb.fx_cache.get('cbu');
    const rawMarket = await testDb.fx_cache.get('market');
    expect(rawCbu?.pair).toBe('USD/UZS');
    expect(rawMarket?.pair).toBe('USD/UZS');
  });

  it('при офлайне или ошибке 503 возвращает кэш IndexedDB с флагом stale: true', async () => {
    const okFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          source: 'cbu',
          indicative: false,
          pair: 'USD/UZS',
          rate: 12840,
          sourceDate: '15.12.2026',
          fetchedAt: '2026-12-15T09:00:00.000Z',
          cached: false,
          stale: false,
        }),
        { status: 200 }
      )
    );

    await fetchUsdUzsFromProxy('cbu', {
      fetchImpl: okFetch as unknown as typeof fetch,
      db: testDb,
    });

    const offlineFetch = vi.fn(async () => {
      throw new Error('Failed to fetch');
    });

    const fallback = await fetchUsdUzsFromProxy('cbu', {
      fetchImpl: offlineFetch as unknown as typeof fetch,
      db: testDb,
    });

    expect(fallback.ok).toBe(true);
    if (fallback.ok) {
      expect(fallback.fromClientCache).toBe(true);
      expect(fallback.data.stale).toBe(true);
      expect(fallback.data.rate).toBe(12840);
      expect(fallback.data.warning).toBeTruthy();
    }

    const updatedCache = await loadClientFxCache(testDb);
    expect(updatedCache.cbu?.stale).toBe(true);

    // Запрос к market при отсутствии кэша market должен вернуть ошибку, а не курс CBU
    const missingMarket = await fetchUsdUzsFromProxy('market', {
      fetchImpl: offlineFetch as unknown as typeof fetch,
      db: testDb,
    });
    expect(missingMarket.ok).toBe(false);
  });

  it('при ошибке сервера и пустом кэше возвращает понятную ошибку без выдумывания курса', async () => {
    const errorFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            error: 'Не удалось получить официальный курс ЦБ РУз (cbu.uz)',
            stale: false,
          }),
          { status: 503 }
        )
    );

    const res = await fetchUsdUzsFromProxy('cbu', {
      fetchImpl: errorFetch as unknown as typeof fetch,
      db: testDb,
    });

    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error).toContain('cbu.uz');
    }
  });
});
