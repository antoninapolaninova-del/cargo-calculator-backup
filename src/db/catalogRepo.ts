import { CalcDecimal, calculateUnitBoxCbmDecimal } from '../core/calculator';
import {
  categorySchema,
  productSchema,
  supplierSchema,
  userIdSchema,
} from '../core/validation';
import type { CurrencyCode } from '../types/cargo';
import {
  cargoDb,
  type CargoDatabase,
  type DbCategory,
  type DbProduct,
  type DbSupplier,
} from './cargoDb';
import { enqueueOutboxMutation } from './syncQueue';

function createEntityId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function parseDecimalString(
  value: number | string | null | undefined,
  fieldLabel: string
): { numeric: number; decimalText: string } | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  const normalized = typeof value === 'string' ? value.trim().replace(',', '.') : value;
  if (normalized === '') {
    return null;
  }
  try {
    const d = new CalcDecimal(normalized);
    if (!d.isFinite()) {
      throw new Error(`${fieldLabel}: некорректное число`);
    }
    return {
      numeric: d.toNumber(),
      decimalText: d.toString(),
    };
  } catch {
    throw new Error(`${fieldLabel}: некорректное числовое значение`);
  }
}

export interface ListCatalogOptions {
  includeDeleted?: boolean;
  db?: CargoDatabase;
}

export interface SupplierUpsertInput {
  id?: string;
  name: string;
  contactInfo?: string;
  notes?: string;
}

export interface CategoryUpsertInput {
  id?: string;
  name: string;
}

export interface ProductUpsertInput {
  id?: string;
  name: string;
  categoryId?: string | null;
  categoryName?: string | null;
  defaultSupplierId?: string | null;
  defaultUnitsPerBox: number;
  defaultBoxCbm?: number | string | null;
  defaultPriceCny?: number | string | null;
  defaultPriceCurrency?: CurrencyCode;
  defaultPriceValue?: number | string | null;
  defaultLengthCm?: number | string | null;
  defaultWidthCm?: number | string | null;
  defaultHeightCm?: number | string | null;
  default_sku?: string | null;
  default_weight_kg?: number | string | null;
  notes?: string;
}

// ============================================================================
// Поставщики (suppliers)
// ============================================================================

export async function listSuppliers(
  userId: string,
  options: ListCatalogOptions = {}
): Promise<DbSupplier[]> {
  const validUserId = userIdSchema.parse(userId);
  const db = options.db ?? cargoDb;
  const rows = await db.suppliers.where('user_id').equals(validUserId).toArray();
  const filtered = options.includeDeleted ? rows : rows.filter((row) => row.deleted_at === null);
  return filtered.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}

export async function getSupplierById(
  userId: string,
  id: string,
  options: ListCatalogOptions = {}
): Promise<DbSupplier | null> {
  const validUserId = userIdSchema.parse(userId);
  const db = options.db ?? cargoDb;
  const row = await db.suppliers.get(id);
  if (!row || row.user_id !== validUserId) {
    return null;
  }
  if (!options.includeDeleted && row.deleted_at !== null) {
    return null;
  }
  return row;
}

export async function upsertSupplier(
  userId: string,
  input: SupplierUpsertInput,
  db: CargoDatabase = cargoDb
): Promise<DbSupplier> {
  const validUserId = userIdSchema.parse(userId);
  const candidateId = input.id?.trim() || createEntityId();
  const validated = supplierSchema.parse({
    id: candidateId,
    name: input.name,
    contactInfo: input.contactInfo ?? '',
    notes: input.notes ?? '',
  });
  const nowIso = new Date().toISOString();

  return db.transaction('rw', [db.suppliers, db.sync_outbox], async () => {
    const existing = await db.suppliers.get(validated.id);
    if (existing && existing.user_id !== validUserId) {
      throw new Error('Нет доступа к поставщику другого пользователя.');
    }

    const record: DbSupplier = {
      id: validated.id,
      user_id: validUserId,
      name: validated.name,
      contact_info: validated.contactInfo,
      notes: validated.notes,
      version: existing ? existing.version + 1 : 1,
      created_at: existing?.created_at ?? nowIso,
      updated_at: nowIso,
      deleted_at: null,
    };

    await db.suppliers.put(record);
    await enqueueOutboxMutation(
      {
        userId: validUserId,
        entityType: 'supplier',
        entityId: record.id,
        operation: 'upsert',
        baseVersion: existing?.version ?? 0,
        payload: record,
      },
      db
    );

    return record;
  });
}

export async function softDeleteSupplier(
  userId: string,
  id: string,
  db: CargoDatabase = cargoDb
): Promise<boolean> {
  const validUserId = userIdSchema.parse(userId);
  const nowIso = new Date().toISOString();

  return db.transaction('rw', [db.suppliers, db.sync_outbox], async () => {
    const existing = await db.suppliers.get(id);
    if (!existing || existing.user_id !== validUserId || existing.deleted_at !== null) {
      return false;
    }

    const deletedRow: DbSupplier = {
      ...existing,
      deleted_at: nowIso,
      updated_at: nowIso,
      version: existing.version + 1,
    };

    await db.suppliers.put(deletedRow);
    await enqueueOutboxMutation(
      {
        userId: validUserId,
        entityType: 'supplier',
        entityId: existing.id,
        operation: 'delete',
        baseVersion: existing.version,
        payload: deletedRow,
      },
      db
    );

    return true;
  });
}

// ============================================================================
// Категории (categories)
// ============================================================================

export async function listCategories(
  userId: string,
  options: ListCatalogOptions = {}
): Promise<DbCategory[]> {
  const validUserId = userIdSchema.parse(userId);
  const db = options.db ?? cargoDb;
  const rows = await db.categories.where('user_id').equals(validUserId).toArray();
  const filtered = options.includeDeleted ? rows : rows.filter((row) => row.deleted_at === null);
  return filtered.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}

export async function getCategoryById(
  userId: string,
  id: string,
  options: ListCatalogOptions = {}
): Promise<DbCategory | null> {
  const validUserId = userIdSchema.parse(userId);
  const db = options.db ?? cargoDb;
  const row = await db.categories.get(id);
  if (!row || row.user_id !== validUserId) {
    return null;
  }
  if (!options.includeDeleted && row.deleted_at !== null) {
    return null;
  }
  return row;
}

export async function upsertCategory(
  userId: string,
  input: CategoryUpsertInput,
  db: CargoDatabase = cargoDb
): Promise<DbCategory> {
  const validUserId = userIdSchema.parse(userId);
  const candidateId = input.id?.trim() || createEntityId();
  const validated = categorySchema.parse({
    id: candidateId,
    name: input.name,
  });
  const nowIso = new Date().toISOString();

  return db.transaction('rw', [db.categories, db.sync_outbox], async () => {
    const existing = await db.categories.get(validated.id);
    if (existing && existing.user_id !== validUserId) {
      throw new Error('Нет доступа к категории другого пользователя.');
    }

    const record: DbCategory = {
      id: validated.id,
      user_id: validUserId,
      name: validated.name,
      version: existing ? existing.version + 1 : 1,
      created_at: existing?.created_at ?? nowIso,
      updated_at: nowIso,
      deleted_at: null,
    };

    await db.categories.put(record);
    await enqueueOutboxMutation(
      {
        userId: validUserId,
        entityType: 'category',
        entityId: record.id,
        operation: 'upsert',
        baseVersion: existing?.version ?? 0,
        payload: record,
      },
      db
    );

    return record;
  });
}

export async function softDeleteCategory(
  userId: string,
  id: string,
  db: CargoDatabase = cargoDb
): Promise<boolean> {
  const validUserId = userIdSchema.parse(userId);
  const nowIso = new Date().toISOString();

  return db.transaction('rw', [db.categories, db.sync_outbox], async () => {
    const existing = await db.categories.get(id);
    if (!existing || existing.user_id !== validUserId || existing.deleted_at !== null) {
      return false;
    }

    const deletedRow: DbCategory = {
      ...existing,
      deleted_at: nowIso,
      updated_at: nowIso,
      version: existing.version + 1,
    };

    await db.categories.put(deletedRow);
    await enqueueOutboxMutation(
      {
        userId: validUserId,
        entityType: 'category',
        entityId: existing.id,
        operation: 'delete',
        baseVersion: existing.version,
        payload: deletedRow,
      },
      db
    );

    return true;
  });
}

// ============================================================================
// Товары (products)
// ============================================================================

export async function listProducts(
  userId: string,
  options: ListCatalogOptions = {}
): Promise<DbProduct[]> {
  const validUserId = userIdSchema.parse(userId);
  const db = options.db ?? cargoDb;
  const rows = await db.products.where('user_id').equals(validUserId).toArray();
  const filtered = options.includeDeleted ? rows : rows.filter((row) => row.deleted_at === null);
  return filtered.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
}

export async function getProductById(
  userId: string,
  id: string,
  options: ListCatalogOptions = {}
): Promise<DbProduct | null> {
  const validUserId = userIdSchema.parse(userId);
  const db = options.db ?? cargoDb;
  const row = await db.products.get(id);
  if (!row || row.user_id !== validUserId) {
    return null;
  }
  if (!options.includeDeleted && row.deleted_at !== null) {
    return null;
  }
  return row;
}

export async function upsertProduct(
  userId: string,
  input: ProductUpsertInput,
  db: CargoDatabase = cargoDb
): Promise<DbProduct> {
  const validUserId = userIdSchema.parse(userId);
  const candidateId = input.id?.trim() || createEntityId();

  const parsedLengthCm = parseDecimalString(input.defaultLengthCm, 'Длина упаковки (см)');
  const parsedWidthCm = parseDecimalString(input.defaultWidthCm, 'Ширина упаковки (см)');
  const parsedHeightCm = parseDecimalString(input.defaultHeightCm, 'Высота упаковки (см)');

  const hasAnyDimension =
    parsedLengthCm !== null || parsedWidthCm !== null || parsedHeightCm !== null;
  const hasAllDimensions =
    parsedLengthCm !== null && parsedWidthCm !== null && parsedHeightCm !== null;

  if (hasAnyDimension && !hasAllDimensions) {
    throw new Error('Укажите все три габарита упаковки (Д, Ш, В) или оставьте их пустыми.');
  }

  let parsedBoxCbm = parseDecimalString(input.defaultBoxCbm, 'CBM упаковки');
  if (
    !parsedBoxCbm &&
    parsedLengthCm &&
    parsedLengthCm.numeric > 0 &&
    parsedWidthCm &&
    parsedWidthCm.numeric > 0 &&
    parsedHeightCm &&
    parsedHeightCm.numeric > 0
  ) {
    const computedCbm = calculateUnitBoxCbmDecimal(
      parsedLengthCm.numeric,
      parsedWidthCm.numeric,
      parsedHeightCm.numeric
    );
    parsedBoxCbm = {
      numeric: computedCbm.toNumber(),
      decimalText: computedCbm.toString(),
    };
  }

  if (!parsedBoxCbm) {
    throw new Error('CBM упаковки: укажите габариты (Д×Ш×В) или значение CBM.');
  }

  const resolvedCurrency: CurrencyCode = input.defaultPriceCurrency ?? 'CNY';
  const rawPriceInput =
    input.defaultPriceValue !== undefined ? input.defaultPriceValue : input.defaultPriceCny;
  const parsedPrice = parseDecimalString(rawPriceInput, 'Закупочная цена');
  const parsedPriceCny = resolvedCurrency === 'CNY' ? parsedPrice : null;

  const normalizedCategoryId = input.categoryId?.trim() || null;
  const normalizedSupplierId = input.defaultSupplierId?.trim() || null;
  const normalizedDefaultSku = input.default_sku?.trim() || null;
  const parsedDefaultWeightKg = parseDecimalString(input.default_weight_kg, 'Вес упаковки (кг)');

  const validated = productSchema.parse({
    id: candidateId,
    name: input.name,
    categoryId: normalizedCategoryId,
    categoryName: input.categoryName ?? null,
    defaultSupplierId: normalizedSupplierId,
    defaultUnitsPerBox: input.defaultUnitsPerBox,
    defaultBoxCbm: parsedBoxCbm.numeric,
    defaultPriceCny: parsedPriceCny ? parsedPriceCny.numeric : null,
    defaultPriceCurrency: resolvedCurrency,
    defaultPriceValue: parsedPrice ? parsedPrice.numeric : null,
    defaultLengthCm: parsedLengthCm ? parsedLengthCm.numeric : null,
    defaultWidthCm: parsedWidthCm ? parsedWidthCm.numeric : null,
    defaultHeightCm: parsedHeightCm ? parsedHeightCm.numeric : null,
    default_sku: normalizedDefaultSku,
    default_weight_kg: parsedDefaultWeightKg ? parsedDefaultWeightKg.numeric : null,
    notes: input.notes ?? '',
  });

  const nowIso = new Date().toISOString();

  return db.transaction(
    'rw',
    [db.products, db.categories, db.suppliers, db.sync_outbox],
    async () => {
      const existing = await db.products.get(validated.id);
      if (existing && existing.user_id !== validUserId) {
        throw new Error('Нет доступа к товару другого пользователя.');
      }

      let resolvedCategoryName = validated.categoryName || null;
      if (normalizedCategoryId) {
        const cat = await db.categories.get(normalizedCategoryId);
        if (cat && cat.user_id !== validUserId) {
          throw new Error('Нет доступа к категории другого пользователя.');
        }
        if (cat && cat.deleted_at === null) {
          resolvedCategoryName = resolvedCategoryName || cat.name;
        }
      }

      if (normalizedSupplierId) {
        const supplier = await db.suppliers.get(normalizedSupplierId);
        if (supplier && supplier.user_id !== validUserId) {
          throw new Error('Нет доступа к поставщику другого пользователя.');
        }
      }

    const record: DbProduct = {
      id: validated.id,
      user_id: validUserId,
      name: validated.name,
      category_id: normalizedCategoryId,
      category_name_cache: resolvedCategoryName,
      default_supplier_id: normalizedSupplierId,
      default_units_per_box: validated.defaultUnitsPerBox,
      default_box_cbm: parsedBoxCbm.decimalText,
      default_price_cny: parsedPriceCny ? parsedPriceCny.decimalText : null,
      default_price_currency: validated.defaultPriceCurrency,
      default_price_value: parsedPrice ? parsedPrice.decimalText : null,
      default_length_cm: validated.defaultLengthCm ?? null,
      default_width_cm: validated.defaultWidthCm ?? null,
      default_height_cm: validated.defaultHeightCm ?? null,
      default_sku: normalizedDefaultSku,
      default_weight_kg: parsedDefaultWeightKg ? parsedDefaultWeightKg.decimalText : null,
      notes: validated.notes,
      version: existing ? existing.version + 1 : 1,
      created_at: existing?.created_at ?? nowIso,
      updated_at: nowIso,
      deleted_at: null,
    };

    await db.products.put(record);
    await enqueueOutboxMutation(
      {
        userId: validUserId,
        entityType: 'product',
        entityId: record.id,
        operation: 'upsert',
        baseVersion: existing?.version ?? 0,
        payload: record,
      },
      db
    );

    return record;
  });
}

export async function softDeleteProduct(
  userId: string,
  id: string,
  db: CargoDatabase = cargoDb
): Promise<boolean> {
  const validUserId = userIdSchema.parse(userId);
  const nowIso = new Date().toISOString();

  return db.transaction('rw', [db.products, db.sync_outbox], async () => {
    const existing = await db.products.get(id);
    if (!existing || existing.user_id !== validUserId || existing.deleted_at !== null) {
      return false;
    }

    const deletedRow: DbProduct = {
      ...existing,
      deleted_at: nowIso,
      updated_at: nowIso,
      version: existing.version + 1,
    };

    await db.products.put(deletedRow);
    await enqueueOutboxMutation(
      {
        userId: validUserId,
        entityType: 'product',
        entityId: existing.id,
        operation: 'delete',
        baseVersion: existing.version,
        payload: deletedRow,
      },
      db
    );

    return true;
  });
}
