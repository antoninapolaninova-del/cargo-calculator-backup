import Dexie, { type DexieOptions, type Table } from 'dexie';
import type {
  CbmPackageEntry,
  CurrencyCode,
  ExchangeRates,
  SavedCalculationRecord,
  UsdUzsSource,
} from '../types/cargo';
import type { RawInvoiceExtraction } from '../types/invoiceImport';

export type PlanTier = 'free' | 'pro';
export type ShipmentStatus = 'draft' | 'saved';
export type FxSourceKey = 'cbu' | 'market';
export type SyncEntityType =
  | 'profile'
  | 'supplier'
  | 'category'
  | 'product'
  | 'shipment'
  | 'shipment_item'
  | 'shipment_expense';
export type SyncOperation = 'upsert' | 'delete';
export type SyncOutboxStatus = 'pending' | 'in_flight' | 'failed' | 'conflict';
export type SyncConflictStatus = 'unresolved' | 'resolved';
export type ConflictResolutionChoice = 'take_local' | 'keep_local' | 'take_server' | 'save_copy';

export interface DbProfile {
  id: string;
  email: string;
  full_name: string | null;
  plan_tier: PlanTier;
  last_manual_cny_usd: number | null;
  last_manual_usd_uzs: number | null;
  default_usd_uzs_source: UsdUzsSource;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface DbSupplier {
  id: string;
  user_id: string;
  name: string;
  contact_info: string;
  notes: string;
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface DbCategory {
  id: string;
  user_id: string;
  name: string;
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface DbProduct {
  id: string;
  user_id: string;
  name: string;
  category_id: string | null;
  category_name_cache: string | null;
  default_supplier_id: string | null;
  default_units_per_box: number;
  default_box_cbm: string;
  default_price_cny: string | null;
  default_price_currency?: CurrencyCode;
  default_price_value?: string | null;
  default_length_cm?: number | null;
  default_width_cm?: number | null;
  default_height_cm?: number | null;
  default_sku?: string | null;
  default_weight_kg?: string | null;
  notes?: string;
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface DbShipment {
  id: string;
  user_id: string;
  title: string;
  shipment_date: string | null;
  status: ShipmentStatus;
  cargo_rate_per_cbm: string;
  cny_usd_rate: string | null;
  cny_usd_updated_at: string | null;
  usd_uzs_rate: string | null;
  usd_uzs_source: UsdUzsSource;
  usd_uzs_fetched_at: string | null;
  total_cbm: string;
  total_cost_usd: string;
  total_cost_uzs: string;
  notes: string;
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface DbShipmentItem {
  id: string;
  user_id: string;
  shipment_id: string;
  product_id: string | null;
  supplier_id: string | null;
  product_name: string;
  category_name: string | null;
  supplier_name: string | null;
  boxes_count: number;
  units_per_box: number;
  box_cbm: string;
  unit_price_cny: string;
  sort_order?: number;
  box_length_cm?: number | null;
  box_width_cm?: number | null;
  box_height_cm?: number | null;
  input_price_currency?: CurrencyCode;
  input_price_value?: string | null;
  sku?: string | null;
  weight_kg?: string | null;
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface DbShipmentExpense {
  id: string;
  user_id: string;
  shipment_id: string;
  title: string;
  amount: string;
  currency: 'CNY' | 'USD' | 'UZS';
  applied_rate: string;
  amount_usd: string;
  sort_order?: number;
  version: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface DbShipmentRevision {
  id: string;
  user_id: string;
  shipment_id: string;
  revision_number: number;
  snapshot_json: string;
  created_at: string;
}

export interface DbFxCache {
  source: FxSourceKey;
  indicative: boolean;
  pair: 'USD/UZS';
  rate: number;
  source_date: string;
  fetched_at: string;
  stale: boolean;
  disclaimer?: string;
  warning?: string;
}

export interface DbSyncOutboxItem {
  seq?: number;
  id: string;
  user_id: string;
  entity_type: SyncEntityType;
  entity_id: string;
  operation: SyncOperation;
  base_version: number;
  payload_json: string;
  status: SyncOutboxStatus;
  retry_count: number;
  next_retry_at: string;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface DbSyncConflict {
  id: string;
  user_id: string;
  entity_type: SyncEntityType;
  entity_id: string;
  local_version: number;
  server_version: number;
  local_payload_json: string;
  server_payload_json: string;
  status: SyncConflictStatus;
  resolution_choice: ConflictResolutionChoice | null;
  created_at: string;
  resolved_at: string | null;
}

export const DEFAULT_LOCAL_USER_ID = 'local-user';
export const DEFAULT_LOCAL_PROFILE_EMAIL = 'local@cargo-calculator.offline';

export interface ShipmentEditorDraftItem {
  id: string;
  productId: string | null;
  supplierId: string | null;
  productName: string;
  categoryName: string | null;
  supplierName: string | null;
  boxesCountRaw: string;
  unitsPerBoxRaw: string;
  boxLengthRaw: string;
  boxWidthRaw: string;
  boxHeightRaw: string;
  boxCbmRaw: string;
  isManualCbmOverride: boolean;
  priceCurrency: CurrencyCode;
  priceValueRaw: string;
  sku?: string | null;
  weight_kg?: string | null;
}

export interface ShipmentEditorDraftExpense {
  id: string;
  title: string;
  amountRaw: string;
  currency: CurrencyCode;
}

export interface ShipmentEditorDraftRecord {
  userId: string;
  shipmentId: string | null;
  originalStatus: ShipmentStatus | null;
  originalVersion: number | null;
  title: string;
  shipmentDate: string;
  cargoRateRaw: string;
  cnyUsdRateRaw: string;
  cnyUsdUpdatedAt: string | null;
  usdUzsRateRaw: string;
  usdUzsSource: UsdUzsSource;
  usdUzsFetchedAt: string | null;
  usdUzsSourceDate: string | null;
  notes: string;
  items: ShipmentEditorDraftItem[];
  expenses: ShipmentEditorDraftExpense[];
  savedAt: string;
}

export type DbWorkspaceSettingValue =
  | { key: 'exchange_rates'; value: ExchangeRates; updated_at: string }
  | { key: 'exchange_rates_by_user'; value: Record<string, ExchangeRates>; updated_at: string }
  | { key: 'migration_v1'; value: { completedAt: string; source: 'localStorage' }; updated_at: string }
  | { key: 'archive_records'; value: SavedCalculationRecord[]; updated_at: string }
  | { key: 'active_user_id'; value: string; updated_at: string }
  | {
      key: 'archive_migrated_v1';
      value: { completedAt: string; migratedCount: number };
      updated_at: string;
    }
  | {
      key: 'shipment_editor_draft';
      value: Record<string, ShipmentEditorDraftRecord>;
      updated_at: string;
    }
  | {
      key: 'invoice_import_draft';
      value: Record<string, InvoiceImportDraftRecord>;
      updated_at: string;
    };

export interface InvoiceImportDraftRecord {
  userId: string;
  sessionId: string;
  extraction: RawInvoiceExtraction;
  selectedItemIds: string[];
  selectedExpenseIds: string[];
  applyCatalogCbmIfMissing: boolean;
  targetMode: 'new_shipment' | 'apply_cargo_to_shipment';
  targetShipmentId: string | null;
  savedAt: string;
}

export interface DbCbmDraftItem extends CbmPackageEntry {
  user_id: string;
}

export class CargoDatabase extends Dexie {
  profiles!: Table<DbProfile, string>;
  suppliers!: Table<DbSupplier, string>;
  categories!: Table<DbCategory, string>;
  products!: Table<DbProduct, string>;
  shipments!: Table<DbShipment, string>;
  shipment_items!: Table<DbShipmentItem, string>;
  shipment_expenses!: Table<DbShipmentExpense, string>;
  shipment_revisions!: Table<DbShipmentRevision, string>;
  fx_cache!: Table<DbFxCache, FxSourceKey>;
  sync_outbox!: Table<DbSyncOutboxItem, number>;
  sync_conflicts!: Table<DbSyncConflict, string>;
  cbm_draft_items!: Table<DbCbmDraftItem, string>;
  workspace_settings!: Table<DbWorkspaceSettingValue, DbWorkspaceSettingValue['key']>;

  constructor(name = 'cargo_calculator_db', options?: DexieOptions) {
    super(name, options);

    this.version(1).stores({
      profiles: 'id, email, plan_tier, updated_at',
      suppliers: 'id, user_id, name, updated_at, deleted_at, [user_id+deleted_at]',
      categories: 'id, user_id, name, updated_at, deleted_at, [user_id+deleted_at]',
      products:
        'id, user_id, name, category_id, default_supplier_id, updated_at, deleted_at, [user_id+deleted_at]',
      shipments:
        'id, user_id, title, status, shipment_date, updated_at, deleted_at, [user_id+status], [user_id+deleted_at]',
      shipment_items:
        'id, user_id, shipment_id, product_id, supplier_id, updated_at, deleted_at, [shipment_id+deleted_at]',
      shipment_expenses:
        'id, user_id, shipment_id, currency, updated_at, deleted_at, [shipment_id+deleted_at]',
      shipment_revisions:
        'id, user_id, shipment_id, revision_number, created_at, [shipment_id+revision_number]',
      fx_cache: 'source, pair, fetched_at, stale',
      sync_outbox:
        '++seq, &id, entity_type, entity_id, status, next_retry_at, created_at, [entity_type+entity_id]',
      sync_conflicts:
        'id, entity_type, entity_id, status, created_at, [entity_type+entity_id]',
      cbm_draft_items: 'id, created_at',
      workspace_settings: 'key, updated_at',
    });

    this.version(2).stores({
      cbm_draft_items: 'id, createdAt',
    });

    this.version(3)
      .stores({
        cbm_draft_items: 'id, user_id, createdAt, [user_id+createdAt]',
      })
      .upgrade(async (tx) => {
        const nowIso = new Date().toISOString();
        const profilesTable = tx.table<DbProfile, string>('profiles');
        const settingsTable = tx.table<DbWorkspaceSettingValue, DbWorkspaceSettingValue['key']>(
          'workspace_settings'
        );
        const cbmTable = tx.table<DbCbmDraftItem, string>('cbm_draft_items');

        const activeSetting = await settingsTable.get('active_user_id');
        let resolvedUserId =
          activeSetting && activeSetting.key === 'active_user_id' && activeSetting.value.trim()
            ? activeSetting.value.trim()
            : DEFAULT_LOCAL_USER_ID;

        const existingProfile = await profilesTable.get(resolvedUserId);
        if (!existingProfile) {
          const anyProfile = await profilesTable.toCollection().first();
          if (anyProfile) {
            resolvedUserId = anyProfile.id;
          } else {
            await profilesTable.put({
              id: resolvedUserId,
              email: DEFAULT_LOCAL_PROFILE_EMAIL,
              full_name: 'Локальный профиль',
              plan_tier: 'free',
              last_manual_cny_usd: null,
              last_manual_usd_uzs: null,
              default_usd_uzs_source: 'manual',
              version: 1,
              created_at: nowIso,
              updated_at: nowIso,
            });
          }
        }

        if (!activeSetting) {
          await settingsTable.put({
            key: 'active_user_id',
            value: resolvedUserId,
            updated_at: nowIso,
          });
        }

        await cbmTable.toCollection().modify((item) => {
          const currentUserId =
            typeof item.user_id === 'string' && item.user_id.trim() !== ''
              ? item.user_id.trim()
              : typeof item.userId === 'string' && item.userId.trim() !== ''
                ? item.userId.trim()
                : resolvedUserId;
          item.user_id = currentUserId;
          item.userId = currentUserId;
        });
      });
  }
}

export const cargoDb = new CargoDatabase();
