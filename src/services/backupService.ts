import { z } from 'zod';
import { CalcDecimal } from '../core/calculator';
import {
  currencyCodeSchema,
  shipmentStatusSchema,
  usdUzsSourceSchema,
  userIdSchema,
} from '../core/validation';
import {
  cargoDb,
  DEFAULT_LOCAL_PROFILE_EMAIL,
  type CargoDatabase,
  type DbCategory,
  type DbCbmDraftItem,
  type DbFxCache,
  type DbProduct,
  type DbProfile,
  type DbShipment,
  type DbShipmentExpense,
  type DbShipmentItem,
  type DbShipmentRevision,
  type DbSupplier,
  type ShipmentEditorDraftRecord,
} from '../db/cargoDb';
import type { ExchangeRates } from '../types/cargo';
import { triggerBrowserFileDownload } from './excelExport';

export const BACKUP_FORMAT_NAME = 'cargo-calculator-backup' as const;
export const BACKUP_SCHEMA_VERSION = 1 as const;

const decimalStringSchema = z.string().refine((val) => {
  if (val.trim() === '') return false;
  try {
    const d = new CalcDecimal(val);
    return d.isFinite();
  } catch {
    return false;
  }
}, 'Некорректное десятичное значение');

const dbProfileSchema: z.ZodType<DbProfile> = z.object({
  id: userIdSchema,
  email: z.string().min(1),
  full_name: z.string().nullable(),
  plan_tier: z.enum(['free', 'pro']),
  last_manual_cny_usd: z.number().finite().positive().nullable(),
  last_manual_usd_uzs: z.number().finite().positive().nullable(),
  default_usd_uzs_source: usdUzsSourceSchema,
  version: z.number().int().min(1),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
});

const dbCategorySchema: z.ZodType<DbCategory> = z.object({
  id: z.string().min(1),
  user_id: userIdSchema,
  name: z.string().trim().min(1),
  version: z.number().int().min(1),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
  deleted_at: z.string().nullable(),
});

const dbSupplierSchema: z.ZodType<DbSupplier> = z.object({
  id: z.string().min(1),
  user_id: userIdSchema,
  name: z.string().trim().min(1),
  contact_info: z.string(),
  notes: z.string(),
  version: z.number().int().min(1),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
  deleted_at: z.string().nullable(),
});

const dbProductSchema: z.ZodType<DbProduct> = z.object({
  id: z.string().min(1),
  user_id: userIdSchema,
  name: z.string().trim().min(1),
  category_id: z.string().nullable(),
  category_name_cache: z.string().nullable(),
  default_supplier_id: z.string().nullable(),
  default_units_per_box: z.number().int().min(0),
  default_box_cbm: decimalStringSchema,
  default_price_cny: decimalStringSchema.nullable(),
  default_price_currency: currencyCodeSchema.optional(),
  default_price_value: decimalStringSchema.nullable().optional(),
  default_length_cm: z.number().finite().positive().nullable().optional(),
  default_width_cm: z.number().finite().positive().nullable().optional(),
  default_height_cm: z.number().finite().positive().nullable().optional(),
  default_sku: z.string().nullable().optional(),
  default_weight_kg: decimalStringSchema.nullable().optional(),
  notes: z.string().optional(),
  version: z.number().int().min(1),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
  deleted_at: z.string().nullable(),
});

const dbShipmentSchema: z.ZodType<DbShipment> = z.object({
  id: z.string().min(1),
  user_id: userIdSchema,
  title: z.string(),
  shipment_date: z.string().nullable(),
  status: shipmentStatusSchema,
  cargo_rate_per_cbm: decimalStringSchema,
  cny_usd_rate: decimalStringSchema.nullable(),
  cny_usd_updated_at: z.string().nullable(),
  usd_uzs_rate: decimalStringSchema.nullable(),
  usd_uzs_source: usdUzsSourceSchema,
  usd_uzs_fetched_at: z.string().nullable(),
  total_cbm: decimalStringSchema,
  total_cost_usd: decimalStringSchema,
  total_cost_uzs: decimalStringSchema,
  notes: z.string(),
  version: z.number().int().min(1),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
  deleted_at: z.string().nullable(),
});

const dbShipmentItemSchema: z.ZodType<DbShipmentItem> = z.object({
  id: z.string().min(1),
  user_id: userIdSchema,
  shipment_id: z.string().min(1),
  product_id: z.string().nullable(),
  supplier_id: z.string().nullable(),
  product_name: z.string(),
  category_name: z.string().nullable(),
  supplier_name: z.string().nullable(),
  boxes_count: z.number().int().min(0),
  units_per_box: z.number().int().min(0),
  box_cbm: decimalStringSchema,
  unit_price_cny: decimalStringSchema,
  sort_order: z.number().int().min(0).optional(),
  box_length_cm: z.number().finite().positive().nullable().optional(),
  box_width_cm: z.number().finite().positive().nullable().optional(),
  box_height_cm: z.number().finite().positive().nullable().optional(),
  input_price_currency: currencyCodeSchema.optional(),
  input_price_value: decimalStringSchema.nullable().optional(),
  sku: z.string().nullable().optional(),
  weight_kg: decimalStringSchema.nullable().optional(),
  version: z.number().int().min(1),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
  deleted_at: z.string().nullable(),
});

const dbShipmentExpenseSchema: z.ZodType<DbShipmentExpense> = z.object({
  id: z.string().min(1),
  user_id: userIdSchema,
  shipment_id: z.string().min(1),
  title: z.string(),
  amount: decimalStringSchema,
  currency: currencyCodeSchema,
  applied_rate: decimalStringSchema,
  amount_usd: decimalStringSchema,
  sort_order: z.number().int().min(0).optional(),
  version: z.number().int().min(1),
  created_at: z.string().min(1),
  updated_at: z.string().min(1),
  deleted_at: z.string().nullable(),
});

const dbShipmentRevisionSchema: z.ZodType<DbShipmentRevision> = z.object({
  id: z.string().min(1),
  user_id: userIdSchema,
  shipment_id: z.string().min(1),
  revision_number: z.number().int().min(1),
  snapshot_json: z.string().refine((val) => {
    try {
      const parsed = JSON.parse(val);
      return typeof parsed === 'object' && parsed !== null;
    } catch {
      return false;
    }
  }, 'Некорректный JSON снимка ревизии'),
  created_at: z.string().min(1),
});

const dbCbmDraftItemSchema: z.ZodType<DbCbmDraftItem> = z.object({
  id: z.string().min(1),
  user_id: userIdSchema,
  userId: userIdSchema.optional(),
  name: z.string(),
  lengthCm: z.number().finite().nonnegative(),
  widthCm: z.number().finite().nonnegative(),
  heightCm: z.number().finite().nonnegative(),
  boxCount: z.number().int().nonnegative(),
  unitsPerBox: z.number().int().nonnegative().nullable(),
  createdAt: z.string().min(1),
});

const exchangeRatesSchema: z.ZodType<ExchangeRates> = z.object({
  cnyPerUsd: z.number().finite().positive().nullable(),
  cnyUsdUpdatedAt: z.string().nullable(),
  uzsPerUsd: z.number().finite().positive().nullable(),
  usdUzsSource: usdUzsSourceSchema,
  usdUzsFetchedAt: z.string().nullable(),
  usdUzsSourceDate: z.string().nullable(),
  usdUzsIsStale: z.boolean(),
  lastManualUsdUzs: z.number().finite().positive().nullable(),
  updatedAt: z.string().nullable(),
});

const dbFxCacheSchema: z.ZodType<DbFxCache> = z.object({
  source: z.enum(['cbu', 'market']),
  indicative: z.boolean(),
  pair: z.literal('USD/UZS'),
  rate: z.number().finite().positive(),
  source_date: z.string(),
  fetched_at: z.string().min(1),
  stale: z.boolean(),
  disclaimer: z.string().optional(),
  warning: z.string().optional(),
});

const shipmentEditorDraftRecordSchema: z.ZodType<ShipmentEditorDraftRecord> = z.object({
  userId: userIdSchema,
  shipmentId: z.string().nullable(),
  originalStatus: shipmentStatusSchema.nullable(),
  originalVersion: z.number().int().min(1).nullable(),
  title: z.string(),
  shipmentDate: z.string(),
  cargoRateRaw: z.string(),
  cnyUsdRateRaw: z.string(),
  cnyUsdUpdatedAt: z.string().nullable(),
  usdUzsRateRaw: z.string(),
  usdUzsSource: usdUzsSourceSchema,
  usdUzsFetchedAt: z.string().nullable(),
  usdUzsSourceDate: z.string().nullable(),
  notes: z.string(),
  items: z.array(
    z.object({
      id: z.string().min(1),
      productId: z.string().nullable(),
      supplierId: z.string().nullable(),
      productName: z.string(),
      categoryName: z.string().nullable(),
      supplierName: z.string().nullable(),
      boxesCountRaw: z.string(),
      unitsPerBoxRaw: z.string(),
      boxLengthRaw: z.string(),
      boxWidthRaw: z.string(),
      boxHeightRaw: z.string(),
      boxCbmRaw: z.string(),
      isManualCbmOverride: z.boolean(),
      priceCurrency: currencyCodeSchema,
      priceValueRaw: z.string(),
      sku: z.string().nullable().optional(),
      weight_kg: z.string().nullable().optional(),
    })
  ),
  expenses: z.array(
    z.object({
      id: z.string().min(1),
      title: z.string(),
      amountRaw: z.string(),
      currency: currencyCodeSchema,
    })
  ),
  savedAt: z.string().min(1),
});

export const cargoBackupSchema = z
  .object({
    format: z.literal(BACKUP_FORMAT_NAME),
    schemaVersion: z.literal(BACKUP_SCHEMA_VERSION),
    exportedAt: z.string().min(1),
    appVersion: z.string().min(1),
    userId: userIdSchema,
    data: z.object({
      profile: dbProfileSchema.nullable(),
      categories: z.array(dbCategorySchema),
      suppliers: z.array(dbSupplierSchema),
      products: z.array(dbProductSchema),
      shipments: z.array(dbShipmentSchema),
      shipmentItems: z.array(dbShipmentItemSchema),
      shipmentExpenses: z.array(dbShipmentExpenseSchema),
      shipmentRevisions: z.array(dbShipmentRevisionSchema),
      cbmDraftItems: z.array(dbCbmDraftItemSchema),
      exchangeRates: exchangeRatesSchema.nullable(),
      fxCache: z.array(dbFxCacheSchema),
      shipmentEditorDraft: shipmentEditorDraftRecordSchema.nullable(),
    }),
  })
  .superRefine((payload, ctx) => {
    const owner = payload.userId;

    if (payload.data.profile && payload.data.profile.id !== owner) {
      ctx.addIssue({
        code: 'custom',
        message: 'Идентификатор профиля в резервной копии не совпадает с userId.',
        path: ['data', 'profile', 'id'],
      });
    }

    const checkUserRows = (rows: Array<{ user_id: string }>, fieldName: string) => {
      for (let i = 0; i < rows.length; i++) {
        if (rows[i].user_id !== owner) {
          ctx.addIssue({
            code: 'custom',
            message: `Обнаружено смешивание user_id в разделе ${fieldName} (запись №${i + 1}).`,
            path: ['data', fieldName, i, 'user_id'],
          });
          break;
        }
      }
    };

    checkUserRows(payload.data.categories, 'categories');
    checkUserRows(payload.data.suppliers, 'suppliers');
    checkUserRows(payload.data.products, 'products');
    checkUserRows(payload.data.shipments, 'shipments');
    checkUserRows(payload.data.shipmentItems, 'shipmentItems');
    checkUserRows(payload.data.shipmentExpenses, 'shipmentExpenses');
    checkUserRows(payload.data.shipmentRevisions, 'shipmentRevisions');
    checkUserRows(payload.data.cbmDraftItems, 'cbmDraftItems');

    if (payload.data.shipmentEditorDraft && payload.data.shipmentEditorDraft.userId !== owner) {
      ctx.addIssue({
        code: 'custom',
        message: 'Черновик редактора в резервной копии принадлежит другому пользователю.',
        path: ['data', 'shipmentEditorDraft', 'userId'],
      });
    }
  });

export type CargoBackupPayload = z.infer<typeof cargoBackupSchema>;

export interface BackupSummary {
  exportedAt: string;
  schemaVersion: number;
  userId: string;
  profileEmail: string | null;
  categoriesCount: number;
  suppliersCount: number;
  productsCount: number;
  shipmentsCount: number;
  revisionsCount: number;
  cbmDraftCount: number;
}

export interface ValidatedBackupPreview {
  payload: CargoBackupPayload;
  summary: BackupSummary;
}

function buildSummaryFromPayload(payload: CargoBackupPayload): BackupSummary {
  return {
    exportedAt: payload.exportedAt,
    schemaVersion: payload.schemaVersion,
    userId: payload.userId,
    profileEmail: payload.data.profile?.email ?? null,
    categoriesCount: payload.data.categories.filter((c) => c.deleted_at === null).length,
    suppliersCount: payload.data.suppliers.filter((s) => s.deleted_at === null).length,
    productsCount: payload.data.products.filter((p) => p.deleted_at === null).length,
    shipmentsCount: payload.data.shipments.filter((s) => s.deleted_at === null).length,
    revisionsCount: payload.data.shipmentRevisions.length,
    cbmDraftCount: payload.data.cbmDraftItems.length,
  };
}

function formatBackupFileName(userId: string, exportedAtIso: string): string {
  const safeUser = userId.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 24) || 'user';
  const datePart = exportedAtIso.slice(0, 16).replace('T', '_').replace(/:/g, '-');
  return `cargo-backup-${safeUser}-${datePart}.json`;
}

/**
 * Экспортирует все пользовательские данные из Dexie в JSON без изменения исторических snapshots и без секретов.
 */
export async function exportUserBackupJson(
  userId: string,
  db: CargoDatabase = cargoDb
): Promise<{
  payload: CargoBackupPayload;
  summary: BackupSummary;
  jsonText: string;
  fileName: string;
}> {
  const validUserId = userIdSchema.parse(userId);
  const exportedAt = new Date().toISOString();

  const payload = await db.transaction(
    'r',
    [
      db.profiles,
      db.categories,
      db.suppliers,
      db.products,
      db.shipments,
      db.shipment_items,
      db.shipment_expenses,
      db.shipment_revisions,
      db.cbm_draft_items,
      db.fx_cache,
      db.workspace_settings,
    ],
    async (): Promise<CargoBackupPayload> => {
      const [
        profile,
        categories,
        suppliers,
        products,
        shipments,
        shipmentItems,
        shipmentExpenses,
        shipmentRevisions,
        cbmDraftItems,
        fxCache,
        ratesSetting,
        ratesByUserSetting,
        editorDraftSetting,
      ] = await Promise.all([
        db.profiles.get(validUserId),
        db.categories.where('user_id').equals(validUserId).toArray(),
        db.suppliers.where('user_id').equals(validUserId).toArray(),
        db.products.where('user_id').equals(validUserId).toArray(),
        db.shipments.where('user_id').equals(validUserId).toArray(),
        db.shipment_items.filter((row) => row.user_id === validUserId).toArray(),
        db.shipment_expenses.filter((row) => row.user_id === validUserId).toArray(),
        db.shipment_revisions.filter((row) => row.user_id === validUserId).toArray(),
        db.cbm_draft_items.where('user_id').equals(validUserId).toArray(),
        db.fx_cache.toArray(),
        db.workspace_settings.get('exchange_rates'),
        db.workspace_settings.get('exchange_rates_by_user'),
        db.workspace_settings.get('shipment_editor_draft'),
      ]);

      const perUserRates =
        ratesByUserSetting && ratesByUserSetting.key === 'exchange_rates_by_user'
          ? (ratesByUserSetting.value[validUserId] ?? null)
          : null;
      const exchangeRates =
        perUserRates ??
        (ratesSetting && ratesSetting.key === 'exchange_rates' ? ratesSetting.value : null);
      const shipmentEditorDraft =
        editorDraftSetting && editorDraftSetting.key === 'shipment_editor_draft'
          ? (editorDraftSetting.value[validUserId] ?? null)
          : null;

      return {
        format: BACKUP_FORMAT_NAME,
        schemaVersion: BACKUP_SCHEMA_VERSION,
        exportedAt,
        appVersion: '1.0',
        userId: validUserId,
        data: {
          profile: profile ?? null,
          categories,
          suppliers,
          products,
          shipments,
          shipmentItems,
          shipmentExpenses,
          shipmentRevisions,
          cbmDraftItems,
          exchangeRates,
          fxCache,
          shipmentEditorDraft,
        },
      };
    }
  );

  // Валидируем сформированный payload перед выдачей
  const validated = cargoBackupSchema.parse(payload);
  return {
    payload: validated,
    summary: buildSummaryFromPayload(validated),
    jsonText: JSON.stringify(validated, null, 2),
    fileName: formatBackupFileName(validUserId, exportedAt),
  };
}

export async function downloadUserBackupJson(
  userId: string,
  db: CargoDatabase = cargoDb
): Promise<{ fileName: string; summary: BackupSummary }> {
  const result = await exportUserBackupJson(userId, db);
  triggerBrowserFileDownload(result.jsonText, result.fileName, 'application/json;charset=utf-8');
  return { fileName: result.fileName, summary: result.summary };
}

/**
 * Полностью проверяет JSON-файл резервной копии через Zod и сверяет user_id до любого обращения к базе.
 */
export function parseAndValidateBackupJson(
  rawText: string,
  activeUserId: string
): ValidatedBackupPreview {
  const validUserId = userIdSchema.parse(activeUserId);

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('Файл повреждён или не является корректным JSON.');
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('Неверный формат файла: ожидался JSON-объект резервной копии.');
  }

  const candidate = parsed as Record<string, unknown>;
  if (candidate.format !== BACKUP_FORMAT_NAME) {
    throw new Error(
      'Несовместимый файл: это не резервная копия Cargo Calculator (format != cargo-calculator-backup).'
    );
  }

  if (candidate.schemaVersion !== BACKUP_SCHEMA_VERSION) {
    throw new Error(
      `Неподдерживаемая версия формата резервной копии: ${String(candidate.schemaVersion)}. Ожидалась версия ${BACKUP_SCHEMA_VERSION}.`
    );
  }

  const result = cargoBackupSchema.safeParse(parsed);
  if (!result.success) {
    const firstIssue = result.error.issues[0];
    const pathLabel = firstIssue?.path?.length ? ` (${firstIssue.path.join('.')})` : '';
    throw new Error(
      `Ошибка проверки данных резервной копии${pathLabel}: ${firstIssue?.message ?? 'неверная структура'}`
    );
  }

  if (result.data.userId !== validUserId) {
    throw new Error(
      `Резервная копия принадлежит пользователю "${result.data.userId}", а активный профиль — "${validUserId}". Восстановление отменено, чтобы не смешивать данные разных пользователей.`
    );
  }

  return {
    payload: result.data,
    summary: buildSummaryFromPayload(result.data),
  };
}

/**
 * Атомарно заменяет локальные данные активного пользователя в одной транзакции Dexie.
 * Записи других user_id в базе не затрагиваются; исторические snapshots в shipment_revisions не изменяются.
 */
export async function restoreUserBackupFromPayload(
  activeUserId: string,
  payload: CargoBackupPayload,
  db: CargoDatabase = cargoDb
): Promise<BackupSummary> {
  const validUserId = userIdSchema.parse(activeUserId);
  const validated = cargoBackupSchema.parse(payload);

  if (validated.userId !== validUserId) {
    throw new Error(
      `Резервная копия принадлежит пользователю "${validated.userId}", а активный профиль — "${validUserId}".`
    );
  }

  const nowIso = new Date().toISOString();

  await db.transaction(
    'rw',
    [
      db.profiles,
      db.categories,
      db.suppliers,
      db.products,
      db.shipments,
      db.shipment_items,
      db.shipment_expenses,
      db.shipment_revisions,
      db.cbm_draft_items,
      db.fx_cache,
      db.workspace_settings,
      db.sync_outbox,
      db.sync_conflicts,
    ],
    async () => {
      // 1. Удаляем только данные активного user_id (чужие user_id не трогаем)
      await Promise.all([
        db.categories.where('user_id').equals(validUserId).delete(),
        db.suppliers.where('user_id').equals(validUserId).delete(),
        db.products.where('user_id').equals(validUserId).delete(),
        db.shipments.where('user_id').equals(validUserId).delete(),
        db.shipment_items.filter((row) => row.user_id === validUserId).delete(),
        db.shipment_expenses.filter((row) => row.user_id === validUserId).delete(),
        db.shipment_revisions.filter((row) => row.user_id === validUserId).delete(),
        db.cbm_draft_items.where('user_id').equals(validUserId).delete(),
        db.sync_outbox.filter((row) => row.user_id === validUserId).delete(),
        db.sync_conflicts.filter((row) => row.user_id === validUserId).delete(),
      ]);

      // 2. Восстанавливаем профиль активного пользователя
      if (validated.data.profile) {
        await db.profiles.put(validated.data.profile);
      } else {
        const existingProfile = await db.profiles.get(validUserId);
        if (!existingProfile) {
          await db.profiles.put({
            id: validUserId,
            email: DEFAULT_LOCAL_PROFILE_EMAIL,
            full_name: 'Локальный профиль',
            plan_tier: 'free',
            last_manual_cny_usd: validated.data.exchangeRates?.cnyPerUsd ?? null,
            last_manual_usd_uzs: validated.data.exchangeRates?.lastManualUsdUzs ?? null,
            default_usd_uzs_source: validated.data.exchangeRates?.usdUzsSource ?? 'manual',
            version: 1,
            created_at: nowIso,
            updated_at: nowIso,
          });
        }
      }

      // 3. Восстанавливаем все сущности и неизменяемые исторические ревизии через bulkPut
      if (validated.data.categories.length > 0) {
        await db.categories.bulkPut(validated.data.categories);
      }
      if (validated.data.suppliers.length > 0) {
        await db.suppliers.bulkPut(validated.data.suppliers);
      }
      if (validated.data.products.length > 0) {
        await db.products.bulkPut(validated.data.products);
      }
      if (validated.data.shipments.length > 0) {
        await db.shipments.bulkPut(validated.data.shipments);
      }
      if (validated.data.shipmentItems.length > 0) {
        await db.shipment_items.bulkPut(validated.data.shipmentItems);
      }
      if (validated.data.shipmentExpenses.length > 0) {
        await db.shipment_expenses.bulkPut(validated.data.shipmentExpenses);
      }
      if (validated.data.shipmentRevisions.length > 0) {
        await db.shipment_revisions.bulkPut(validated.data.shipmentRevisions);
      }
      if (validated.data.cbmDraftItems.length > 0) {
        await db.cbm_draft_items.bulkPut(
          validated.data.cbmDraftItems.map((entry) => ({
            ...entry,
            user_id: validUserId,
            userId: validUserId,
          }))
        );
      }

      if (validated.data.fxCache.length > 0) {
        await db.fx_cache.bulkPut(validated.data.fxCache);
      }

      const existingRatesByUser = await db.workspace_settings.get('exchange_rates_by_user');
      const nextRatesByUser: Record<string, ExchangeRates> =
        existingRatesByUser && existingRatesByUser.key === 'exchange_rates_by_user'
          ? { ...existingRatesByUser.value }
          : {};

      if (validated.data.exchangeRates) {
        nextRatesByUser[validUserId] = validated.data.exchangeRates;
        await db.workspace_settings.put({
          key: 'exchange_rates',
          value: validated.data.exchangeRates,
          updated_at: nowIso,
        });
      } else {
        delete nextRatesByUser[validUserId];
        await db.workspace_settings.delete('exchange_rates');
      }

      await db.workspace_settings.put({
        key: 'exchange_rates_by_user',
        value: nextRatesByUser,
        updated_at: nowIso,
      });

      await db.workspace_settings.put({
        key: 'active_user_id',
        value: validUserId,
        updated_at: nowIso,
      });

      await db.workspace_settings.put({
        key: 'archive_migrated_v1',
        value: {
          completedAt: nowIso,
          migratedCount: validated.data.shipments.length,
        },
        updated_at: nowIso,
      });

      const existingDrafts = await db.workspace_settings.get('shipment_editor_draft');
      const nextDrafts: Record<string, ShipmentEditorDraftRecord> =
        existingDrafts && existingDrafts.key === 'shipment_editor_draft'
          ? { ...existingDrafts.value }
          : {};
      if (validated.data.shipmentEditorDraft) {
        nextDrafts[validUserId] = validated.data.shipmentEditorDraft;
      } else {
        delete nextDrafts[validUserId];
      }
      await db.workspace_settings.put({
        key: 'shipment_editor_draft',
        value: nextDrafts,
        updated_at: nowIso,
      });
    }
  );

  return buildSummaryFromPayload(validated);
}
