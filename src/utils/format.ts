import { CalcDecimal, roundForDisplay } from '../core/calculator';
import type { CurrencyCode, ExchangeRates } from '../types/cargo';

const currencyFormatters: Record<CurrencyCode, Intl.NumberFormat> = {
  CNY: new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }),
  USD: new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }),
  UZS: new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }),
};

const currencySymbols: Record<CurrencyCode, string> = {
  CNY: '¥',
  USD: '$',
  UZS: 'сум',
};

export function parseDecimalInput(raw: string): number | null {
  const normalized = raw.trim().replace(/\s+/g, '').replace(',', '.');
  if (!normalized) {
    return null;
  }
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return null;
  }
  return parsed;
}

export function formatCurrencyValue(value: number | null, currency: CurrencyCode): string {
  if (value === null || !Number.isFinite(value)) {
    return '—';
  }
  const rounded = roundForDisplay(new CalcDecimal(value), currency).toNumber();
  const formatted = currencyFormatters[currency].format(rounded);
  return currency === 'UZS'
    ? `${formatted} ${currencySymbols[currency]}`
    : `${currencySymbols[currency]} ${formatted}`;
}

export function formatCbm(value: number | null, fractionDigits = 6): string {
  if (value === null || !Number.isFinite(value)) {
    return '—';
  }
  const rounded = new CalcDecimal(value)
    .toDecimalPlaces(fractionDigits, CalcDecimal.ROUND_HALF_UP)
    .toNumber();
  return `${new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(rounded)} м³`;
}

export function formatRateNumber(value: number | null, maxDecimals = 4): string {
  if (value === null || !Number.isFinite(value)) {
    return '—';
  }
  return new Intl.NumberFormat('ru-RU', {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxDecimals,
  }).format(value);
}

export function formatDateTimeRu(iso: string | null): string {
  if (!iso) {
    return 'Не задано';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return 'Не задано';
  }
  return new Intl.DateTimeFormat('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

export function convertAmount(
  amount: number,
  from: CurrencyCode,
  to: CurrencyCode,
  rates: ExchangeRates
): number | null {
  if (!Number.isFinite(amount) || amount < 0) {
    return null;
  }
  if (from === to) {
    return amount;
  }

  const { cnyPerUsd, uzsPerUsd } = rates;
  const dAmount = new CalcDecimal(amount);

  let amountInUsd: InstanceType<typeof CalcDecimal> | null = null;
  if (from === 'USD') {
    amountInUsd = dAmount;
  } else if (from === 'CNY') {
    if (!cnyPerUsd || cnyPerUsd <= 0) {
      return null;
    }
    amountInUsd = dAmount.div(cnyPerUsd);
  } else if (from === 'UZS') {
    if (!uzsPerUsd || uzsPerUsd <= 0) {
      return null;
    }
    amountInUsd = dAmount.div(uzsPerUsd);
  }

  if (amountInUsd === null) {
    return null;
  }

  if (to === 'USD') {
    return amountInUsd.toNumber();
  }
  if (to === 'CNY') {
    if (!cnyPerUsd || cnyPerUsd <= 0) {
      return null;
    }
    return amountInUsd.mul(cnyPerUsd).toNumber();
  }
  if (to === 'UZS') {
    if (!uzsPerUsd || uzsPerUsd <= 0) {
      return null;
    }
    return amountInUsd.mul(uzsPerUsd).toNumber();
  }

  return null;
}
