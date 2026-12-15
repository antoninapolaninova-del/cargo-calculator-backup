import { CalcDecimal, type CurrencyCode } from '../core/calculator';
import { shipmentSchema, userIdSchema } from '../core/validation';
import {
  calculateDbShipmentRecords,
  calculateShipmentWithLrm,
  type AdaptedShipmentCalculation,
} from '../services/shipmentCalculationAdapter';
import type { UsdUzsSource } from '../types/cargo';
import {
  cargoDb,
  type CargoDatabase,
  type DbShipment,
  type DbShipmentExpense,
  type DbShipmentItem,
  type DbShipmentRevision,
  type ShipmentStatus,
} from './cargoDb';
import { enqueueOutboxMutation } from './syncQueue';

function createEntityId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function parseDecimalRequired(value: number | string, fieldLabel: string): {
  numeric: number;
  decimalText: string;
} {
  const normalized = typeof value === 'string' ? value.trim().replace(',', '.') : value;
  if (normalized === '' || normalized === null || normalized === undefined) {
    throw new Error(`${fieldLabel}: требуется числовое значение`);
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

function parseDecimalNullable(
  value: number | string | null | undefined,
  fieldLabel: string
): { numeric: number; decimalText: string } | null {
  if (value === null || value === undefined || value === '') {
    return null;
  }
  return parseDecimalRequired(value, fieldLabel);
}

export interface ShipmentItemSaveInput {
  id?: string;
  productId?: string | null;
  supplierId?: string | null;
  productName?: string;
  categoryName?: string | null;
  supplierName?: string | null;
  boxesCount: number;
  unitsPerBox: number;
  boxCbm: number | string;
  unitPriceCny: number | string;
  boxLengthCm?: number | null;
  boxWidthCm?: number | null;
  boxHeightCm?: number | null;
  inputPriceCurrency?: CurrencyCode;
  inputPriceValue?: number | string | null;
  sku?: string | null;
  weight_kg?: number | string | null;
}

export interface ShipmentExpenseSaveInput {
  id?: string;
  title: string;
  amount: number | string;
  currency: CurrencyCode;
}

export interface ShipmentUpsertInput {
  id?: string;
  status: ShipmentStatus;
  title: string;
  shipmentDate?: string | null;
  cargoRatePerCbm: number | string;
  /** Курс CNY за 1 USD */
  cnyUsdRate: number | string | null;
  cnyUsdUpdatedAt?: string | null;
  /** Курс UZS за 1 USD */
  usdUzsRate: number | string | null;
  usdUzsSource: UsdUzsSource;
  usdUzsFetchedAt?: string | null;
  usdUzsSourceDate?: string | null;
  notes?: string;
  items: ShipmentItemSaveInput[];
  expenses: ShipmentExpenseSaveInput[];
}

export interface ShipmentRevisionItemSnapshot {
  id: string;
  productId: string | null;
  supplierId: string | null;
  productName: string;
  categoryName: string | null;
  supplierName: string | null;
  boxesCount: number;
  unitsPerBox: number;
  boxCbm: string;
  unitPriceCny: string;
  currency: 'CNY';
  boxLengthCm: number | null;
  boxWidthCm: number | null;
  boxHeightCm: number | null;
  sku?: string | null;
  weight_kg?: string | null;
  totalUnits: string | null;
  totalCbm: string | null;
  cbmShare: string | null;
  purchaseTotalCny: string | null;
  purchaseTotalUsd: string | null;
  baseDeliveryUsd: string | null;
  extraExpensesUsd: string | null;
  totalCostUsd: string | null;
  totalCostUzs: string | null;
  unitPricesExact: {
    purchaseCny: string | null;
    purchaseUsd: string | null;
    landedUsd: string | null;
    landedUzs: string | null;
  };
  unitPricesDisplay: {
    purchaseCny: string | null;
    purchaseUsd: string | null;
    landedUsd: string | null;
    landedUzs: string | null;
  };
  allocatedDisplay: {
    purchaseCny: string;
    purchaseUsd: string;
    baseDeliveryUsd: string;
    extraExpensesUsd: string;
    totalCostUsd: string;
    totalCostUzs: string;
  } | null;
}

export interface ShipmentRevisionSnapshot {
  schemaVersion: number;
  source: 'shipment_save' | 'legacy_archive_v1';
  revisionNumber: number;
  savedAt: string;
  shipment: DbShipment;
  ratesSnapshot: {
    cnyPerUsd: string | null;
    cnyUsdUpdatedAt: string | null;
    uzsPerUsd: string | null;
    usdUzsSource: UsdUzsSource;
    usdUzsFetchedAt: string | null;
    usdUzsSourceDate: string | null;
  };
  items: ShipmentRevisionItemSnapshot[];
  expenses: DbShipmentExpense[];
  totalsExact: {
    totalCbm: string;
    totalBaseDeliveryUsd: string;
    totalExtraExpensesUsd: string;
    totalPurchaseCny: string;
    totalPurchaseUsd: string;
    totalCostUsd: string;
    totalCostUzs: string;
  } | null;
  totalsDisplay: {
    totalCbmCard: string;
    totalCbmDetail: string;
    totalPurchaseCny: string;
    totalPurchaseUsd: string;
    totalBaseDeliveryUsd: string;
    totalExtraExpensesUsd: string;
    totalCostUsd: string;
    totalCostUzs: string;
  } | null;
}

export interface ShipmentDetails {
  shipment: DbShipment;
  items: DbShipmentItem[];
  expenses: DbShipmentExpense[];
  revisions: DbShipmentRevision[];
  calculation: AdaptedShipmentCalculation | null;
}

export interface ListShipmentsOptions {
  status?: ShipmentStatus;
  includeDeleted?: boolean;
  db?: CargoDatabase;
}

export async function listShipments(
  userId: string,
  options: ListShipmentsOptions = {}
): Promise<DbShipment[]> {
  const validUserId = userIdSchema.parse(userId);
  const db = options.db ?? cargoDb;
  const rows = await db.shipments.where('user_id').equals(validUserId).toArray();

  return rows
    .filter((row) => (options.includeDeleted ? true : row.deleted_at === null))
    .filter((row) => (options.status ? row.status === options.status : true))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}

export async function listShipmentRevisions(
  userId: string,
  shipmentId: string,
  options: { db?: CargoDatabase } = {}
): Promise<DbShipmentRevision[]> {
  const validUserId = userIdSchema.parse(userId);
  const db = options.db ?? cargoDb;
  const shipment = await db.shipments.get(shipmentId);
  if (!shipment || shipment.user_id !== validUserId) {
    return [];
  }

  const revisions = await db.shipment_revisions
    .where('shipment_id')
    .equals(shipmentId)
    .filter((rev) => rev.user_id === validUserId)
    .toArray();

  return revisions.sort((a, b) => b.revision_number - a.revision_number);
}

export function parseShipmentRevisionSnapshot(
  revision: DbShipmentRevision
): ShipmentRevisionSnapshot {
  return JSON.parse(revision.snapshot_json) as ShipmentRevisionSnapshot;
}

export async function getShipmentDetails(
  userId: string,
  shipmentId: string,
  options: { includeDeleted?: boolean; db?: CargoDatabase } = {}
): Promise<ShipmentDetails | null> {
  const validUserId = userIdSchema.parse(userId);
  const db = options.db ?? cargoDb;
  const shipment = await db.shipments.get(shipmentId);
  if (!shipment || shipment.user_id !== validUserId) {
    return null;
  }
  if (!options.includeDeleted && shipment.deleted_at !== null) {
    return null;
  }

  const [allItems, allExpenses, allRevisions] = await Promise.all([
    db.shipment_items.where('shipment_id').equals(shipmentId).toArray(),
    db.shipment_expenses.where('shipment_id').equals(shipmentId).toArray(),
    db.shipment_revisions.where('shipment_id').equals(shipmentId).toArray(),
  ]);

  const items = allItems
    .filter((item) => item.user_id === validUserId && item.deleted_at === null)
    .sort(
      (a, b) =>
        (a.sort_order ?? Number.MAX_SAFE_INTEGER) - (b.sort_order ?? Number.MAX_SAFE_INTEGER) ||
        a.created_at.localeCompare(b.created_at) ||
        a.id.localeCompare(b.id)
    );

  const expenses = allExpenses
    .filter((exp) => exp.user_id === validUserId && exp.deleted_at === null)
    .sort(
      (a, b) =>
        (a.sort_order ?? Number.MAX_SAFE_INTEGER) - (b.sort_order ?? Number.MAX_SAFE_INTEGER) ||
        a.created_at.localeCompare(b.created_at) ||
        a.id.localeCompare(b.id)
    );

  const revisions = allRevisions
    .filter((rev) => rev.user_id === validUserId)
    .sort((a, b) => b.revision_number - a.revision_number);

  const calculation = calculateDbShipmentRecords(shipment, items, expenses);

  return {
    shipment,
    items,
    expenses,
    revisions,
    calculation,
  };
}

export async function upsertShipment(
  userId: string,
  input: ShipmentUpsertInput,
  db: CargoDatabase = cargoDb
): Promise<ShipmentDetails> {
  const validUserId = userIdSchema.parse(userId);
  const shipmentId = input.id?.trim() || createEntityId();
  const nowIso = new Date().toISOString();

  const parsedCargoRate = parseDecimalRequired(
    input.cargoRatePerCbm,
    'Тариф карго (USD/CBM)'
  );
  const parsedCnyRate = parseDecimalNullable(input.cnyUsdRate, 'Курс CNY/USD');
  const parsedUzsRate = parseDecimalNullable(input.usdUzsRate, 'Курс USD/UZS');

  const preparedItemsInput = input.items.map((item, index) => {
    const itemId = item.id?.trim() || createEntityId();
    const boxCbm = parseDecimalRequired(item.boxCbm, 'Кубатура коробки (CBM)');
    const unitPriceCny = parseDecimalRequired(item.unitPriceCny, 'Закупочная цена (CNY)');
    const parsedInputPrice = parseDecimalNullable(item.inputPriceValue, 'Исходная закупочная цена');
    const parsedWeightKg = parseDecimalNullable(item.weight_kg, 'Вес позиции (кг)');
    if (parsedWeightKg && parsedWeightKg.numeric < 0) {
      throw new Error('Вес позиции (кг): не может быть отрицательным');
    }
    return {
      ...item,
      sortOrder: index,
      resolvedId: itemId,
      resolvedProductId: item.productId?.trim() || null,
      resolvedSupplierId: item.supplierId?.trim() || null,
      parsedBoxCbm: boxCbm,
      parsedUnitPriceCny: unitPriceCny,
      resolvedInputPriceCurrency: item.inputPriceCurrency ?? 'CNY',
      parsedInputPriceValue: parsedInputPrice ? parsedInputPrice.decimalText : null,
      resolvedSku: item.sku?.trim() || null,
      parsedWeightKg: parsedWeightKg ? parsedWeightKg.decimalText : null,
    };
  });

  const preparedExpensesInput = input.expenses.map((exp, index) => {
    const expId = exp.id?.trim() || createEntityId();
    const parsedAmount = parseDecimalRequired(exp.amount, `Расход "${exp.title}"`);
    return {
      ...exp,
      sortOrder: index,
      resolvedId: expId,
      parsedAmount,
    };
  });

  return db.transaction(
    'rw',
    [
      db.shipments,
      db.shipment_items,
      db.shipment_expenses,
      db.shipment_revisions,
      db.products,
      db.suppliers,
      db.categories,
      db.sync_outbox,
    ],
    async () => {
      const existingShipment = await db.shipments.get(shipmentId);
      if (existingShipment && existingShipment.user_id !== validUserId) {
        throw new Error('Нет доступа к поставке другого пользователя.');
      }

      // Собираем актуальные исторические снимки из каталога для привязанных позиций
      const resolvedItems = await Promise.all(
        preparedItemsInput.map(async (item) => {
          let productName = item.productName?.trim() ?? '';
          let categoryName = item.categoryName?.trim() || null;
          let supplierName = item.supplierName?.trim() || null;
          let supplierId = item.resolvedSupplierId;
          let sku = item.resolvedSku;
          let weightKg = item.parsedWeightKg;

          if (item.resolvedProductId) {
            const product = await db.products.get(item.resolvedProductId);
            if (product && product.user_id === validUserId && product.deleted_at === null) {
              if (!productName) {
                productName = product.name;
              }
              if (!sku && product.default_sku) {
                sku = product.default_sku;
              }
              if (!weightKg && product.default_weight_kg) {
                weightKg = product.default_weight_kg;
              }
              if (!categoryName) {
                if (product.category_id) {
                  const category = await db.categories.get(product.category_id);
                  if (category && category.user_id === validUserId && category.deleted_at === null) {
                    categoryName = category.name;
                  }
                }
                if (!categoryName && product.category_name_cache) {
                  categoryName = product.category_name_cache;
                }
              }
              if (!supplierId && product.default_supplier_id) {
                supplierId = product.default_supplier_id;
              }
            }
          }

          if (supplierId && !supplierName) {
            const supplier = await db.suppliers.get(supplierId);
            if (supplier && supplier.user_id === validUserId && supplier.deleted_at === null) {
              supplierName = supplier.name;
            }
          }

          return {
            ...item,
            resolvedSupplierId: supplierId,
            resolvedProductName: productName,
            resolvedCategoryName: categoryName,
            resolvedSupplierName: supplierName,
            resolvedSku: sku,
            parsedWeightKg: weightKg,
          };
        })
      );

      // Строгая Zod-валидация (draft vs saved)
      const validated = shipmentSchema.parse({
        id: shipmentId,
        status: input.status,
        title: input.title,
        shipmentDate: input.shipmentDate ?? null,
        cargoRatePerCbm: parsedCargoRate.numeric,
        cnyUsdRate: parsedCnyRate ? parsedCnyRate.numeric : null,
        cnyUsdUpdatedAt: input.cnyUsdUpdatedAt ?? null,
        usdUzsRate: parsedUzsRate ? parsedUzsRate.numeric : null,
        usdUzsSource: input.usdUzsSource,
        usdUzsFetchedAt: input.usdUzsFetchedAt ?? null,
        notes: input.notes ?? '',
        items: resolvedItems.map((item) => ({
          id: item.resolvedId,
          productId: item.resolvedProductId,
          supplierId: item.resolvedSupplierId,
          productName: item.resolvedProductName,
          categoryName: item.resolvedCategoryName,
          supplierName: item.resolvedSupplierName,
          boxesCount: item.boxesCount,
          unitsPerBox: item.unitsPerBox,
          boxCbm: item.parsedBoxCbm.numeric,
          unitPriceCny: item.parsedUnitPriceCny.numeric,
        })),
        expenses: preparedExpensesInput.map((exp) => ({
          id: exp.resolvedId,
          title: exp.title,
          amount: exp.parsedAmount.numeric,
          currency: exp.currency,
        })),
      });

      const canCalculate =
        parsedCnyRate !== null &&
        parsedUzsRate !== null &&
        parsedCnyRate.numeric > 0 &&
        parsedUzsRate.numeric > 0;

      const calculation = canCalculate
        ? calculateShipmentWithLrm({
            cargoRatePerCbm: parsedCargoRate.decimalText,
            cnyUsdRate: parsedCnyRate.decimalText,
            usdUzsRate: parsedUzsRate.decimalText,
            items: resolvedItems.map((item) => ({
              id: item.resolvedId,
              productId: item.resolvedProductId,
              supplierId: item.resolvedSupplierId,
              productName: item.resolvedProductName,
              categoryName: item.resolvedCategoryName,
              supplierName: item.resolvedSupplierName,
              boxesCount: item.boxesCount,
              unitsPerBox: item.unitsPerBox,
              boxCbm: item.parsedBoxCbm.decimalText,
              unitPriceCny: item.parsedUnitPriceCny.decimalText,
            })),
            expenses: preparedExpensesInput.map((exp) => ({
              id: exp.resolvedId,
              title: exp.title.trim(),
              amount: exp.parsedAmount.decimalText,
              currency: exp.currency,
            })),
          })
        : null;

      const draftTotalCbm = resolvedItems.reduce(
        (sum, item) =>
          sum.plus(new CalcDecimal(item.boxesCount).mul(item.parsedBoxCbm.decimalText)),
        new CalcDecimal(0)
      );

      const shipmentRow: DbShipment = {
        id: validated.id,
        user_id: validUserId,
        title: validated.title,
        shipment_date: validated.shipmentDate ?? null,
        status: validated.status,
        cargo_rate_per_cbm: parsedCargoRate.decimalText,
        cny_usd_rate: parsedCnyRate ? parsedCnyRate.decimalText : null,
        cny_usd_updated_at: input.cnyUsdUpdatedAt ?? null,
        usd_uzs_rate: parsedUzsRate ? parsedUzsRate.decimalText : null,
        usd_uzs_source: validated.usdUzsSource,
        usd_uzs_fetched_at: input.usdUzsFetchedAt ?? null,
        total_cbm: calculation
          ? calculation.exact.totalCbm.toString()
          : draftTotalCbm.toString(),
        total_cost_usd: calculation ? calculation.exact.totalCostUsd.toString() : '0',
        total_cost_uzs: calculation ? calculation.exact.totalCostUzs.toString() : '0',
        notes: validated.notes ?? '',
        version: existingShipment ? existingShipment.version + 1 : 1,
        created_at: existingShipment?.created_at ?? nowIso,
        updated_at: nowIso,
        deleted_at: null,
      };

      await db.shipments.put(shipmentRow);
      await enqueueOutboxMutation(
        {
          userId: validUserId,
          entityType: 'shipment',
          entityId: shipmentRow.id,
          operation: 'upsert',
          baseVersion: existingShipment?.version ?? 0,
          payload: shipmentRow,
        },
        db
      );

      // Синхронизация позиций (мягкое удаление удалённых + upsert текущих)
      const existingItems = await db.shipment_items
        .where('shipment_id')
        .equals(shipmentId)
        .filter((row) => row.user_id === validUserId)
        .toArray();
      const existingItemsById = new Map(existingItems.map((row) => [row.id, row]));
      const incomingItemIds = new Set(resolvedItems.map((item) => item.resolvedId));

      for (const oldItem of existingItems) {
        if (!incomingItemIds.has(oldItem.id) && oldItem.deleted_at === null) {
          const deletedItem: DbShipmentItem = {
            ...oldItem,
            deleted_at: nowIso,
            updated_at: nowIso,
            version: oldItem.version + 1,
          };
          await db.shipment_items.put(deletedItem);
          await enqueueOutboxMutation(
            {
              userId: validUserId,
              entityType: 'shipment_item',
              entityId: oldItem.id,
              operation: 'delete',
              baseVersion: oldItem.version,
              payload: deletedItem,
            },
            db
          );
        }
      }

      const itemRows: DbShipmentItem[] = [];
      for (const item of resolvedItems) {
        const prev = existingItemsById.get(item.resolvedId);
        const itemRow: DbShipmentItem = {
          id: item.resolvedId,
          user_id: validUserId,
          shipment_id: shipmentRow.id,
          product_id: item.resolvedProductId,
          supplier_id: item.resolvedSupplierId,
          product_name: item.resolvedProductName,
          category_name: item.resolvedCategoryName,
          supplier_name: item.resolvedSupplierName,
          boxes_count: item.boxesCount,
          units_per_box: item.unitsPerBox,
          box_cbm: item.parsedBoxCbm.decimalText,
          unit_price_cny: item.parsedUnitPriceCny.decimalText,
          sort_order: item.sortOrder,
          box_length_cm: item.boxLengthCm ?? null,
          box_width_cm: item.boxWidthCm ?? null,
          box_height_cm: item.boxHeightCm ?? null,
          input_price_currency: item.resolvedInputPriceCurrency,
          input_price_value: item.parsedInputPriceValue,
          sku: item.resolvedSku,
          weight_kg: item.parsedWeightKg,
          version: prev ? prev.version + 1 : 1,
          created_at: prev?.created_at ?? nowIso,
          updated_at: nowIso,
          deleted_at: null,
        };
        await db.shipment_items.put(itemRow);
        await enqueueOutboxMutation(
          {
            userId: validUserId,
            entityType: 'shipment_item',
            entityId: itemRow.id,
            operation: 'upsert',
            baseVersion: prev?.version ?? 0,
            payload: itemRow,
          },
          db
        );
        itemRows.push(itemRow);
      }

      // Синхронизация дополнительных расходов
      const existingExpenses = await db.shipment_expenses
        .where('shipment_id')
        .equals(shipmentId)
        .filter((row) => row.user_id === validUserId)
        .toArray();
      const existingExpensesById = new Map(existingExpenses.map((row) => [row.id, row]));
      const incomingExpenseIds = new Set(preparedExpensesInput.map((exp) => exp.resolvedId));

      for (const oldExp of existingExpenses) {
        if (!incomingExpenseIds.has(oldExp.id) && oldExp.deleted_at === null) {
          const deletedExp: DbShipmentExpense = {
            ...oldExp,
            deleted_at: nowIso,
            updated_at: nowIso,
            version: oldExp.version + 1,
          };
          await db.shipment_expenses.put(deletedExp);
          await enqueueOutboxMutation(
            {
              userId: validUserId,
              entityType: 'shipment_expense',
              entityId: oldExp.id,
              operation: 'delete',
              baseVersion: oldExp.version,
              payload: deletedExp,
            },
            db
          );
        }
      }

      const calculatedExpenseById = new Map(
        (calculation?.expenses ?? []).map((exp) => [exp.exact.id, exp.exact])
      );

      const expenseRows: DbShipmentExpense[] = [];
      for (const exp of preparedExpensesInput) {
        const prev = existingExpensesById.get(exp.resolvedId);
        const calcExp = calculatedExpenseById.get(exp.resolvedId);
        const appliedRate = calcExp
          ? calcExp.appliedRate.toString()
          : exp.currency === 'USD'
            ? '1'
            : '0';
        const amountUsd = calcExp
          ? calcExp.amountUsd.toString()
          : exp.currency === 'USD'
            ? exp.parsedAmount.decimalText
            : '0';

        const expRow: DbShipmentExpense = {
          id: exp.resolvedId,
          user_id: validUserId,
          shipment_id: shipmentRow.id,
          title: exp.title.trim(),
          amount: exp.parsedAmount.decimalText,
          currency: exp.currency,
          applied_rate: appliedRate,
          amount_usd: amountUsd,
          sort_order: exp.sortOrder,
          version: prev ? prev.version + 1 : 1,
          created_at: prev?.created_at ?? nowIso,
          updated_at: nowIso,
          deleted_at: null,
        };
        await db.shipment_expenses.put(expRow);
        await enqueueOutboxMutation(
          {
            userId: validUserId,
            entityType: 'shipment_expense',
            entityId: expRow.id,
            operation: 'upsert',
            baseVersion: prev?.version ?? 0,
            payload: expRow,
          },
          db
        );
        expenseRows.push(expRow);
      }

      const existingRevisions = await db.shipment_revisions
        .where('shipment_id')
        .equals(shipmentRow.id)
        .filter((rev) => rev.user_id === validUserId)
        .toArray();

      // При сохранении ('saved') фиксируем новую неизменяемую ревизию с полным snapshot
      if (shipmentRow.status === 'saved' && calculation) {
        const maxRevision = existingRevisions.reduce(
          (max, rev) => (rev.revision_number > max ? rev.revision_number : max),
          0
        );
        const nextRevisionNumber = maxRevision + 1;

        const calcItemsById = new Map(calculation.items.map((ci) => [ci.exact.id, ci]));
        const inputItemsById = new Map(resolvedItems.map((ri) => [ri.resolvedId, ri]));

        const snapshotItems: ShipmentRevisionItemSnapshot[] = itemRows.map((row) => {
          const calcItem = calcItemsById.get(row.id);
          const srcItem = inputItemsById.get(row.id);
          return {
            id: row.id,
            productId: row.product_id,
            supplierId: row.supplier_id,
            productName: row.product_name,
            categoryName: row.category_name,
            supplierName: row.supplier_name,
            boxesCount: row.boxes_count,
            unitsPerBox: row.units_per_box,
            boxCbm: row.box_cbm,
            unitPriceCny: row.unit_price_cny,
            currency: 'CNY',
            boxLengthCm: srcItem?.boxLengthCm ?? null,
            boxWidthCm: srcItem?.boxWidthCm ?? null,
            boxHeightCm: srcItem?.boxHeightCm ?? null,
            sku: row.sku ?? null,
            weight_kg: row.weight_kg ?? null,
            totalUnits: calcItem ? calcItem.exact.totalUnits.toString() : null,
            totalCbm: calcItem ? calcItem.exact.totalCbm.toString() : null,
            cbmShare: calcItem ? calcItem.exact.cbmShare.toString() : null,
            purchaseTotalCny: calcItem ? calcItem.exact.purchaseTotalCny.toString() : null,
            purchaseTotalUsd: calcItem ? calcItem.exact.purchaseTotalUsd.toString() : null,
            baseDeliveryUsd: calcItem ? calcItem.exact.baseDeliveryUsd.toString() : null,
            extraExpensesUsd: calcItem ? calcItem.exact.extraExpensesUsd.toString() : null,
            totalCostUsd: calcItem ? calcItem.exact.totalCostUsd.toString() : null,
            totalCostUzs: calcItem ? calcItem.exact.totalCostUzs.toString() : null,
            unitPricesExact: {
              purchaseCny: calcItem?.exact.unitPrices.purchaseCny?.toString() ?? null,
              purchaseUsd: calcItem?.exact.unitPrices.purchaseUsd?.toString() ?? null,
              landedUsd: calcItem?.exact.unitPrices.landedUsd?.toString() ?? null,
              landedUzs: calcItem?.exact.unitPrices.landedUzs?.toString() ?? null,
            },
            unitPricesDisplay: {
              purchaseCny: calcItem?.displayUnitPrices.purchaseCny?.toFixed(2) ?? null,
              purchaseUsd: calcItem?.displayUnitPrices.purchaseUsd?.toFixed(2) ?? null,
              landedUsd: calcItem?.displayUnitPrices.landedUsd?.toFixed(2) ?? null,
              landedUzs: calcItem?.displayUnitPrices.landedUzs?.toFixed(0) ?? null,
            },
            allocatedDisplay: calcItem
              ? {
                  purchaseCny: calcItem.allocated.purchaseCny.toFixed(2),
                  purchaseUsd: calcItem.allocated.purchaseUsd.toFixed(2),
                  baseDeliveryUsd: calcItem.allocated.baseDeliveryUsd.toFixed(2),
                  extraExpensesUsd: calcItem.allocated.extraExpensesUsd.toFixed(2),
                  totalCostUsd: calcItem.allocated.totalCostUsd.toFixed(2),
                  totalCostUzs: calcItem.allocated.totalCostUzs.toFixed(0),
                }
              : null,
          };
        });

        const snapshot: ShipmentRevisionSnapshot = {
          schemaVersion: 2,
          source: 'shipment_save',
          revisionNumber: nextRevisionNumber,
          savedAt: nowIso,
          shipment: shipmentRow,
          ratesSnapshot: {
            cnyPerUsd: shipmentRow.cny_usd_rate,
            cnyUsdUpdatedAt: shipmentRow.cny_usd_updated_at,
            uzsPerUsd: shipmentRow.usd_uzs_rate,
            usdUzsSource: shipmentRow.usd_uzs_source,
            usdUzsFetchedAt: shipmentRow.usd_uzs_fetched_at,
            usdUzsSourceDate: input.usdUzsSourceDate ?? null,
          },
          items: snapshotItems,
          expenses: expenseRows,
          totalsExact: {
            totalCbm: calculation.exact.totalCbm.toString(),
            totalBaseDeliveryUsd: calculation.exact.totalBaseDeliveryUsd.toString(),
            totalExtraExpensesUsd: calculation.exact.totalExtraExpensesUsd.toString(),
            totalPurchaseCny: calculation.exact.totalPurchaseCny.toString(),
            totalPurchaseUsd: calculation.exact.totalPurchaseUsd.toString(),
            totalCostUsd: calculation.exact.totalCostUsd.toString(),
            totalCostUzs: calculation.exact.totalCostUzs.toString(),
          },
          totalsDisplay: {
            totalCbmCard: calculation.totalsDisplay.totalCbmCard.toFixed(3),
            totalCbmDetail: calculation.totalsDisplay.totalCbmDetail.toFixed(6),
            totalPurchaseCny: calculation.totalsDisplay.totalPurchaseCny.toFixed(2),
            totalPurchaseUsd: calculation.totalsDisplay.totalPurchaseUsd.toFixed(2),
            totalBaseDeliveryUsd: calculation.totalsDisplay.totalBaseDeliveryUsd.toFixed(2),
            totalExtraExpensesUsd: calculation.totalsDisplay.totalExtraExpensesUsd.toFixed(2),
            totalCostUsd: calculation.totalsDisplay.totalCostUsd.toFixed(2),
            totalCostUzs: calculation.totalsDisplay.totalCostUzs.toFixed(0),
          },
        };

        const revisionRow: DbShipmentRevision = {
          id: `${shipmentRow.id}:rev:${nextRevisionNumber}`,
          user_id: validUserId,
          shipment_id: shipmentRow.id,
          revision_number: nextRevisionNumber,
          snapshot_json: JSON.stringify(snapshot),
          created_at: nowIso,
        };

        await db.shipment_revisions.add(revisionRow);
        existingRevisions.push(revisionRow);
      }

      const sortedRevisions = [...existingRevisions].sort(
        (a, b) => b.revision_number - a.revision_number
      );

      return {
        shipment: shipmentRow,
        items: itemRows,
        expenses: expenseRows,
        revisions: sortedRevisions,
        calculation,
      };
    }
  );
}

export async function duplicateShipment(
  userId: string,
  sourceShipmentId: string,
  options: { newTitle?: string; db?: CargoDatabase } = {}
): Promise<ShipmentDetails | null> {
  const validUserId = userIdSchema.parse(userId);
  const db = options.db ?? cargoDb;
  const source = await getShipmentDetails(validUserId, sourceShipmentId, { db });
  if (!source) {
    return null;
  }

  return upsertShipment(
    validUserId,
    {
      status: 'draft',
      title: options.newTitle?.trim() || `${source.shipment.title} (копия)`,
      shipmentDate: source.shipment.shipment_date,
      cargoRatePerCbm: source.shipment.cargo_rate_per_cbm,
      cnyUsdRate: source.shipment.cny_usd_rate,
      cnyUsdUpdatedAt: source.shipment.cny_usd_updated_at,
      usdUzsRate: source.shipment.usd_uzs_rate,
      usdUzsSource: source.shipment.usd_uzs_source,
      usdUzsFetchedAt: source.shipment.usd_uzs_fetched_at,
      notes: source.shipment.notes,
      items: source.items.map((item) => ({
        productId: item.product_id,
        supplierId: item.supplier_id,
        productName: item.product_name,
        categoryName: item.category_name,
        supplierName: item.supplier_name,
        boxesCount: item.boxes_count,
        unitsPerBox: item.units_per_box,
        boxCbm: item.box_cbm,
        unitPriceCny: item.unit_price_cny,
        boxLengthCm: item.box_length_cm ?? null,
        boxWidthCm: item.box_width_cm ?? null,
        boxHeightCm: item.box_height_cm ?? null,
        inputPriceCurrency: item.input_price_currency,
        inputPriceValue: item.input_price_value,
        sku: item.sku ?? null,
        weight_kg: item.weight_kg ?? null,
      })),
      expenses: source.expenses.map((exp) => ({
        title: exp.title,
        amount: exp.amount,
        currency: exp.currency,
      })),
    },
    db
  );
}

export async function softDeleteShipment(
  userId: string,
  shipmentId: string,
  db: CargoDatabase = cargoDb
): Promise<boolean> {
  const validUserId = userIdSchema.parse(userId);
  const nowIso = new Date().toISOString();

  return db.transaction(
    'rw',
    [db.shipments, db.shipment_items, db.shipment_expenses, db.sync_outbox, db.workspace_settings],
    async () => {
      const existing = await db.shipments.get(shipmentId);
      if (!existing || existing.user_id !== validUserId || existing.deleted_at !== null) {
        return false;
      }

      const deletedShipment: DbShipment = {
        ...existing,
        deleted_at: nowIso,
        updated_at: nowIso,
        version: existing.version + 1,
      };
      await db.shipments.put(deletedShipment);
      await enqueueOutboxMutation(
        {
          userId: validUserId,
          entityType: 'shipment',
          entityId: existing.id,
          operation: 'delete',
          baseVersion: existing.version,
          payload: deletedShipment,
        },
        db
      );

      const items = await db.shipment_items
        .where('shipment_id')
        .equals(shipmentId)
        .filter((row) => row.user_id === validUserId && row.deleted_at === null)
        .toArray();
      for (const item of items) {
        const deletedItem: DbShipmentItem = {
          ...item,
          deleted_at: nowIso,
          updated_at: nowIso,
          version: item.version + 1,
        };
        await db.shipment_items.put(deletedItem);
        await enqueueOutboxMutation(
          {
            userId: validUserId,
            entityType: 'shipment_item',
            entityId: item.id,
            operation: 'delete',
            baseVersion: item.version,
            payload: deletedItem,
          },
          db
        );
      }

      const expenses = await db.shipment_expenses
        .where('shipment_id')
        .equals(shipmentId)
        .filter((row) => row.user_id === validUserId && row.deleted_at === null)
        .toArray();
      for (const exp of expenses) {
        const deletedExp: DbShipmentExpense = {
          ...exp,
          deleted_at: nowIso,
          updated_at: nowIso,
          version: exp.version + 1,
        };
        await db.shipment_expenses.put(deletedExp);
        await enqueueOutboxMutation(
          {
            userId: validUserId,
            entityType: 'shipment_expense',
            entityId: exp.id,
            operation: 'delete',
            baseVersion: exp.version,
            payload: deletedExp,
          },
          db
        );
      }

      // Очищаем незавершённый черновик редактора, если он привязан к удаляемой поставке
      const draftSetting = await db.workspace_settings.get('shipment_editor_draft');
      if (
        draftSetting &&
        draftSetting.key === 'shipment_editor_draft' &&
        draftSetting.value[validUserId]?.shipmentId === shipmentId
      ) {
        const nextDraftMap = { ...draftSetting.value };
        delete nextDraftMap[validUserId];
        await db.workspace_settings.put({
          key: 'shipment_editor_draft',
          value: nextDraftMap,
          updated_at: nowIso,
        });
      }

      return true;
    }
  );
}
