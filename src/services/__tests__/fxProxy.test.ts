import express from 'express';
import http from 'http';
import { describe, expect, it, vi } from 'vitest';
import {
  createFxCache,
  createFxRouter,
  FxSourceUnavailableError,
  getCbuRate,
  getMarketRate,
} from '../../../server/fxProxy';

function mockJsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('Express FX Proxy (/api/fx/cbu and /api/fx/market)', () => {
  it('успешно получает официальный курс USD/UZS с cbu.uz и помечает indicative: false', async () => {
    const cache = createFxCache();
    const fetchMock = vi.fn(async () =>
      mockJsonResponse([
        { Ccy: 'EUR', Rate: '13500.00', Date: '15.12.2026' },
        { Ccy: 'USD', Rate: '12845.50', Date: '15.12.2026' },
      ])
    );

    const first = await getCbuRate({
      cache,
      fetchImpl: fetchMock as unknown as typeof fetch,
      nowMs: () => Date.UTC(2026, 11, 15, 10, 0, 0),
    });

    expect(first.source).toBe('cbu');
    expect(first.indicative).toBe(false);
    expect(first.rate).toBe(12845.5);
    expect(first.sourceDate).toBe('15.12.2026');
    expect(first.cached).toBe(false);
    expect(first.stale).toBe(false);
    expect(first.disclaimer).toBeUndefined();

    // Повторный запрос в пределах TTL должен отдаваться из серверного кэша
    const second = await getCbuRate({
      cache,
      fetchImpl: fetchMock as unknown as typeof fetch,
      nowMs: () => Date.UTC(2026, 11, 15, 10, 5, 0),
    });

    expect(second.cached).toBe(true);
    expect(second.stale).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('успешно получает рыночный курс с open.er-api.com и обязательно помечает indicative: true + disclaimer', async () => {
    const cache = createFxCache();
    const fetchMock = vi.fn(async () =>
      mockJsonResponse({
        result: 'success',
        time_last_update_utc: 'Tue, 15 Dec 2026 00:00:01 +0000',
        rates: { UZS: 12910.25 },
      })
    );

    const result = await getMarketRate({
      cache,
      fetchImpl: fetchMock as unknown as typeof fetch,
      nowMs: () => Date.UTC(2026, 11, 15, 10, 0, 0),
    });

    expect(result.source).toBe('market');
    expect(result.indicative).toBe(true);
    expect(result.rate).toBe(12910.25);
    expect(result.sourceDate).toBe('Tue, 15 Dec 2026 00:00:01 +0000');
    expect(result.disclaimer).toContain('Индикативный');
    expect(result.stale).toBe(false);
  });

  it('возвращает последний кэш с stale: true при недоступности источника или тайм-ауте', async () => {
    const cache = createFxCache();
    let currentMs = Date.UTC(2026, 11, 15, 10, 0, 0);

    const okFetch = vi.fn(async () =>
      mockJsonResponse([{ Ccy: 'USD', Rate: '12800.00', Date: '15.12.2026' }])
    );

    await getCbuRate({
      cache,
      fetchImpl: okFetch as unknown as typeof fetch,
      nowMs: () => currentMs,
    });

    // Сдвигаем время за пределы TTL и имитируем сбой внешнего API
    currentMs += 60 * 60 * 1000;
    const failingFetch = vi.fn(async () => {
      throw new Error('connect ETIMEDOUT');
    });

    const staleResult = await getCbuRate({
      cache,
      fetchImpl: failingFetch as unknown as typeof fetch,
      nowMs: () => currentMs,
    });

    expect(staleResult.rate).toBe(12800);
    expect(staleResult.cached).toBe(true);
    expect(staleResult.stale).toBe(true);
    expect(staleResult.warning).toBeTruthy();

    // Изоляция кэшей: запрос market при наличии кэша только для cbu не должен подставлять курс cbu
    await expect(
      getMarketRate({
        cache,
        fetchImpl: failingFetch as unknown as typeof fetch,
        nowMs: () => currentMs,
      })
    ).rejects.toBeInstanceOf(FxSourceUnavailableError);
  });

  it('возвращает понятную ошибку 503 и не выдумывает курс при пустом кэше', async () => {
    const cache = createFxCache();
    const app = express();
    app.use(
      '/api/fx',
      createFxRouter({
        cache,
        fetchImpl: (async () => mockJsonResponse({ error: 'Upstream down' }, 502)) as unknown as typeof fetch,
      })
    );

    const server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;

    try {
      const cbuRes = await fetch(`http://127.0.0.1:${port}/api/fx/cbu`);
      expect(cbuRes.status).toBe(503);
      const cbuJson = (await cbuRes.json()) as { error: string; rate?: number };
      expect(cbuJson.error).toContain('cbu.uz');
      expect(cbuJson.rate).toBeUndefined();

      const marketRes = await fetch(`http://127.0.0.1:${port}/api/fx/market`);
      expect(marketRes.status).toBe(503);
      const marketJson = (await marketRes.json()) as { error: string; rate?: number };
      expect(marketJson.error).toContain('open.er-api.com');
      expect(marketJson.rate).toBeUndefined();
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve()))
      );
    }
  });

  it('обрабатывает тайм-аут запроса к внешнему API через AbortController', async () => {
    const cache = createFxCache();
    const hangingFetch = vi.fn((_url: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('The operation was aborted', 'AbortError'));
        });
      });
    });

    await expect(
      getCbuRate({
        cache,
        timeoutMs: 25,
        fetchImpl: hangingFetch as unknown as typeof fetch,
      })
    ).rejects.toBeInstanceOf(FxSourceUnavailableError);
  });
});
