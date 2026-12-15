import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState, type FormEvent } from 'react';
import { AlertTriangle, Check, RefreshCw, RotateCcw } from 'lucide-react';
import { CalcDecimal } from '../core/calculator';
import {
  fetchUsdUzsFromProxy,
  loadClientFxCache,
  MARKET_INDICATIVE_DISCLAIMER,
  type FxRemoteSource,
} from '../services/fxService';
import type { CurrencyCode, ExchangeRates, UsdUzsSource } from '../types/cargo';
import {
  convertAmount,
  formatCurrencyValue,
  formatDateTimeRu,
  formatRateNumber,
  parseDecimalInput,
} from '../utils/format';

interface CurrencyRatesViewProps {
  rates: ExchangeRates;
  startupError?: string | null;
  onClearStartupError?: () => void;
  onSaveRates: (next: ExchangeRates) => void;
  onResetRates: () => void;
}

const CURRENCIES: CurrencyCode[] = ['CNY', 'USD', 'UZS'];

const SOURCE_OPTIONS: Array<{ id: UsdUzsSource; label: string; description: string }> = [
  {
    id: 'cbu',
    label: 'ЦБ РУз (официальный)',
    description: 'Официальный курс Центрального банка Республики Узбекистан (cbu.uz)',
  },
  {
    id: 'market',
    label: 'Рыночный (индикативный)',
    description: 'Индикативный ориентир по open.er-api.com',
  },
  {
    id: 'manual',
    label: 'Ручной ввод',
    description: 'Фиксируется вручную с сохранением последнего значения',
  },
];

/**
 * Рассчитывает ориентировочный кросс-курс 1 CNY -> UZS через CalcDecimal
 * без двоичного деления JavaScript.
 */
export function calculateCrossRateCnyToUzs(
  cnyPerUsd: number | null,
  uzsPerUsd: number | null
): number | null {
  if (
    cnyPerUsd === null ||
    uzsPerUsd === null ||
    !Number.isFinite(cnyPerUsd) ||
    !Number.isFinite(uzsPerUsd) ||
    cnyPerUsd <= 0 ||
    uzsPerUsd <= 0
  ) {
    return null;
  }

  return new CalcDecimal(uzsPerUsd).div(cnyPerUsd).toNumber();
}

export function CurrencyRatesView({
  rates,
  startupError,
  onClearStartupError,
  onSaveRates,
  onResetRates,
}: CurrencyRatesViewProps) {
  const [cnyInput, setCnyInput] = useState(rates.cnyPerUsd ? String(rates.cnyPerUsd) : '');
  const [selectedSource, setSelectedSource] = useState<UsdUzsSource>(rates.usdUzsSource);
  const [manualUzsInput, setManualUzsInput] = useState(
    rates.lastManualUsdUzs
      ? String(rates.lastManualUsdUzs)
      : rates.usdUzsSource === 'manual' && rates.uzsPerUsd
        ? String(rates.uzsPerUsd)
        : ''
  );

  const [isFetchingRemote, setIsFetchingRemote] = useState(false);
  const [remoteWarning, setRemoteWarning] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedFeedback, setSavedFeedback] = useState(false);

  // Live conversion test bench state
  const [sampleAmountRaw, setSampleAmountRaw] = useState('');
  const [sampleCurrency, setSampleCurrency] = useState<CurrencyCode>('CNY');

  const dexieFxCache = useLiveQuery(() => loadClientFxCache(), []);

  useEffect(() => {
    setCnyInput(rates.cnyPerUsd ? String(rates.cnyPerUsd) : '');
    setSelectedSource(rates.usdUzsSource);
    if (rates.lastManualUsdUzs) {
      setManualUzsInput(String(rates.lastManualUsdUzs));
    } else if (rates.usdUzsSource === 'manual' && rates.uzsPerUsd) {
      setManualUzsInput(String(rates.uzsPerUsd));
    } else if (rates.uzsPerUsd === null && rates.lastManualUsdUzs === null) {
      setManualUzsInput('');
    }
  }, [rates]);

  const parsedCny = parseDecimalInput(cnyInput);
  const parsedManualUzs = parseDecimalInput(manualUzsInput);

  const activeUzsForPreview =
    selectedSource === 'manual'
      ? parsedManualUzs && parsedManualUzs > 0
        ? parsedManualUzs
        : null
      : rates.usdUzsSource === selectedSource
        ? rates.uzsPerUsd
        : dexieFxCache?.[selectedSource]?.rate ?? null;

  const previewRates: ExchangeRates = {
    ...rates,
    cnyPerUsd: parsedCny && parsedCny > 0 ? parsedCny : null,
    uzsPerUsd: activeUzsForPreview,
  };

  const crossCnyToUzs = calculateCrossRateCnyToUzs(
    previewRates.cnyPerUsd,
    previewRates.uzsPerUsd
  );

  const sampleAmount = parseDecimalInput(sampleAmountRaw);

  async function loadRemoteRate(source: FxRemoteSource, forceRefresh: boolean) {
    setIsFetchingRemote(true);
    setError(null);
    setRemoteWarning(null);
    setSavedFeedback(false);
    onClearStartupError?.();

    const result = await fetchUsdUzsFromProxy(source, { forceRefresh });
    setIsFetchingRemote(false);

    const nowIso = new Date().toISOString();
    const nextCny = parsedCny && parsedCny > 0 ? parsedCny : rates.cnyPerUsd;

    if (!result.ok) {
      setError(result.error);
      onSaveRates({
        ...rates,
        cnyPerUsd: nextCny,
        cnyUsdUpdatedAt: nextCny !== rates.cnyPerUsd ? nowIso : rates.cnyUsdUpdatedAt,
        uzsPerUsd: null,
        usdUzsSource: source,
        usdUzsFetchedAt: null,
        usdUzsSourceDate: null,
        usdUzsIsStale: false,
        updatedAt: nowIso,
      });
      return;
    }

    if (result.data.stale && result.data.warning) {
      setRemoteWarning(result.data.warning);
    }

    onSaveRates({
      ...rates,
      cnyPerUsd: nextCny,
      cnyUsdUpdatedAt: nextCny !== rates.cnyPerUsd ? nowIso : rates.cnyUsdUpdatedAt,
      uzsPerUsd: result.data.rate,
      usdUzsSource: source,
      usdUzsFetchedAt: result.data.fetchedAt,
      usdUzsSourceDate: result.data.sourceDate,
      usdUzsIsStale: result.data.stale,
      updatedAt: nowIso,
    });
  }

  function handleSelectSource(source: UsdUzsSource) {
    setError(null);
    setRemoteWarning(null);
    setSavedFeedback(false);
    onClearStartupError?.();
    setSelectedSource(source);

    if (source === 'manual') {
      const remembered = parsedManualUzs && parsedManualUzs > 0 ? parsedManualUzs : rates.lastManualUsdUzs;
      const nowIso = new Date().toISOString();
      onSaveRates({
        ...rates,
        uzsPerUsd: remembered ?? null,
        usdUzsSource: 'manual',
        usdUzsFetchedAt: remembered ? nowIso : null,
        usdUzsSourceDate: null,
        usdUzsIsStale: false,
        lastManualUsdUzs: remembered ?? null,
        updatedAt: nowIso,
      });
      return;
    }

    void loadRemoteRate(source, false);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSavedFeedback(false);
    onClearStartupError?.();

    if (cnyInput.trim() !== '' && (!parsedCny || parsedCny <= 0)) {
      setError('Курс USD → CNY должен быть положительным числом.');
      return;
    }

    if (selectedSource === 'manual' && manualUzsInput.trim() !== '' && (!parsedManualUzs || parsedManualUzs <= 0)) {
      setError('Курс USD → UZS должен быть положительным числом.');
      return;
    }

    if (selectedSource === 'manual' && cnyInput.trim() === '' && manualUzsInput.trim() === '') {
      setError('Введите хотя бы один курс валюты для сохранения.');
      return;
    }

    const nowIso = new Date().toISOString();
    const nextCny = parsedCny && parsedCny > 0 ? parsedCny : null;
    const cnyChanged = nextCny !== rates.cnyPerUsd;

    if (selectedSource === 'manual') {
      const nextUzs = parsedManualUzs && parsedManualUzs > 0 ? parsedManualUzs : null;
      const uzsChanged = nextUzs !== rates.uzsPerUsd || rates.usdUzsSource !== 'manual';

      onSaveRates({
        ...rates,
        cnyPerUsd: nextCny,
        cnyUsdUpdatedAt: nextCny === null ? null : cnyChanged ? nowIso : rates.cnyUsdUpdatedAt ?? nowIso,
        uzsPerUsd: nextUzs,
        usdUzsSource: 'manual',
        usdUzsFetchedAt: nextUzs === null ? null : uzsChanged ? nowIso : rates.usdUzsFetchedAt ?? nowIso,
        usdUzsSourceDate: null,
        usdUzsIsStale: false,
        lastManualUsdUzs: nextUzs,
        updatedAt: nowIso,
      });
      setSavedFeedback(true);
      return;
    }

    onSaveRates({
      ...rates,
      cnyPerUsd: nextCny,
      cnyUsdUpdatedAt: nextCny === null ? null : cnyChanged ? nowIso : rates.cnyUsdUpdatedAt ?? nowIso,
      updatedAt: nowIso,
    });
    setSavedFeedback(true);
  }

  function handleReset() {
    setError(null);
    setRemoteWarning(null);
    setSavedFeedback(false);
    onClearStartupError?.();
    setCnyInput('');
    setManualUzsInput('');
    setSelectedSource('manual');
    onResetRates();
  }

  const activeSourceMeta = SOURCE_OPTIONS.find((item) => item.id === selectedSource);
  const displayedError = error ?? startupError ?? null;

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="space-y-1 sm:space-y-1.5">
        <h2 className="text-lg sm:text-2xl md:text-[26px] font-semibold tracking-tight text-[#F2F0EB]">
          Валютные курсы (CNY · USD · UZS)
        </h2>
        <p className="hidden sm:block text-sm text-[#929292] max-w-2xl">
          Курс CNY/USD задаётся вручную. Для USD/UZS можно выбрать официальный курс ЦБ РУз,
          индикативный рыночный курс или ручной ввод с независимыми метками времени.
        </p>
      </div>

      <form
        onSubmit={handleSubmit}
        className="cc-card p-4 sm:p-6 space-y-6"
      >
        {/* Block 1: CNY / USD (always manual) */}
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="rate-usd-cny" className="text-sm font-semibold text-[#F2F0EB]">
              Курс CNY / USD (ручной ввод)
            </label>
            <span className="text-xs text-[#929292]">
              Обновлено: {formatDateTimeRu(rates.cnyUsdUpdatedAt)}
            </span>
          </div>

          <input
            id="rate-usd-cny"
            type="text"
            inputMode="decimal"
            value={cnyInput}
            onChange={(e) => {
              setCnyInput(e.target.value);
              setSavedFeedback(false);
            }}
            placeholder="Например, 7.25"
            className="cc-input text-base font-mono tabular-nums"
          />
          <p className="text-xs text-[#929292]">
            Сколько юаней за 1 доллар (формула: USD = CNY ÷ курс).
          </p>
        </div>

        <hr className="border-[#27272B]" />

        {/* Block 2: USD / UZS (3 distinct modes) */}
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-sm font-semibold text-[#F2F0EB]">Источник курса USD / UZS</span>
            <span className="text-xs text-[#929292]">
              Получен: {formatDateTimeRu(rates.usdUzsFetchedAt)}
              {rates.usdUzsSourceDate ? ` · дата источника: ${rates.usdUzsSourceDate}` : ''}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-1.5 p-1 bg-[#121214] border border-[#27272B] rounded-xl">
            {SOURCE_OPTIONS.map((option) => {
              const isSelected = selectedSource === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => handleSelectSource(option.id)}
                  disabled={isFetchingRemote}
                  className={`min-h-[44px] px-3 py-2 text-xs sm:text-sm font-medium rounded-lg transition-colors text-center ${
                    isSelected
                      ? 'bg-[#222225] text-[#F2F0EB] font-semibold border border-[#B89A62]/40'
                      : 'text-[#929292] hover:text-[#F2F0EB] border border-transparent'
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </div>

          {activeSourceMeta && (
            <p className="text-xs text-[#929292]">{activeSourceMeta.description}</p>
          )}

          {selectedSource === 'market' && (
            <div
              role="note"
              className="cc-alert-warning px-3.5 py-2.5 text-xs leading-relaxed"
            >
              <strong className="text-[#F2F0EB]">Индикативный курс:</strong>{' '}
              {MARKET_INDICATIVE_DISCLAIMER}
            </div>
          )}

          {selectedSource === 'manual' ? (
            <div>
              <label htmlFor="rate-usd-uzs" className="block text-xs font-medium text-[#B5B3AE] mb-1.5">
                Курс 1 USD = X UZS
              </label>
              <input
                id="rate-usd-uzs"
                type="text"
                inputMode="decimal"
                value={manualUzsInput}
                onChange={(e) => {
                  setManualUzsInput(e.target.value);
                  setSavedFeedback(false);
                }}
                placeholder="Например, 12850"
                className="cc-input text-base font-mono tabular-nums"
              />
            </div>
          ) : (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border border-[#2E2E33] rounded-xl px-5 py-4 bg-[#121214]">
              <div className="space-y-1">
                <div className="text-xs text-[#929292]">
                  {selectedSource === 'cbu'
                    ? 'Официальный курс ЦБ РУз (USD → UZS)'
                    : 'Рыночный индикативный курс (USD → UZS)'}
                </div>
                <div className="text-2xl font-mono font-semibold tabular-nums text-[#B89A62]">
                  {rates.usdUzsSource === selectedSource && rates.uzsPerUsd
                    ? `${formatRateNumber(rates.uzsPerUsd, 2)} UZS`
                    : '—'}
                </div>
              </div>

              <button
                type="button"
                onClick={() => void loadRemoteRate(selectedSource, true)}
                disabled={isFetchingRemote}
                className="cc-btn-secondary w-full sm:w-auto"
              >
                <RefreshCw className={`w-4 h-4 text-[#B89A62] ${isFetchingRemote ? 'animate-spin' : ''}`} />
                <span>{isFetchingRemote ? 'Обновление...' : 'Обновить курс'}</span>
              </button>
            </div>
          )}

          {(rates.usdUzsIsStale || remoteWarning) && (
            <div
              role="alert"
              className="flex items-start gap-2.5 cc-alert-warning px-3.5 py-2.5 text-xs"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#C99D55]" />
              <span>
                {remoteWarning ||
                  'Используется сохранённый кэшированный курс (устаревшие данные). Проверьте подключение к сети или обновите курс вручную.'}
              </span>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-4 py-3.5 border-y border-[#27272B] text-xs text-[#929292]">
          <div>
            Расчётный кросс-курс 1 CNY ={' '}
            <strong className="font-mono tabular-nums text-[#F2F0EB]">
              {crossCnyToUzs !== null ? `${formatRateNumber(crossCnyToUzs, 2)} UZS` : '—'}
            </strong>
          </div>
          <div>
            Последний ручной USD/UZS:{' '}
            <span className="font-mono tabular-nums text-[#D6D3CD]">
              {rates.lastManualUsdUzs ? `${formatRateNumber(rates.lastManualUsdUzs, 2)} UZS` : '—'}
            </span>
          </div>
        </div>

        {displayedError && (
          <p role="alert" className="text-sm text-[#E08A8A] font-medium">
            {displayedError}
          </p>
        )}

        {savedFeedback && (
          <div className="inline-flex items-center gap-2 text-sm font-medium text-[#6FA67E]">
            <Check className="w-4 h-4" />
            <span>Курсы сохранены локально</span>
          </div>
        )}

        <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3">
          <button
            type="button"
            onClick={handleReset}
            className="cc-btn-secondary w-full sm:w-auto"
          >
            <RotateCcw className="w-4 h-4 text-[#B5B3AE]" />
            <span>Сбросить курсы</span>
          </button>

          <button
            type="submit"
            className="cc-btn-primary px-6 w-full sm:w-auto"
          >
            <span>Сохранить курсы</span>
          </button>
        </div>
      </form>

      {/* Conversion Verification Block */}
      <section className="cc-card p-4 sm:p-6 space-y-4">
        <h3 className="text-base font-semibold text-[#F2F0EB]">Проверка пересчёта валют</h3>

        <div className="flex flex-col sm:flex-row gap-3">
          <input
            type="text"
            inputMode="decimal"
            value={sampleAmountRaw}
            onChange={(e) => setSampleAmountRaw(e.target.value)}
            placeholder="Введите сумму для проверки"
            aria-label="Сумма для проверки конвертации"
            className="cc-input w-full sm:flex-1 text-base font-mono tabular-nums"
          />

          <div className="grid grid-cols-3 sm:flex items-center gap-1 p-1 bg-[#121214] border border-[#27272B] rounded-lg shrink-0">
            {CURRENCIES.map((code) => (
              <button
                key={code}
                type="button"
                onClick={() => setSampleCurrency(code)}
                className={`min-h-[40px] px-4 py-1.5 text-xs font-mono font-semibold rounded-md transition-colors whitespace-nowrap ${
                  sampleCurrency === code
                    ? 'bg-[#B89A62] text-[#0B0B0C]'
                    : 'text-[#929292] hover:text-[#F2F0EB]'
                }`}
              >
                {code}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2">
          {CURRENCIES.map((target) => {
            const converted =
              sampleAmount !== null
                ? convertAmount(sampleAmount, sampleCurrency, target, previewRates)
                : null;

            return (
              <div key={target} className="bg-[#121214] border border-[#27272B] rounded-xl p-4">
                <div className="text-xs font-mono text-[#929292]">{target}</div>
                <div className="mt-1.5 text-xl font-mono font-semibold tabular-nums text-[#F2F0EB]">
                  {formatCurrencyValue(converted, target)}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
