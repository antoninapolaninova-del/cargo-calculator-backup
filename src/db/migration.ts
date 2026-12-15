import type {
  CbmPackageEntry,
  ExchangeRates,
  SavedCalculationRecord,
  UsdUzsSource,
  WorkspaceState,
} from '../types/cargo';
import {
  cargoDb,
  DEFAULT_LOCAL_USER_ID,
  type CargoDatabase,
  type DbCbmDraftItem,
  type DbFxCache,
  type FxSourceKey,
} from './cargoDb';

export const LEGACY_WORKSPACE_STORAGE_KEY = 'cargo_calculator_workspace_v1';
export const LEGACY_FX_CACHE_STORAGE_KEY = 'cargo_calculator_fx_cache_v1';

export interface LegacyStorageLike {
  getItem: (key: string) => string | null;
  removeItem: (key: string) => void;
}

export const defaultExchangeRates: ExchangeRates = {
  cnyPerUsd: null,
  cnyUsdUpdatedAt: null,
  uzsPerUsd: null,
  usdUzsSource: 'manual',
  usdUzsFetchedAt: null,
  usdUzsSourceDate: null,
  usdUzsIsStale: false,
  lastManualUsdUzs: null,
  updatedAt: null,
};

export interface MigrationResult {
  status: 'already_migrated' | 'no_legacy_data' | 'migrated' | 'verification_failed';
  migratedCbmCount: number;
  migratedArchiveCount: number;
  migratedFxSources: FxSourceKey[];
  legacyCleared: boolean;
  error?: string;
}

function normalizeSource(raw: unknown): UsdUzsSource {
  if (raw === 'cbu' || raw === 'market' || raw === 'manual') {
    return raw;
  }
  return 'manual';
}

function parseLegacyWorkspace(raw: string | null): WorkspaceState | null {
  if (!raw) {
    return null;
  }
  try {
    const parsedRaw: unknown = JSON.parse(raw);
    if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
      return null;
    }
    const parsed = parsedRaw as Partial<WorkspaceState>;
    const rawRates = parsed.rates as Partial<ExchangeRates> | undefined;

    const cnyPerUsd =
      typeof rawRates?.cnyPerUsd === 'number' && rawRates.cnyPerUsd > 0 ? rawRates.cnyPerUsd : null;
    const uzsPerUsd =
      typeof rawRates?.uzsPerUsd === 'number' && rawRates.uzsPerUsd > 0 ? rawRates.uzsPerUsd : null;
    const usdUzsSource = normalizeSource(rawRates?.usdUzsSource);
    const updatedAt = typeof rawRates?.updatedAt === 'string' ? rawRates.updatedAt : null;

    const lastManualUsdUzs =
      typeof rawRates?.lastManualUsdUzs === 'number' && rawRates.lastManualUsdUzs > 0
        ? rawRates.lastManualUsdUzs
        : usdUzsSource === 'manual'
          ? uzsPerUsd
          : null;

    const rates: ExchangeRates = {
      cnyPerUsd,
      cnyUsdUpdatedAt:
        typeof rawRates?.cnyUsdUpdatedAt === 'string'
          ? rawRates.cnyUsdUpdatedAt
          : cnyPerUsd !== null
            ? updatedAt
            : null,
      uzsPerUsd,
      usdUzsSource,
      usdUzsFetchedAt:
        typeof rawRates?.usdUzsFetchedAt === 'string'
          ? rawRates.usdUzsFetchedAt
          : uzsPerUsd !== null
            ? updatedAt
            : null,
      usdUzsSourceDate:
        typeof rawRates?.usdUzsSourceDate === 'string' ? rawRates.usdUzsSourceDate : null,
      usdUzsIsStale: Boolean(rawRates?.usdUzsIsStale),
      lastManualUsdUzs,
      updatedAt,
    };

    const cbmEntries: CbmPackageEntry[] = Array.isArray(parsed.cbmEntries) ? parsed.cbmEntries : [];
    const archive: SavedCalculationRecord[] = Array.isArray(parsed.archive) ? parsed.archive : [];

    return { rates, cbmEntries, archive };
  } catch {
    return null;
  }
}

interface ParsedLegacyFxResult {
  entries: DbFxCache[];
  invalidJson: boolean;
}

function parseLegacyFxCache(raw: string | null): ParsedLegacyFxResult {
  if (!raw) {
    return { entries: [], invalidJson: false };
  }
  try {
    const parsedRaw: unknown = JSON.parse(raw);
    if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
      return { entries: [], invalidJson: true };
    }
    const parsed = parsedRaw as Record<string, unknown>;
    const result: DbFxCache[] = [];

    for (const source of ['cbu', 'market'] as const) {
      const entry = parsed[source];
      if (!entry || typeof entry !== 'object') {
        continue;
      }
      const obj = entry as Record<string, unknown>;
      if (
        obj.source === source &&
        typeof obj.rate === 'number' &&
        Number.isFinite(obj.rate) &&
        obj.rate > 0 &&
        typeof obj.fetchedAt === 'string' &&
        typeof obj.sourceDate === 'string'
      ) {
        result.push({
          source,
          indicative: source === 'market',
          pair: 'USD/UZS',
          rate: obj.rate,
          source_date: obj.sourceDate,
          fetched_at: obj.fetchedAt,
          stale: false,
          disclaimer: typeof obj.disclaimer === 'string' ? obj.disclaimer : undefined,
        });
      }
    }

    return { entries: result, invalidJson: false };
  } catch {
    return { entries: [], invalidJson: true };
  }
}

function getDefaultLegacyStorage(): LegacyStorageLike | null {
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  return null;
}

/**
 * Безопасная одноразовая миграция localStorage -> Dexie (IndexedDB).
 * Старые ключи localStorage удаляются ТОЛЬКО после коммита транзакции
 * и независимой проверки фактически записанных данных в Dexie.
 */
export async function migrateLegacyLocalStorageToDexie(
  options: {
    db?: CargoDatabase;
    storage?: LegacyStorageLike | null;
  } = {}
): Promise<MigrationResult> {
  const db = options.db ?? cargoDb;
  const storage = options.storage !== undefined ? options.storage : getDefaultLegacyStorage();

  const existingMarker = await db.workspace_settings.get('migration_v1');
  if (existingMarker) {
    return {
      status: 'already_migrated',
      migratedCbmCount: 0,
      migratedArchiveCount: 0,
      migratedFxSources: [],
      legacyCleared: false,
    };
  }

  if (!storage) {
    return {
      status: 'no_legacy_data',
      migratedCbmCount: 0,
      migratedArchiveCount: 0,
      migratedFxSources: [],
      legacyCleared: false,
    };
  }

  const rawWorkspace = storage.getItem(LEGACY_WORKSPACE_STORAGE_KEY);
  const rawFxCache = storage.getItem(LEGACY_FX_CACHE_STORAGE_KEY);

  if (!rawWorkspace && !rawFxCache) {
    return {
      status: 'no_legacy_data',
      migratedCbmCount: 0,
      migratedArchiveCount: 0,
      migratedFxSources: [],
      legacyCleared: false,
    };
  }

  const parsedWorkspace = parseLegacyWorkspace(rawWorkspace);
  if (rawWorkspace !== null && parsedWorkspace === null) {
    return {
      status: 'verification_failed',
      migratedCbmCount: 0,
      migratedArchiveCount: 0,
      migratedFxSources: [],
      legacyCleared: false,
      error:
        'Повреждённый JSON в ключе рабочих данных localStorage — миграция остановлена, исходные данные сохранены.',
    };
  }

  const parsedFxResult = parseLegacyFxCache(rawFxCache);
  if (rawFxCache !== null && parsedFxResult.invalidJson) {
    return {
      status: 'verification_failed',
      migratedCbmCount: 0,
      migratedArchiveCount: 0,
      migratedFxSources: [],
      legacyCleared: false,
      error:
        'Повреждённый JSON в кэше курсов localStorage — миграция остановлена, исходные данные сохранены.',
    };
  }

  const parsedFxEntries = parsedFxResult.entries;
  const nowIso = new Date().toISOString();

  let wroteRates = false;
  let wroteArchive = false;
  const writtenFxSources = new Set<FxSourceKey>();

  try {
    await db.transaction(
      'rw',
      [db.workspace_settings, db.cbm_draft_items, db.fx_cache],
      async () => {
        if (parsedWorkspace) {
          const currentRates = await db.workspace_settings.get('exchange_rates');
          if (!currentRates) {
            await db.workspace_settings.put({
              key: 'exchange_rates',
              value: parsedWorkspace.rates,
              updated_at: nowIso,
            });
            wroteRates = true;
          }

          if (parsedWorkspace.cbmEntries.length > 0) {
            const activeUserRow = await db.workspace_settings.get('active_user_id');
            const migrationUserId =
              activeUserRow && activeUserRow.key === 'active_user_id' && activeUserRow.value.trim()
                ? activeUserRow.value.trim()
                : DEFAULT_LOCAL_USER_ID;

            const cbmRows: DbCbmDraftItem[] = parsedWorkspace.cbmEntries.map((entry) => {
              const resolvedUserId =
                typeof entry.userId === 'string' && entry.userId.trim() !== ''
                  ? entry.userId.trim()
                  : migrationUserId;
              return {
                ...entry,
                userId: resolvedUserId,
                user_id: resolvedUserId,
              };
            });
            await db.cbm_draft_items.bulkPut(cbmRows);
          }

          if (parsedWorkspace.archive.length > 0) {
            const currentArchive = await db.workspace_settings.get('archive_records');
            if (!currentArchive) {
              await db.workspace_settings.put({
                key: 'archive_records',
                value: parsedWorkspace.archive,
                updated_at: nowIso,
              });
              wroteArchive = true;
            }
          }
        }

        for (const fx of parsedFxEntries) {
          const existingFx = await db.fx_cache.get(fx.source);
          if (!existingFx) {
            await db.fx_cache.put(fx);
            writtenFxSources.add(fx.source);
          }
        }
      }
    );

    // Независимая проверка целостности перенесённых данных ДО очистки localStorage
    if (parsedWorkspace) {
      const savedRates = await db.workspace_settings.get('exchange_rates');
      if (!savedRates || savedRates.key !== 'exchange_rates') {
        throw new Error('Проверка миграции: не найдены перенесённые курсы валют в Dexie');
      }
      if (
        wroteRates &&
        (savedRates.value.cnyPerUsd !== parsedWorkspace.rates.cnyPerUsd ||
          savedRates.value.uzsPerUsd !== parsedWorkspace.rates.uzsPerUsd ||
          savedRates.value.usdUzsSource !== parsedWorkspace.rates.usdUzsSource)
      ) {
        throw new Error('Проверка миграции: расхождение значений курсов после переноса в Dexie');
      }

      for (const entry of parsedWorkspace.cbmEntries) {
        const stored = await db.cbm_draft_items.get(entry.id);
        if (!stored) {
          throw new Error(`Проверка миграции: отсутствует CBM-позиция ${entry.id}`);
        }
      }

      if (wroteArchive && parsedWorkspace.archive.length > 0) {
        const savedArchive = await db.workspace_settings.get('archive_records');
        if (
          !savedArchive ||
          savedArchive.key !== 'archive_records' ||
          savedArchive.value.length < parsedWorkspace.archive.length
        ) {
          throw new Error('Проверка миграции: неполный перенос архива в Dexie');
        }
      }
    }

    for (const fx of parsedFxEntries) {
      const storedFx = await db.fx_cache.get(fx.source);
      if (!storedFx || (writtenFxSources.has(fx.source) && storedFx.rate !== fx.rate)) {
        throw new Error(`Проверка миграции: не перенесён кэш FX для источника ${fx.source}`);
      }
    }

    // Фиксируем успешную миграцию и только затем очищаем старые ключи localStorage
    await db.workspace_settings.put({
      key: 'migration_v1',
      value: { completedAt: nowIso, source: 'localStorage' },
      updated_at: nowIso,
    });

    if (rawWorkspace !== null) {
      storage.removeItem(LEGACY_WORKSPACE_STORAGE_KEY);
    }
    if (rawFxCache !== null) {
      storage.removeItem(LEGACY_FX_CACHE_STORAGE_KEY);
    }

    return {
      status: 'migrated',
      migratedCbmCount: parsedWorkspace?.cbmEntries.length ?? 0,
      migratedArchiveCount: parsedWorkspace?.archive.length ?? 0,
      migratedFxSources: parsedFxEntries.map((f) => f.source),
      legacyCleared: true,
    };
  } catch (err) {
    return {
      status: 'verification_failed',
      migratedCbmCount: 0,
      migratedArchiveCount: 0,
      migratedFxSources: [],
      legacyCleared: false,
      error: err instanceof Error ? err.message : 'Ошибка миграции данных в IndexedDB',
    };
  }
}
