export type CurrencyCode = 'CNY' | 'USD' | 'UZS';

export type UsdUzsSource = 'cbu' | 'market' | 'manual';

export type WorkspaceTab = 'calculator' | 'catalog' | 'cbm' | 'rates' | 'archive' | 'backup';

export interface CatalogProductPrefill {
  key: string;
  name: string;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  unitsPerBox: number | null;
}

export interface ExchangeRates {
  cnyPerUsd: number | null;
  cnyUsdUpdatedAt: string | null;
  uzsPerUsd: number | null;
  usdUzsSource: UsdUzsSource;
  usdUzsFetchedAt: string | null;
  usdUzsSourceDate: string | null;
  usdUzsIsStale: boolean;
  lastManualUsdUzs: number | null;
  /** Общее время последнего изменения для обратной совместимости */
  updatedAt: string | null;
}

export interface CbmPackageEntry {
  id: string;
  userId?: string;
  name: string;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  boxCount: number;
  unitsPerBox: number | null;
  createdAt: string;
}

export interface SavedCalculationRecord {
  id: string;
  title: string;
  status?: 'saved' | 'draft';
  createdAt: string;
  updatedAt: string;
  totalCbm: number;
  baseCurrency: CurrencyCode;
  totalAmountUsd: number | null;
  totalAmountUzs: number | null;
}

export interface WorkspaceState {
  userId?: string;
  rates: ExchangeRates;
  cbmEntries: CbmPackageEntry[];
  archive: SavedCalculationRecord[];
  migrationWarning?: string | null;
}
