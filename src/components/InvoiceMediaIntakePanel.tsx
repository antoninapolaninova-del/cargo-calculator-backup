import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Camera,
  FileText,
  Loader2,
  Plus,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  WifiOff,
  X,
} from 'lucide-react';
import type { RawInvoiceExtraction } from '../types/invoiceImport';
import {
  formatBytesRu,
  MEDIA_PREP_LIMITS,
  revokeStagedPreviewUrls,
  stageMediaFiles,
  type MediaRotationDeg,
  type StagedMediaItem,
} from '../services/invoiceMediaPreprocessor';
import {
  fetchInvoiceOcrStatus,
  INVOICE_MODEL_LABELS,
  INVOICE_OCR_CONSENT_VERSION,
  InvoiceOcrClientError,
  parseMediaInvoiceViaProxy,
  type GeminiInvoiceModelId,
  type InvoiceOcrMeta,
  type InvoiceOcrProgressEvent,
  type InvoiceOcrStatus,
} from '../services/invoiceOcrClient';

interface InvoiceMediaIntakePanelProps {
  onExtractionReady: (extraction: RawInvoiceExtraction, meta: InvoiceOcrMeta) => void;
}

function rotationClass(deg: MediaRotationDeg): string {
  if (deg === 90) return 'rotate-90';
  if (deg === 180) return 'rotate-180';
  if (deg === 270) return '-rotate-90';
  return 'rotate-0';
}

function progressLabel(progress: InvoiceOcrProgressEvent | null, model: GeminiInvoiceModelId): string {
  if (!progress) return 'Подготовка...';
  if (progress.stage === 'compressing') {
    const suffix =
      progress.currentFile && progress.totalFiles
        ? ` (${progress.currentFile}/${progress.totalFiles})`
        : '';
    return `Сжатие и подготовка файлов${suffix}...`;
  }
  if (progress.stage === 'uploading') {
    return 'Отправка файлов на серверный прокси...';
  }
  if (progress.stage === 'recognizing') {
    return `Распознавание таблиц и реквизитов (${model})...`;
  }
  return 'Проверка структуры и числовых данных...';
}

export function InvoiceMediaIntakePanel({ onExtractionReady }: InvoiceMediaIntakePanelProps) {
  const mediaInputRef = useRef<HTMLInputElement | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const stagedItemsRef = useRef<StagedMediaItem[]>([]);

  const [ocrStatus, setOcrStatus] = useState<InvoiceOcrStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState<boolean>(
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true
  );

  const [stagedItems, setStagedItems] = useState<StagedMediaItem[]>([]);
  const [selectedModel, setSelectedModel] = useState<GeminiInvoiceModelId>('gemini-4-hydrogen');
  const [documentHint, setDocumentHint] = useState<
    'auto' | 'supplier_invoice' | 'cargo_invoice' | 'mixed'
  >('auto');
  const [consentChecked, setConsentChecked] = useState(false);

  const [isStaging, setIsStaging] = useState(false);
  const [isRecognizing, setIsRecognizing] = useState(false);
  const [progress, setProgress] = useState<InvoiceOcrProgressEvent | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [stagingWarnings, setStagingWarnings] = useState<string[]>([]);
  const [rateLimitCountdown, setRateLimitCountdown] = useState<number>(0);

  stagedItemsRef.current = stagedItems;

  // Освобождаем все ObjectURL из RAM и отменяем активный запрос при размонтировании
  useEffect(() => {
    return () => {
      abortControllerRef.current?.abort();
      revokeStagedPreviewUrls(stagedItemsRef.current);
    };
  }, []);

  // Отслеживание онлайн-статуса браузера
  useEffect(() => {
    const handleOnline = () => setIsOnline(true);
    const handleOffline = () => setIsOnline(false);
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // Запрос статуса серверного OCR-прокси (тариф, доступность ключа, лимиты)
  useEffect(() => {
    const controller = new AbortController();
    setStatusLoading(true);
    setStatusError(null);

    fetchInvoiceOcrStatus(controller.signal)
      .then((status) => {
        setOcrStatus(status);
        if (status.defaultModel) {
          setSelectedModel(status.defaultModel);
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setStatusError(
          err instanceof Error
            ? err.message
            : 'Не удалось проверить доступность сервиса распознавания.'
        );
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setStatusLoading(false);
        }
      });

    return () => controller.abort();
  }, []);

  // Обратный отсчёт при 429 Rate Limit
  useEffect(() => {
    if (rateLimitCountdown <= 0) return;
    const timer = window.setInterval(() => {
      setRateLimitCountdown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [rateLimitCountdown]);

  const queueStats = useMemo(() => {
    let photos = 0;
    let pdfs = 0;
    let pdfPages = 0;
    let originalBytes = 0;
    for (const item of stagedItems) {
      originalBytes += item.originalSizeBytes;
      if (item.kind === 'pdf') {
        pdfs += 1;
        pdfPages += item.pageCount;
      } else {
        photos += 1;
      }
    }
    return {
      photos,
      pdfs,
      pdfPages,
      totalPages: photos + pdfPages,
      originalBytes,
    };
  }, [stagedItems]);

  async function handleFilesPicked(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    setErrorBanner(null);
    setStagingWarnings([]);
    setIsStaging(true);
    try {
      const files = Array.from(fileList);
      const { added, errors } = await stageMediaFiles(files, stagedItems);
      if (added.length > 0) {
        setStagedItems((prev) => [...prev, ...added]);
        // Явное согласие сбрасывается при любом изменении набора файлов
        setConsentChecked(false);
      }
      if (errors.length > 0) {
        setStagingWarnings(errors);
      }
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Не удалось обработать выбранные файлы.'
      );
    } finally {
      setIsStaging(false);
      if (mediaInputRef.current) {
        mediaInputRef.current.value = '';
      }
    }
  }

  function handleMoveItem(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= stagedItems.length) return;
    setStagedItems((prev) => {
      const next = [...prev];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
    setConsentChecked(false);
  }

  function handleRotateItem(id: string) {
    setStagedItems((prev) =>
      prev.map((item) => {
        if (item.id !== id || item.kind !== 'image') return item;
        const nextDeg = ((item.rotationDeg + 90) % 360) as MediaRotationDeg;
        return { ...item, rotationDeg: nextDeg };
      })
    );
    setConsentChecked(false);
  }

  function handleRemoveItem(id: string) {
    setStagedItems((prev) => {
      const removed = prev.find((item) => item.id === id);
      if (removed) {
        revokeStagedPreviewUrls([removed]);
      }
      return prev.filter((item) => item.id !== id);
    });
    setConsentChecked(false);
  }

  function handleClearQueue() {
    revokeStagedPreviewUrls(stagedItems);
    setStagedItems([]);
    setConsentChecked(false);
    setErrorBanner(null);
    setStagingWarnings([]);
  }

  function handleCancelRecognition() {
    abortControllerRef.current?.abort();
  }

  async function handleStartRecognition() {
    if (stagedItems.length === 0 || !consentChecked || isRecognizing) return;

    setErrorBanner(null);
    setStagingWarnings([]);
    setIsRecognizing(true);
    setProgress({ stage: 'compressing', currentFile: 1, totalFiles: stagedItems.length });

    const controller = new AbortController();
    abortControllerRef.current = controller;

    // Сразу фиксируем факт одноразового согласия для этой отправки; после попытки чекбокс сбросится
    const currentItems = [...stagedItems];

    try {
      const result = await parseMediaInvoiceViaProxy({
        items: currentItems,
        model: selectedModel,
        consentAccepted: true,
        consentVersion: INVOICE_OCR_CONSENT_VERSION,
        documentHint,
        signal: controller.signal,
        onProgress: setProgress,
      });

      // Немедленно освобождаем фото и ObjectURL из RAM после успешного распознавания
      revokeStagedPreviewUrls(currentItems);
      setStagedItems([]);
      setConsentChecked(false);
      setProgress(null);

      onExtractionReady(result.extraction, result.meta);
    } catch (err) {
      // При ошибке очередь сохраняется в RAM, но согласие сбрасывается перед повторной отправкой
      setConsentChecked(false);
      if (err instanceof InvoiceOcrClientError) {
        if (err.code === 'ABORTED') {
          setErrorBanner('Распознавание отменено. Вы можете изменить очередь файлов и повторить отправку.');
        } else {
          setErrorBanner(err.message);
        }
        if (err.retryAfterSec && err.retryAfterSec > 0) {
          setRateLimitCountdown(err.retryAfterSec);
        }
      } else {
        setErrorBanner(
          err instanceof Error ? err.message : 'Не удалось распознать выбранные документы.'
        );
      }
    } finally {
      abortControllerRef.current = null;
      setIsRecognizing(false);
      setProgress(null);
    }
  }

  const billingTier = ocrStatus?.billingTier ?? 'free';
  const isConfigured = ocrStatus?.configured ?? false;
  const maxPhotos = ocrStatus?.limits.maxPhotos ?? MEDIA_PREP_LIMITS.maxPhotos;
  const maxPdfPages = ocrStatus?.limits.maxPdfPages ?? MEDIA_PREP_LIMITS.maxPdfPages;

  const canSubmit =
    stagedItems.length > 0 &&
    consentChecked &&
    !isRecognizing &&
    !isStaging &&
    isOnline &&
    isConfigured &&
    rateLimitCountdown === 0;

  return (
    <section className="cc-card p-4 sm:p-6 space-y-5">
      {/* Заголовок и статус тарифа */}
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-[#27272B] pb-4">
        <div className="space-y-1">
          <h3 className="text-base sm:text-lg font-semibold text-[#F2F0EB]">
            Распознавание фото и PDF-инвойсов (Gemini API)
          </h3>
          <p className="text-xs sm:text-sm text-[#929292]">
            Загрузите до {maxPhotos} фото (JPEG, PNG, WebP) или PDF до 12 МБ / {maxPdfPages} стр.
            Фото хранятся только в оперативной памяти браузера и не записываются в локальную базу.
          </p>
        </div>

        <div className="shrink-0 pt-0.5">
          {statusLoading ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#929292]">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#B89A62]" />
              Проверка тарифа...
            </span>
          ) : billingTier === 'paid' ? (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#6FA67E]">
              <ShieldCheck className="w-4 h-4 shrink-0" />
              Тариф сервера: Paid Tier
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#C99D55]">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              Тариф сервера: Free Tier (только тесты)
            </span>
          )}
        </div>
      </div>

      {/* Предупреждения об офлайне или отсутствии ключа */}
      {!isOnline && (
        <div role="alert" className="cc-alert-warning px-4 py-3 text-xs sm:text-sm flex items-start gap-2.5">
          <WifiOff className="w-4 h-4 shrink-0 mt-0.5 text-[#C99D55]" />
          <span>
            Вы сейчас офлайн. Распознавание фото и PDF требует подключения к интернету. Для работы
            без сети переключитесь на вкладку «Таблица Excel / CSV».
          </span>
        </div>
      )}

      {!statusLoading && !isConfigured && (
        <div role="alert" className="cc-alert-error px-4 py-3 text-xs sm:text-sm flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#E08A8A]" />
          <span>
            Серверный сервис распознавания не настроен (переменная окружения GEMINI_API_KEY не
            задана на сервере). Локальный импорт таблиц Excel / CSV работает без ограничений.
          </span>
        </div>
      )}

      {statusError && (
        <div role="alert" className="cc-alert-warning px-4 py-3 text-xs flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#C99D55]" />
          <span>{statusError}</span>
        </div>
      )}

      {errorBanner && (
        <div role="alert" className="cc-alert-error px-4 py-3 text-xs sm:text-sm flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#E08A8A]" />
          <div className="space-y-1">
            <p>{errorBanner}</p>
            {rateLimitCountdown > 0 && (
              <p className="font-mono tabular-nums text-xs font-semibold text-[#F0B4B4]">
                Повторная отправка доступна через {rateLimitCountdown} сек.
              </p>
            )}
          </div>
        </div>
      )}

      {stagingWarnings.length > 0 && (
        <div className="cc-alert-warning px-4 py-3 text-xs space-y-1">
          {stagingWarnings.map((msg, idx) => (
            <div key={idx} className="flex items-start gap-2">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-[#C99D55]" />
              <span>{msg}</span>
            </div>
          ))}
        </div>
      )}

      {/* Скрытый input для фото и PDF */}
      <input
        ref={mediaInputRef}
        type="file"
        multiple
        accept="image/jpeg,image/png,image/webp,application/pdf,.jpg,.jpeg,.png,.webp,.pdf"
        className="hidden"
        onChange={(e) => void handleFilesPicked(e.target.files)}
      />

      {/* Выбор файлов или очередь страниц */}
      {stagedItems.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[#34343A] bg-[#121214] p-6 sm:p-8 text-center space-y-4">
          <div className="mx-auto w-12 h-12 rounded-xl bg-[#222225] border border-[#2E2E33] flex items-center justify-center text-[#B89A62]">
            <Camera className="w-6 h-6" />
          </div>
          <div className="space-y-1 max-w-md mx-auto">
            <p className="text-sm font-semibold text-[#F2F0EB]">
              Выберите фотографии страниц или PDF-инвойс
            </p>
            <p className="text-xs text-[#929292] leading-relaxed">
              Поддерживаются многостраничные PDF и несколько фотографий одного инвойса на китайском
              и английском языках. Перед отправкой вы сможете повернуть фото и задать порядок
              страниц.
            </p>
          </div>
          <button
            type="button"
            disabled={isStaging || isRecognizing}
            onClick={() => mediaInputRef.current?.click()}
            className="cc-btn-primary w-full sm:w-auto"
          >
            <Plus className="w-4 h-4" />
            <span>{isStaging ? 'Проверка файлов...' : 'Выбрать фото или PDF'}</span>
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Сводка очереди и действия */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 bg-[#121214] border border-[#27272B] rounded-xl px-4 py-3">
            <div className="flex flex-wrap items-center gap-x-3.5 gap-y-1 text-xs text-[#B5B3AE]">
              <span className="font-semibold text-[#F2F0EB]">
                Файлов в очереди:{' '}
                <span className="font-mono tabular-nums">{stagedItems.length}</span>
              </span>
              {queueStats.photos > 0 && (
                <span>
                  Фото:{' '}
                  <strong className="font-mono tabular-nums text-[#F2F0EB]">
                    {queueStats.photos}
                  </strong>{' '}
                  / {maxPhotos}
                </span>
              )}
              {queueStats.pdfs > 0 && (
                <span>
                  PDF:{' '}
                  <strong className="font-mono tabular-nums text-[#F2F0EB]">
                    {queueStats.pdfPages}
                  </strong>{' '}
                  / {maxPdfPages} стр.
                </span>
              )}
              <span className="font-mono tabular-nums text-[#929292]">
                Исходный объём: {formatBytesRu(queueStats.originalBytes)}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isStaging || isRecognizing}
                onClick={() => mediaInputRef.current?.click()}
                className="cc-btn-secondary min-h-[40px] px-3 py-1.5 text-xs"
              >
                <Plus className="w-3.5 h-3.5 text-[#B89A62]" />
                <span>Добавить ещё страницы</span>
              </button>
              <button
                type="button"
                disabled={isRecognizing}
                onClick={handleClearQueue}
                className="cc-btn-danger-outline min-h-[40px] px-3 py-1.5 text-xs"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Очистить очередь</span>
              </button>
            </div>
          </div>

          {/* Список страниц очереди (RAM-only) */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {stagedItems.map((item, idx) => (
              <div
                key={item.id}
                className="flex items-center gap-3 p-3 rounded-xl border border-[#27272B] bg-[#121214]"
              >
                <div className="relative w-16 h-16 rounded-lg border border-[#2E2E33] bg-[#0B0B0C] flex items-center justify-center overflow-hidden shrink-0">
                  {item.kind === 'image' && item.previewUrl ? (
                    <img
                      src={item.previewUrl}
                      alt={`Страница ${idx + 1}: ${item.fileName}`}
                      className={`w-full h-full object-cover transition-transform ${rotationClass(item.rotationDeg)}`}
                    />
                  ) : (
                    <div className="flex flex-col items-center justify-center text-[#B89A62]">
                      <FileText className="w-6 h-6" />
                      <span className="text-[10px] font-mono font-semibold mt-0.5">PDF</span>
                    </div>
                  )}
                  <span className="absolute top-1 left-1 px-1.5 py-0.5 rounded bg-[#0B0B0C]/85 border border-[#27272B] text-[#F2F0EB] text-[10px] font-mono tabular-nums font-semibold">
                    #{idx + 1}
                  </span>
                </div>

                <div className="min-w-0 flex-1 space-y-1">
                  <div className="text-xs font-semibold text-[#F2F0EB] truncate">
                    {item.fileName}
                  </div>
                  <div className="text-[11px] text-[#929292] font-mono tabular-nums">
                    {item.kind === 'pdf'
                      ? `PDF · ~${item.pageCount} стр. · ${formatBytesRu(item.originalSizeBytes)}`
                      : `Фото · ${formatBytesRu(item.originalSizeBytes)}${item.rotationDeg ? ` · ${item.rotationDeg}°` : ''}`}
                  </div>
                  <div className="flex flex-wrap items-center gap-1 pt-0.5">
                    <button
                      type="button"
                      disabled={idx === 0 || isRecognizing}
                      onClick={() => handleMoveItem(idx, -1)}
                      aria-label={`Переместить ${item.fileName} выше`}
                      className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg border border-[#2E2E33] bg-[#222225] text-[#D6D3CD] hover:bg-[#2B2B30] hover:text-[#F2F0EB] disabled:opacity-35"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === stagedItems.length - 1 || isRecognizing}
                      onClick={() => handleMoveItem(idx, 1)}
                      aria-label={`Переместить ${item.fileName} ниже`}
                      className="min-h-[38px] min-w-[38px] inline-flex items-center justify-center rounded-lg border border-[#2E2E33] bg-[#222225] text-[#D6D3CD] hover:bg-[#2B2B30] hover:text-[#F2F0EB] disabled:opacity-35"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                    {item.kind === 'image' && (
                      <button
                        type="button"
                        disabled={isRecognizing}
                        onClick={() => handleRotateItem(item.id)}
                        aria-label={`Повернуть ${item.fileName} на 90 градусов`}
                        className="min-h-[38px] inline-flex items-center gap-1 px-2.5 rounded-lg border border-[#2E2E33] bg-[#222225] text-[11px] font-medium text-[#D6D3CD] hover:bg-[#2B2B30] hover:text-[#F2F0EB] disabled:opacity-35"
                      >
                        <RotateCw className="w-3.5 h-3.5" />
                        <span>90°</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={isRecognizing}
                      onClick={() => handleRemoveItem(item.id)}
                      aria-label={`Удалить ${item.fileName}`}
                      className="min-h-[38px] min-w-[38px] ml-auto inline-flex items-center justify-center rounded-lg border border-[#2E2E33] bg-[#222225] text-[#929292] hover:text-[#E08A8A] hover:border-[#C96868]/40 hover:bg-[#C96868]/12 disabled:opacity-35"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>

          {/* Настройки модели и подсказки типа документа */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <div>
              <label
                htmlFor="invoice-ocr-model"
                className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
              >
                Модель распознавания Gemini
              </label>
              <select
                id="invoice-ocr-model"
                disabled={isRecognizing}
                value={selectedModel}
                onChange={(e) => {
                  setSelectedModel(e.target.value as GeminiInvoiceModelId);
                  setConsentChecked(false);
                }}
                className="cc-input"
              >
                {(ocrStatus?.availableModels ?? ['gemini-4-hydrogen', 'gemini-3.5-flash-lite']).map(
                  (modelId) => (
                    <option key={modelId} value={modelId}>
                      {INVOICE_MODEL_LABELS[modelId]?.name ?? modelId}
                    </option>
                  )
                )}
              </select>
              <p className="mt-1 text-[11px] text-[#737378]">
                {INVOICE_MODEL_LABELS[selectedModel]?.caption}
              </p>
            </div>

            <div>
              <label
                htmlFor="invoice-ocr-doc-hint"
                className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
              >
                Подсказка типа документа
              </label>
              <select
                id="invoice-ocr-doc-hint"
                disabled={isRecognizing}
                value={documentHint}
                onChange={(e) =>
                  setDocumentHint(
                    e.target.value as 'auto' | 'supplier_invoice' | 'cargo_invoice' | 'mixed'
                  )
                }
                className="cc-input"
              >
                <option value="auto">Автоопределение (рекомендуется)</option>
                <option value="supplier_invoice">Инвойс поставщика (товары и цены)</option>
                <option value="cargo_invoice">Инвойс карго-компании (CBM, тариф, сборы)</option>
                <option value="mixed">Смешанный документ (товары + доставка)</option>
              </select>
            </div>
          </div>

          {/* Обязательное информированное согласие перед КАЖДОЙ отправкой */}
          <div
            className={`rounded-xl border p-4 space-y-3 ${
              billingTier === 'free'
                ? 'border-[#C99D55]/35 bg-[#C99D55]/8'
                : 'border-[#B89A62]/35 bg-[#B89A62]/8'
            }`}
          >
            <div className="flex items-start gap-2.5">
              {billingTier === 'free' ? (
                <ShieldAlert className="w-5 h-5 text-[#C99D55] shrink-0 mt-0.5" />
              ) : (
                <ShieldCheck className="w-5 h-5 text-[#B89A62] shrink-0 mt-0.5" />
              )}
              <div className="space-y-1 text-xs leading-relaxed text-[#D6D3CD]">
                <p className="font-semibold text-[#F2F0EB]">
                  {billingTier === 'free'
                    ? 'Внимание: активен бесплатный тариф Gemini API (Free Tier)'
                    : 'Активен платный тариф Gemini API (Paid Tier)'}
                </p>
                {billingTier === 'free' ? (
                  <>
                    <p>
                      По условиям бесплатного тарифа Google Gemini API переданные изображения и PDF{' '}
                      <strong className="text-[#F2F0EB]">
                        могут использоваться Google для улучшения моделей и просматриваться
                        специалистами по проверке качества
                      </strong>
                      .
                    </p>
                    <p className="font-medium text-[#EAD1A3]">
                      Не отправляйте реальные коммерческие инвойсы, контакты и цены на Free Tier —
                      используйте только вымышленные или полностью обезличенные тестовые документы.
                    </p>
                  </>
                ) : (
                  <p>
                    Выбранные файлы будут переданы в Google Gemini API по условиям платного тарифа
                    для извлечения данных инвойса.
                  </p>
                )}
                <p className="text-[11px] text-[#929292]">
                  Передача выполняется напрямую без Google Files API с параметром{' '}
                  <code className="font-mono text-[#D6D3CD]">store: false</code>; исходные файлы не
                  сохраняются на сервере и в IndexedDB устройства (при этом мы не гарантируем
                  нулевое хранение на стороне Google).
                </p>
              </div>
            </div>

            <label className="flex items-start gap-2.5 pt-2.5 border-t border-[#27272B] cursor-pointer select-none">
              <input
                type="checkbox"
                checked={consentChecked}
                disabled={isRecognizing}
                onChange={(e) => setConsentChecked(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded border-[#36363C] bg-[#222225] shrink-0"
              />
              <span className="text-xs font-medium text-[#F2F0EB]">
                Я понимаю условия обработки данных активного тарифа ({billingTier === 'free' ? 'Free Tier' : 'Paid Tier'}) и подтверждаю одноразовую отправку выбранных файлов в Google Gemini API.
              </span>
            </label>
          </div>

          {/* Прогресс распознавания и кнопка отмены */}
          {isRecognizing && (
            <div
              role="status"
              className="cc-alert-info px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
            >
              <div className="flex items-center gap-2.5 text-sm text-[#F2F0EB] font-medium">
                <Loader2 className="w-4 h-4 animate-spin text-[#B89A62] shrink-0" />
                <span>{progressLabel(progress, selectedModel)}</span>
              </div>
              <button
                type="button"
                onClick={handleCancelRecognition}
                className="cc-btn-secondary min-h-[40px] px-3.5 py-1.5 text-xs"
              >
                <X className="w-3.5 h-3.5" />
                <span>Отменить</span>
              </button>
            </div>
          )}

          {/* Кнопка запуска распознавания */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1">
            <p className="text-xs text-[#929292]">
              После распознавания откроется экран проверки: поставка создаётся только после вашего
              ручного подтверждения.
            </p>
            <button
              type="button"
              disabled={!canSubmit}
              onClick={() => void handleStartRecognition()}
              className="cc-btn-primary w-full sm:w-auto"
            >
              {isRecognizing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Распознавание...</span>
                </>
              ) : (
                <>
                  <ShieldCheck className="w-4 h-4" />
                  <span>Подтвердить согласие и распознать</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
