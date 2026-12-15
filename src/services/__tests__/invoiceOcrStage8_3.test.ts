import http from 'http';
import express from 'express';
import { afterEach, describe, expect, it } from 'vitest';
import {
  countPdfPagesFromBuffer,
  createInvoiceOcrRouter,
  verifyFileSignature,
  type InvoiceInteractionCallParams,
  type InvoiceOcrProxyOptions,
} from '../../../server/invoiceOcrProxy';
import { parseRawInvoiceExtraction } from '../../core/invoiceImportSchema';
import { computeDraftCalculation } from '../../utils/shipmentHelpers';
import {
  countPdfPagesFromBytes,
  isPdfBytes,
  stageMediaFiles,
} from '../invoiceMediaPreprocessor';
import { buildShipmentDraftFromSupplierInvoice } from '../invoiceToDraftAdapter';
import { validateExtractedInvoice } from '../invoiceValidator';

// Минимальные валидные бинарные буферы (JPEG, PNG, WebP, многостраничный PDF)
const SAMPLE_JPEG_BUF = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);

const SAMPLE_PNG_BUF = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

const SAMPLE_WEBP_BUF = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x1a, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);

function createSyntheticPdfBuffer(pageCount: number, padBytes = 0): Buffer {
  const pageKids: string[] = [];
  const pageObjs: string[] = [];
  for (let i = 0; i < pageCount; i++) {
    const objId = 3 + i;
    pageKids.push(`${objId} 0 R`);
    pageObjs.push(
      `${objId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>\nendobj\n`
    );
  }
  const content = [
    '%PDF-1.4',
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj',
    `2 0 obj\n<< /Type /Pages /Kids [${pageKids.join(' ')}] /Count ${pageCount} >>\nendobj`,
    ...pageObjs,
    '%%EOF\n',
  ].join('\n');

  const base = Buffer.from(content, 'latin1');
  if (padBytes <= 0) {
    return base;
  }
  const pad = Buffer.alloc(padBytes, 0x20);
  return Buffer.concat([base, pad]);
}

const activeServers: http.Server[] = [];

async function startTestProxyServer(options: InvoiceOcrProxyOptions = {}) {
  const app = express();
  app.use('/api/invoices', createInvoiceOcrRouter(options));
  const server = http.createServer(app);
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve());
  });
  activeServers.push(server);
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral port');
  }
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    server,
  };
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) {
      srv.closeAllConnections?.();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  }
});

describe('Подэтап 8.3: валидация сигнатур, подсчёт страниц PDF и клиентская очередь', () => {
  it('корректно различает реальные magic bytes и подмену MIME-типа', () => {
    expect(verifyFileSignature(SAMPLE_JPEG_BUF, 'image/jpeg')).toBe(true);
    expect(verifyFileSignature(SAMPLE_PNG_BUF, 'image/png')).toBe(true);
    expect(verifyFileSignature(SAMPLE_WEBP_BUF, 'image/webp')).toBe(true);
    expect(verifyFileSignature(createSyntheticPdfBuffer(2), 'application/pdf')).toBe(true);

    const fakeText = Buffer.from('NOT_A_REAL_IMAGE_PAYLOAD_123456', 'utf8');
    expect(verifyFileSignature(fakeText, 'image/jpeg')).toBe(false);
    expect(verifyFileSignature(fakeText, 'image/png')).toBe(false);
    expect(verifyFileSignature(fakeText, 'image/webp')).toBe(false);
    expect(verifyFileSignature(fakeText, 'application/pdf')).toBe(false);
    expect(verifyFileSignature(SAMPLE_PNG_BUF, 'image/jpeg')).toBe(false);
  });

  it('корректно подсчитывает страницы одностраничного и многостраничного PDF (сервер и клиент)', () => {
    const pdf1 = createSyntheticPdfBuffer(1);
    const pdf3 = createSyntheticPdfBuffer(3);
    const pdf16 = createSyntheticPdfBuffer(16);

    expect(countPdfPagesFromBuffer(pdf1)).toBe(1);
    expect(countPdfPagesFromBuffer(pdf3)).toBe(3);
    expect(countPdfPagesFromBuffer(pdf16)).toBe(16);

    expect(isPdfBytes(new Uint8Array(pdf3))).toBe(true);
    expect(countPdfPagesFromBytes(new Uint8Array(pdf1))).toBe(1);
    expect(countPdfPagesFromBytes(new Uint8Array(pdf3))).toBe(3);
    expect(countPdfPagesFromBytes(new Uint8Array(pdf16))).toBe(16);
  });

  it('клиентская очередь отклоняет >10 фото, >15 страниц PDF и неподдерживаемые файлы', async () => {
    const photos = Array.from({ length: 11 }, (_, idx) => {
      return new File([new Uint8Array(SAMPLE_JPEG_BUF)], `page-${idx + 1}.jpg`, {
        type: 'image/jpeg',
      });
    });

    const stagedPhotos = await stageMediaFiles(photos, []);
    expect(stagedPhotos.added).toHaveLength(10);
    expect(stagedPhotos.errors).toHaveLength(1);
    expect(stagedPhotos.errors[0]).toContain('не более 10');

    const pdf16 = new File([new Uint8Array(createSyntheticPdfBuffer(16))], 'big-16-pages.pdf', {
      type: 'application/pdf',
    });
    const badExt = new File([new Uint8Array(Buffer.from('hello'))], 'malware.exe', {
      type: 'application/octet-stream',
    });

    const stagedMixed = await stageMediaFiles([pdf16, badExt], []);
    expect(stagedMixed.added).toHaveLength(0);
    expect(stagedMixed.errors).toHaveLength(2);
    expect(stagedMixed.errors[0]).toContain('16 стр.');
    expect(stagedMixed.errors[1]).toContain('не поддерживается');
  });
});

describe('Подэтап 8.3: серверный OCR-прокси /api/invoices (безопасность, лимиты, retry, полный конвейер)', () => {
  it('GET /api/invoices/status возвращает метаданные без секретов, store: false и без Files API', async () => {
    const { baseUrl } = await startTestProxyServer({
      apiKey: 'SUPER_SECRET_TEST_KEY_999',
      billingTier: 'free',
      defaultModel: 'gemini-4-hydrogen',
    });

    const resp = await fetch(`${baseUrl}/api/invoices/status`);
    expect(resp.status).toBe(200);
    const body = await resp.json();
    const raw = JSON.stringify(body);

    expect(raw).not.toContain('SUPER_SECRET_TEST_KEY_999');
    expect(body).toMatchObject({
      configured: true,
      billingTier: 'free',
      defaultModel: 'gemini-4-hydrogen',
      availableModels: ['gemini-4-hydrogen', 'gemini-3.5-flash-lite'],
      usesFilesApi: false,
      storeEnabled: false,
      limits: {
        maxPhotos: 10,
        maxPdfBytes: 12 * 1024 * 1024,
        maxPdfPages: 15,
        maxTotalDecodedBytes: 14 * 1024 * 1024,
      },
    });
  });

  it('отклоняет запросы без согласия, с запрещённой моделью, поддельным MIME, >10 фото и >15 стр. PDF', async () => {
    const { baseUrl } = await startTestProxyServer({
      executor: async () => ({ output_text: '{}' }),
      rateLimitMaxRequests: 50,
    });

    const jpegB64 = SAMPLE_JPEG_BUF.toString('base64');

    // 1. Нет согласия
    const noConsent = await fetch(`${baseUrl}/api/invoices/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestId: 'req_no_consent_1',
        consentAccepted: false,
        consentVersion: '2026-12-v1',
        files: [{ fileName: 'p1.jpg', mimeType: 'image/jpeg', dataBase64: jpegB64 }],
      }),
    });
    expect(noConsent.status).toBe(400);

    // 2. Запрещённая модель
    const badModel = await fetch(`${baseUrl}/api/invoices/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestId: 'req_bad_model_1',
        consentAccepted: true,
        consentVersion: '2026-12-v1',
        model: 'gemini-4-carbon',
        files: [{ fileName: 'p1.jpg', mimeType: 'image/jpeg', dataBase64: jpegB64 }],
      }),
    });
    expect(badModel.status).toBe(400);

    // 3. Подмена magic bytes (текст вместо JPEG)
    const spoofed = await fetch(`${baseUrl}/api/invoices/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestId: 'req_spoof_1',
        consentAccepted: true,
        consentVersion: '2026-12-v1',
        files: [
          {
            fileName: 'fake.jpg',
            mimeType: 'image/jpeg',
            dataBase64: Buffer.from('<html>not a jpeg</html>').toString('base64'),
          },
        ],
      }),
    });
    expect(spoofed.status).toBe(400);
    expect((await spoofed.json()).code).toBe('INVALID_FILE_SIGNATURE');

    // 4. Больше 10 фото
    const elevenPhotos = await fetch(`${baseUrl}/api/invoices/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestId: 'req_11_photos',
        consentAccepted: true,
        consentVersion: '2026-12-v1',
        files: Array.from({ length: 11 }, (_, i) => ({
          fileName: `p${i + 1}.jpg`,
          mimeType: 'image/jpeg',
          dataBase64: jpegB64,
        })),
      }),
    });
    expect(elevenPhotos.status).toBe(400);

    // 5. PDF > 15 страниц
    const pdf16 = createSyntheticPdfBuffer(16).toString('base64');
    const tooManyPages = await fetch(`${baseUrl}/api/invoices/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestId: 'req_16_pages',
        consentAccepted: true,
        consentVersion: '2026-12-v1',
        files: [{ fileName: 'big.pdf', mimeType: 'application/pdf', dataBase64: pdf16 }],
      }),
    });
    expect(tooManyPages.status).toBe(400);
    expect((await tooManyPages.json()).code).toBe('PDF_TOO_MANY_PAGES');

    // 6. PDF > 12 МБ
    const hugePdf = createSyntheticPdfBuffer(1, 12 * 1024 * 1024 + 256).toString('base64');
    const tooBigPdf = await fetch(`${baseUrl}/api/invoices/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestId: 'req_big_pdf',
        consentAccepted: true,
        consentVersion: '2026-12-v1',
        files: [{ fileName: 'huge.pdf', mimeType: 'application/pdf', dataBase64: hugePdf }],
      }),
    });
    expect(tooBigPdf.status).toBe(413);
    expect((await tooBigPdf.json()).code).toBe('PDF_TOO_LARGE');
  });

  it('применяет rate-limiting (429 + Retry-After), защиту от дубля requestId (409) и retry на 503', async () => {
    let attempts = 0;
    const { baseUrl } = await startTestProxyServer({
      rateLimitMaxRequests: 2,
      rateLimitWindowMs: 60_000,
      retryDelaysMs: [10],
      logger: () => {},
      executor: async () => {
        attempts += 1;
        if (attempts === 1) {
          // Имитируем временную 503 на первой попытке — прокси должен автоматически повторить
          throw Object.assign(new Error('Service Unavailable'), { status: 503 });
        }
        await new Promise((r) => setTimeout(r, 40));
        return {
          output_text: JSON.stringify({
            detectedLanguage: 'en',
            documentType: 'supplier_invoice',
            items: [
              {
                originalName: 'Synthetic Demo Cup',
                boxesCount: 2,
                unitsPerBox: 10,
                totalQty: 20,
                unitPrice: '5.50',
                currency: 'USD',
              },
            ],
            expenses: [],
            parserWarnings: [],
          }),
        };
      },
    });

    const payload1 = {
      requestId: 'req_retry_ok_1',
      consentAccepted: true,
      consentVersion: '2026-12-v1',
      files: [{ fileName: 'p1.jpg', mimeType: 'image/jpeg', dataBase64: SAMPLE_JPEG_BUF.toString('base64') }],
    };

    const firstResp = await fetch(`${baseUrl}/api/invoices/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload1),
    });
    expect(firstResp.status).toBe(200);
    expect(attempts).toBe(2);

    // Дубликат в полёте для нового requestId
    const payload2 = { ...payload1, requestId: 'req_dup_inflight_2' };
    const [inflightA, inflightB] = await Promise.all([
      fetch(`${baseUrl}/api/invoices/parse`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload2),
      }),
      new Promise<Response>((resolve) =>
        setTimeout(() => {
          void fetch(`${baseUrl}/api/invoices/parse`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload2),
          }).then(resolve);
        }, 10)
      ),
    ]);
    const statuses = [inflightA.status, inflightB.status].sort();
    expect(statuses).toEqual([200, 409]);

    // 3-й запрос в пределах окна (rateLimitMaxRequests: 2) -> 429 + Retry-After
    const rateLimited = await fetch(`${baseUrl}/api/invoices/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload1, requestId: 'req_rate_limited_3' }),
    });
    expect(rateLimited.status).toBe(429);
    expect(Number(rateLimited.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('возвращает 504 при таймауте и 429 при upstream RESOURCE_EXHAUSTED без фейковых данных', async () => {
    const { baseUrl: timeoutUrl } = await startTestProxyServer({
      imageTimeoutMs: 30,
      retryDelaysMs: [],
      logger: () => {},
      executor: async (_params, signal) => {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(resolve, 300);
          signal.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(Object.assign(new Error('Timed out'), { name: 'AbortError' }));
          });
        });
        return { output_text: '{}' };
      },
    });

    const timeoutResp = await fetch(`${timeoutUrl}/api/invoices/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestId: 'req_timeout_1',
        consentAccepted: true,
        consentVersion: '2026-12-v1',
        files: [{ fileName: 'p1.jpg', mimeType: 'image/jpeg', dataBase64: SAMPLE_JPEG_BUF.toString('base64') }],
      }),
    });
    expect(timeoutResp.status).toBe(504);

    const { baseUrl: quotaUrl } = await startTestProxyServer({
      retryDelaysMs: [],
      logger: () => {},
      executor: async () => {
        throw Object.assign(new Error('RESOURCE_EXHAUSTED: quota exceeded'), { status: 429 });
      },
    });

    const quotaResp = await fetch(`${quotaUrl}/api/invoices/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestId: 'req_quota_1',
        consentAccepted: true,
        consentVersion: '2026-12-v1',
        files: [{ fileName: 'p1.jpg', mimeType: 'image/jpeg', dataBase64: SAMPLE_JPEG_BUF.toString('base64') }],
      }),
    });
    expect(quotaResp.status).toBe(429);
    const quotaBody = await quotaResp.json();
    expect(quotaBody.extraction).toBeUndefined();
    expect(quotaBody.code).toBe('RESOURCE_EXHAUSTED');
  });

  it('полный сквозной конвейер для фото и многостраничного PDF: store: false, без утечки в логи, валидация 8.1 -> черновик -> калькулятор', async () => {
    const capturedCalls: InvoiceInteractionCallParams[] = [];
    const capturedLogs: Record<string, unknown>[] = [];
    const secretMarker = 'CONFIDENTIAL_SUPPLIER_SECRET_NAME_XYZ';

    const { baseUrl } = await startTestProxyServer({
      billingTier: 'free',
      logger: (meta) => capturedLogs.push(meta),
      executor: async (params) => {
        capturedCalls.push(params);
        return {
          output_text: JSON.stringify({
            detectedLanguage: 'mixed',
            documentType: 'supplier_invoice',
            documentNumber: 'TEST-PDF-2026-02',
            documentDate: '2026-12-15',
            supplierName: secretMarker,
            defaultCurrency: 'CNY',
            declaredGrandTotal: '2640.00',
            items: [
              {
                sourcePage: 1,
                originalName: '测试陶瓷杯 350ml',
                translatedName: 'Тестовая керамическая кружка 350 мл',
                sku: 'DEMO-MUG-350',
                boxesCount: 4,
                unitsPerBox: 24,
                totalQty: 96,
                unitPrice: '15.00',
                priceBasis: 'per_unit',
                currency: 'CNY',
                lineTotal: '1440.00',
                boxLengthCm: 40,
                boxWidthCm: 30,
                boxHeightCm: 25,
                boxCbm: '0.030',
                totalCbm: '0.120',
                grossWeightKg: '11.50',
                confidence: 0.96,
              },
              {
                sourcePage: 2,
                originalName: 'Synthetic Kettle 1.5L',
                translatedName: 'Тестовый чайник 1.5 л',
                sku: 'DEMO-KET-15',
                boxesCount: 3,
                unitsPerBox: 8,
                totalQty: 24,
                unitPrice: '50.00',
                priceBasis: 'per_unit',
                currency: 'CNY',
                lineTotal: '1200.00',
                boxLengthCm: 50,
                boxWidthCm: 40,
                boxHeightCm: 35,
                boxCbm: '0.070',
                totalCbm: '0.210',
                grossWeightKg: '14.20',
                confidence: 0.94,
              },
            ],
            expenses: [
              {
                title: '打木架 (Деревянная обрешётка)',
                amount: '120.00',
                currency: 'CNY',
                sourcePage: 2,
                confidence: 0.91,
              },
            ],
            parserWarnings: [],
          }),
        };
      },
    });

    const pdf2Pages = createSyntheticPdfBuffer(2).toString('base64');
    const resp = await fetch(`${baseUrl}/api/invoices/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestId: 'req_full_pdf_pipeline',
        consentAccepted: true,
        consentVersion: '2026-12-v1',
        model: 'gemini-4-hydrogen',
        documentHint: 'supplier_invoice',
        files: [
          {
            fileName: 'synthetic-2page-invoice.pdf',
            mimeType: 'application/pdf',
            dataBase64: pdf2Pages,
            pageOrder: 1,
          },
        ],
      }),
    });

    expect(resp.status).toBe(200);
    const json = await resp.json();

    // 1. Проверяем параметры вызова Interactions API: store: false и прямой inline PDF без Files API
    expect(capturedCalls).toHaveLength(1);
    expect(capturedCalls[0].model).toBe('gemini-4-hydrogen');
    expect(capturedCalls[0].store).toBe(false);
    expect(capturedCalls[0].input[0]).toMatchObject({
      type: 'document',
      mime_type: 'application/pdf',
    });

    // 2. В серверных логах нет содержимого документа и нет base64
    const logsSerialized = JSON.stringify(capturedLogs);
    expect(logsSerialized).not.toContain(secretMarker);
    expect(logsSerialized).not.toContain(pdf2Pages.slice(0, 20));
    expect(logsSerialized).not.toContain('DEMO-MUG-350');

    // 3. Строгая проверка через каноническую Zod-схему 8.1 и валидатор 8.1
    const parsed = parseRawInvoiceExtraction(json.extraction);
    expect(parsed.sourceFormat).toBe('pdf');
    expect(parsed.items).toHaveLength(2);
    expect(parsed.expenses).toHaveLength(1);

    const validated = validateExtractedInvoice(parsed);
    expect(validated.summary.errorCount).toBe(0);
    expect(validated.summary.computedItemsTotal).toBe('2640');
    expect(validated.summary.computedTotalCbm).toBe('0.33');

    // 4. Ручное подтверждение -> черновик -> математическое ядро (calculator.ts без изменений)
    const testRates = {
      cnyPerUsd: 7.25,
      cnyUsdUpdatedAt: '2026-12-15T00:00:00.000Z',
      uzsPerUsd: 12800,
      usdUzsSource: 'manual' as const,
      usdUzsFetchedAt: null,
      usdUzsSourceDate: null,
      usdUzsIsStale: false,
      lastManualUsdUzs: 12800,
      updatedAt: '2026-12-15T00:00:00.000Z',
    };

    const transfer = buildShipmentDraftFromSupplierInvoice(validated, {
      userId: 'user-test',
      rates: testRates,
      userConfirmed: true,
      applyCatalogCbmIfMissing: false,
      includeSkuInProductName: false,
      appendLogisticsNotes: true,
    });

    expect(transfer.draft.items).toHaveLength(2);
    expect(transfer.draft.items[0].sku).toBe('DEMO-MUG-350');
    expect(transfer.draft.items[0].weight_kg).toBe('11.5');
    expect(transfer.draft.items[1].sku).toBe('DEMO-KET-15');
    expect(transfer.draft.items[1].weight_kg).toBe('14.2');
    expect(transfer.draft.expenses).toHaveLength(1);

    const calc = computeDraftCalculation(transfer.draft);
    expect(calc.calculation).not.toBeNull();
    expect(calc.calculation?.exact.totalCbm.toString()).toBe('0.33');
    const sumUnits = calc.calculation?.items.reduce(
      (acc, item) => acc + item.exact.totalUnits.toNumber(),
      0
    );
    expect(sumUnits).toBe(120);
  });

  it('поддерживает несколько фотографий одного инвойса (JPEG + PNG) в правильном порядке страниц с моделью gemini-3.5-flash-lite', async () => {
    const capturedCalls: InvoiceInteractionCallParams[] = [];

    const { baseUrl } = await startTestProxyServer({
      billingTier: 'free',
      logger: () => {},
      executor: async (params) => {
        capturedCalls.push(params);
        return {
          output_text: JSON.stringify({
            detectedLanguage: 'zh',
            documentType: 'supplier_invoice',
            documentNumber: 'PHOTO-INV-2026-09',
            defaultCurrency: 'CNY',
            declaredGrandTotal: '1800.00',
            items: [
              {
                sourcePage: 1,
                originalName: '示例保温杯 500ml',
                translatedName: 'Термос 500 мл',
                sku: 'SYN-TH-500',
                boxesCount: 2,
                unitsPerBox: 20,
                totalQty: 40,
                unitPrice: '30.00',
                currency: 'CNY',
                lineTotal: '1200.00',
                boxCbm: '0.045',
                grossWeightKg: '9.80',
                confidence: 0.95,
              },
              {
                sourcePage: 2,
                originalName: '示例硅胶盖',
                translatedName: 'Силиконовая крышка',
                sku: 'SYN-LID-01',
                boxesCount: 1,
                unitsPerBox: 60,
                totalQty: 60,
                unitPrice: '10.00',
                currency: 'CNY',
                lineTotal: '600.00',
                boxCbm: '0.020',
                grossWeightKg: '4.50',
                confidence: 0.92,
              },
            ],
            expenses: [],
            parserWarnings: [],
          }),
        };
      },
    });

    const resp = await fetch(`${baseUrl}/api/invoices/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestId: 'req_multi_photo_order',
        consentAccepted: true,
        consentVersion: '2026-12-v1',
        model: 'gemini-3.5-flash-lite',
        files: [
          {
            fileName: 'page2.png',
            mimeType: 'image/png',
            dataBase64: SAMPLE_PNG_BUF.toString('base64'),
            pageOrder: 2,
          },
          {
            fileName: 'page1.jpg',
            mimeType: 'image/jpeg',
            dataBase64: SAMPLE_JPEG_BUF.toString('base64'),
            pageOrder: 1,
          },
        ],
      }),
    });

    expect(resp.status).toBe(200);
    const json = await resp.json();

    expect(capturedCalls).toHaveLength(1);
    expect(capturedCalls[0].model).toBe('gemini-3.5-flash-lite');
    expect(capturedCalls[0].store).toBe(false);
    // Проверяем, что порядок страниц отсортирован по pageOrder (1 -> JPEG, 2 -> PNG)
    expect(capturedCalls[0].input[0]).toMatchObject({ type: 'image', mime_type: 'image/jpeg' });
    expect(capturedCalls[0].input[1]).toMatchObject({ type: 'image', mime_type: 'image/png' });

    const parsed = parseRawInvoiceExtraction(json.extraction);
    expect(parsed.sourceFormat).toBe('image');
    expect(parsed.sourceFiles.map((f) => f.fileName)).toEqual(['page1.jpg', 'page2.png']);
    expect(parsed.items).toHaveLength(2);
    expect(json.meta.totalPages).toBe(2);
  });

  it('регрессия TEST-2026-001: сохраняет общий CBM 0.285 м³ и вес 42.60 кг отдельно, не распределяет их по товарам и оставляет шт./кор. неопределённым', async () => {
    const { baseUrl } = await startTestProxyServer({
      billingTier: 'free',
      logger: () => {},
      executor: async () => ({
        output_text: JSON.stringify({
          detectedLanguage: 'mixed',
          documentType: 'supplier_invoice',
          documentNumber: 'TEST-2026-001',
          documentDate: '2026-12-15',
          supplierName: 'Demo Test Supplier Co., Ltd',
          defaultCurrency: 'CNY',
          declaredSubtotal: '1640.00',
          declaredGrandTotal: '1640.00',
          declaredTotalBoxes: 9,
          declaredTotalCbm: '0.285',
          declaredTotalWeightKg: '42.60',
          cargo: null,
          items: [
            {
              sourcePage: 1,
              originalName: 'Тестовый товар A',
              sku: 'SKU-T001',
              boxesCount: 4,
              unitsPerBox: null,
              totalQty: 20,
              unitPrice: '30.00',
              currency: 'CNY',
              lineTotal: '600.00',
              boxCbm: null,
              totalCbm: null,
              grossWeightKg: null,
              confidence: 0.96,
            },
            {
              sourcePage: 1,
              originalName: 'Тестовый товар B',
              sku: 'SKU-T002',
              boxesCount: 2,
              unitsPerBox: null,
              totalQty: 10,
              unitPrice: '44.00',
              currency: 'CNY',
              lineTotal: '440.00',
              boxCbm: null,
              totalCbm: null,
              grossWeightKg: null,
              confidence: 0.95,
            },
            {
              sourcePage: 1,
              originalName: 'Тестовый товар C',
              sku: 'SKU-T003',
              boxesCount: 3,
              unitsPerBox: null,
              totalQty: 30,
              unitPrice: '20.00',
              currency: 'CNY',
              lineTotal: '600.00',
              boxCbm: null,
              totalCbm: null,
              grossWeightKg: null,
              confidence: 0.97,
            },
          ],
          expenses: [],
          parserWarnings: [],
        }),
      }),
    });

    const resp = await fetch(`${baseUrl}/api/invoices/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        requestId: 'req_regression_test_2026_001',
        consentAccepted: true,
        consentVersion: '2026-12-v1',
        model: 'gemini-4-hydrogen',
        files: [
          {
            fileName: 'TEST-2026-001.pdf',
            mimeType: 'application/pdf',
            dataBase64: createSyntheticPdfBuffer(1).toString('base64'),
            pageOrder: 1,
          },
        ],
      }),
    });

    expect(resp.status).toBe(200);
    const json = await resp.json();

    // 1. Zod-схема сохраняет общие поля документа отдельно
    const parsed = parseRawInvoiceExtraction(json.extraction);
    expect(parsed.documentNumber).toBe('TEST-2026-001');
    expect(parsed.declaredTotalCbm).toBe('0.285');
    expect(parsed.declaredTotalWeightKg).toBe('42.60');
    expect(parsed.declaredTotalBoxes).toBe(9);

    // 2. Валидатор: общий объём и вес сохраняются отдельно, НЕ распределяются по товарам, шт./кор. НЕ = 1
    const validated = validateExtractedInvoice(parsed);
    expect(validated.summary.declaredTotalCbm).toBe('0.285');
    expect(validated.summary.effectiveTotalCbm).toBe('0.285');
    expect(validated.summary.itemsComputedTotalCbm).toBeNull();
    expect(validated.summary.declaredTotalWeightKg).toBe('42.6');
    expect(validated.summary.computedTotalWeightKg).toBe('42.6');
    expect(validated.summary.itemsComputedTotalWeightKg).toBeNull();
    expect(validated.summary.computedItemsTotal).toBe('1640');
    expect(validated.summary.declaredGrandTotal).toBe('1640');
    expect(validated.summary.errorCount).toBe(0);

    // Коробки: 4, 2, 3; шт./кор. остаётся неопределённым (null), а расчётное значение хранится отдельно
    expect(validated.items.map((i) => i.recognizedBoxesCount)).toEqual([4, 2, 3]);
    expect(validated.items.map((i) => i.resolvedBoxesCount)).toEqual([4, 2, 3]);
    expect(validated.items.map((i) => i.recognizedUnitsPerBox)).toEqual([null, null, null]);
    expect(validated.items.map((i) => i.resolvedUnitsPerBox)).toEqual([null, null, null]);
    expect(validated.items.map((i) => i.computedUnitsPerBox)).toEqual([5, 5, 10]);
    expect(validated.items.map((i) => i.sku)).toEqual(['SKU-T001', 'SKU-T002', 'SKU-T003']);
    expect(validated.items.map((i) => i.resolvedUnitPrice)).toEqual(['30', '44', '20']);
    expect(validated.items.map((i) => i.resolvedTotalUnits)).toEqual([20, 10, 30]);
    expect(validated.items.every((i) => i.resolvedBoxCbm === null && i.resolvedTotalCbm === null)).toBe(
      true
    );

    // Предупреждения о нераспределённых общем CBM и весе и отсутствии шт./кор.
    const issueCodes = validated.issues.map((iss) => iss.code);
    expect(issueCodes).toContain('DOCUMENT_CBM_NOT_DISTRIBUTED');
    expect(issueCodes).toContain('DOCUMENT_WEIGHT_NOT_DISTRIBUTED');
    expect(issueCodes).toContain('MISSING_PACKAGING_BREAKDOWN');

    // 3. Перенос в черновик: НЕ подставляет «1» в шт./кор. и НЕ распределяет CBM 0.285 по строкам
    const transfer = buildShipmentDraftFromSupplierInvoice(validated, {
      userId: 'user-test',
      rates: {
        cnyPerUsd: 7.25,
        cnyUsdUpdatedAt: '2026-12-15T00:00:00.000Z',
        uzsPerUsd: 12800,
        usdUzsSource: 'manual',
        usdUzsFetchedAt: null,
        usdUzsSourceDate: null,
        usdUzsIsStale: false,
        lastManualUsdUzs: 12800,
        updatedAt: '2026-12-15T00:00:00.000Z',
      },
      userConfirmed: true,
      applyCatalogCbmIfMissing: false,
    });

    expect(transfer.draft.items.map((i) => i.boxesCountRaw)).toEqual(['4', '2', '3']);
    expect(transfer.draft.items.map((i) => i.unitsPerBoxRaw)).toEqual(['', '', '']);
    expect(transfer.draft.items.map((i) => i.boxCbmRaw)).toEqual(['', '', '']);
    expect(transfer.draft.notes).toContain('0.285 м³');
    expect(transfer.draft.notes).toContain('42.6 кг');
    expect(transfer.warnings.some((w) => w.code === 'DOCUMENT_CBM_NOT_DISTRIBUTED')).toBe(true);
    expect(transfer.warnings.some((w) => w.code === 'DOCUMENT_WEIGHT_NOT_DISTRIBUTED')).toBe(true);
  });
});
