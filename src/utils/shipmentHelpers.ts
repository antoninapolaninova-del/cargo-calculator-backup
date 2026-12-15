import { CalcDecimal, type CurrencyCode } from '../core/calculator';
import {
  cargoDb,
  type CargoDatabase,
  type DbCategory,
  type DbProduct,
  type DbShipment,
  type DbShipmentExpense,
  type DbShipmentItem,
  type DbShipmentRevision,
  type DbSupplier,
  type ShipmentEditorDraftItem,
  type ShipmentEditorDraftRecord,
  type ShipmentStatus,
} from '../db/cargoDb';
import type { ShipmentUpsertInput } from '../db/shipmentsRepo';
import {
  calculateShipmentWithLrm,
  type AdaptedShipmentCalculation,
} from '../services/shipmentCalculationAdapter';
import type { CbmPackageEntry, ExchangeRates } from '../types/cargo';
import { calculateUnitBoxCbm } from './cbm';

export type ShipmentStatusFilter = 'ALL' | 'saved' | 'draft';

export interface ShipmentListSummary {
  shipment: DbShipment;
  itemsCount: number;
  suppliersCount: number;
  revisionsCount: number;
  latestRevisionNumber: number;
  totalPurchaseUsd: number | null;
  totalPurchaseCny: number | null;
  searchableText: string;
}

export function createClientEntityId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function normalizeDecimalRaw(raw: string): string {
  return raw.trim().replace(/\s+/g, '').replace(',', '.');
}

export function parseNonNegativeDecimalString(raw: string): string | null {
  const normalized = normalizeDecimalRaw(raw);
  if (!normalized) {
    return null;
  }
  try {
    const d = new CalcDecimal(normalized);
    if (!d.isFinite() || d.lt(0)) {
      return null;
    }
    return d.toString();
  } catch {
    return null;
  }
}

export function parsePositiveDecimalString(raw: string): string | null {
  const normalized = normalizeDecimalRaw(raw);
  if (!normalized) {
    return null;
  }
  try {
    const d = new CalcDecimal(normalized);
    if (!d.isFinite() || d.lte(0)) {
      return null;
    }
    return d.toString();
  } catch {
    return null;
  }
}

/**
 * Переводит закупочную цену единицы товара из выбранной валюты ввода (CNY / USD / UZS)
 * в точное значение CNY через Decimal.js без промежуточного округления.
 */
export function convertItemPriceToCnyExact(
  amountRaw: string,
  currency: CurrencyCode,
  cnyUsdRateRaw: string,
  usdUzsRateRaw: string
): string | null {
  const amountStr = parseNonNegativeDecimalString(amountRaw);
  if (amountStr === null) {
    return null;
  }
  const amount = new CalcDecimal(amountStr);
  if (currency === 'CNY') {
    return amount.toString();
  }

  const cnyRateStr = parsePositiveDecimalString(cnyUsdRateRaw);
  if (!cnyRateStr) {
    return null;
  }
  const cnyRate = new CalcDecimal(cnyRateStr);

  if (currency === 'USD') {
    return amount.mul(cnyRate).toString();
  }

  const uzsRateStr = parsePositiveDecimalString(usdUzsRateRaw);
  if (!uzsRateStr) {
    return null;
  }
  const uzsRate = new CalcDecimal(uzsRateStr);
  return amount.div(uzsRate).mul(cnyRate).toString();
}

export function toCbmInputString(cbm: number): string {
  if (!Number.isFinite(cbm) || cbm <= 0) {
    return '';
  }
  return new CalcDecimal(cbm).toDecimalPlaces(6, CalcDecimal.ROUND_HALF_UP).toString();
}

export function createDraftItemFromProduct(
  product: DbProduct,
  categoriesById: ReadonlyMap<string, DbCategory>,
  suppliersById: ReadonlyMap<string, DbSupplier>
): ShipmentEditorDraftItem {
  const categoryName =
    (product.category_id ? categoriesById.get(product.category_id)?.name : undefined) ??
    product.category_name_cache ??
    null;
  const supplier = product.default_supplier_id
    ? suppliersById.get(product.default_supplier_id)
    : undefined;

  const hasDims =
    typeof product.default_length_cm === 'number' &&
    product.default_length_cm > 0 &&
    typeof product.default_width_cm === 'number' &&
    product.default_width_cm > 0 &&
    typeof product.default_height_cm === 'number' &&
    product.default_height_cm > 0;

  const computedCbm = hasDims
    ? calculateUnitBoxCbm(
        product.default_length_cm!,
        product.default_width_cm!,
        product.default_height_cm!
      )
    : null;

  const boxCbmRaw = product.default_box_cbm || (computedCbm !== null ? toCbmInputString(computedCbm) : '');
  const isManualOverride =
    computedCbm !== null &&
    boxCbmRaw !== '' &&
    Math.abs(computedCbm - Number(boxCbmRaw)) > 1e-7;

  const priceCurrency: CurrencyCode = product.default_price_currency ?? 'CNY';
  const priceValueRaw = product.default_price_value ?? product.default_price_cny ?? '';

  return {
    id: createClientEntityId(),
    productId: product.id,
    supplierId: supplier ? supplier.id : product.default_supplier_id ?? null,
    productName: product.name,
    categoryName,
    supplierName: supplier?.name ?? null,
    boxesCountRaw: '1',
    unitsPerBoxRaw: String(product.default_units_per_box > 0 ? product.default_units_per_box : 1),
    boxLengthRaw: product.default_length_cm ? String(product.default_length_cm) : '',
    boxWidthRaw: product.default_width_cm ? String(product.default_width_cm) : '',
    boxHeightRaw: product.default_height_cm ? String(product.default_height_cm) : '',
    boxCbmRaw,
    isManualCbmOverride: isManualOverride,
    priceCurrency,
    priceValueRaw,
    sku: product.default_sku ?? null,
    weight_kg: product.default_weight_kg ?? null,
  };
}

export function createDraftItemFromCbmEntry(entry: CbmPackageEntry): ShipmentEditorDraftItem {
  const computedCbm = calculateUnitBoxCbm(entry.lengthCm, entry.widthCm, entry.heightCm);
  return {
    id: createClientEntityId(),
    productId: null,
    supplierId: null,
    productName: entry.name,
    categoryName: null,
    supplierName: null,
    boxesCountRaw: String(entry.boxCount > 0 ? entry.boxCount : 1),
    unitsPerBoxRaw: String(entry.unitsPerBox && entry.unitsPerBox > 0 ? entry.unitsPerBox : 1),
    boxLengthRaw: String(entry.lengthCm),
    boxWidthRaw: String(entry.widthCm),
    boxHeightRaw: String(entry.heightCm),
    boxCbmRaw: toCbmInputString(computedCbm),
    isManualCbmOverride: false,
    priceCurrency: 'CNY',
    priceValueRaw: '',
    sku: null,
    weight_kg: null,
  };
}

export function createEmptyDraftItem(): ShipmentEditorDraftItem {
  return {
    id: createClientEntityId(),
    productId: null,
    supplierId: null,
    productName: '',
    categoryName: null,
    supplierName: null,
    boxesCountRaw: '1',
    unitsPerBoxRaw: '1',
    boxLengthRaw: '',
    boxWidthRaw: '',
    boxHeightRaw: '',
    boxCbmRaw: '',
    isManualCbmOverride: false,
    priceCurrency: 'CNY',
    priceValueRaw: '',
    sku: null,
    weight_kg: null,
  };
}

export function buildInitialEditorDraft(
  userId: string,
  rates: ExchangeRates
): ShipmentEditorDraftRecord {
  const todayIso = new Date().toISOString().slice(0, 10);
  return {
    userId,
    shipmentId: null,
    originalStatus: null,
    originalVersion: null,
    title: '',
    shipmentDate: todayIso,
    cargoRateRaw: '',
    cnyUsdRateRaw: rates.cnyPerUsd ? String(rates.cnyPerUsd) : '',
    cnyUsdUpdatedAt: rates.cnyUsdUpdatedAt,
    usdUzsRateRaw: rates.uzsPerUsd ? String(rates.uzsPerUsd) : '',
    usdUzsSource: rates.usdUzsSource,
    usdUzsFetchedAt: rates.usdUzsFetchedAt,
    usdUzsSourceDate: rates.usdUzsSourceDate,
    notes: '',
    items: [createEmptyDraftItem()],
    expenses: [],
    savedAt: new Date().toISOString(),
  };
}

export function buildEditorDraftFromShipment(
  userId: string,
  shipment: DbShipment,
  items: DbShipmentItem[],
  expenses: DbShipmentExpense[]
): ShipmentEditorDraftRecord {
  const draftItems: ShipmentEditorDraftItem[] = items.map((item) => {
    const hasDims =
      typeof item.box_length_cm === 'number' &&
      item.box_length_cm > 0 &&
      typeof item.box_width_cm === 'number' &&
      item.box_width_cm > 0 &&
      typeof item.box_height_cm === 'number' &&
      item.box_height_cm > 0;
    const expectedCbm = hasDims
      ? calculateUnitBoxCbm(item.box_length_cm!, item.box_width_cm!, item.box_height_cm!)
      : null;
    const isManualOverride =
      expectedCbm !== null && Math.abs(expectedCbm - Number(item.box_cbm)) > 1e-7;

    return {
      id: item.id,
      productId: item.product_id,
      supplierId: item.supplier_id,
      productName: item.product_name,
      categoryName: item.category_name,
      supplierName: item.supplier_name,
      boxesCountRaw: String(item.boxes_count),
      unitsPerBoxRaw: String(item.units_per_box),
      boxLengthRaw: item.box_length_cm ? String(item.box_length_cm) : '',
      boxWidthRaw: item.box_width_cm ? String(item.box_width_cm) : '',
      boxHeightRaw: item.box_height_cm ? String(item.box_height_cm) : '',
      boxCbmRaw: item.box_cbm,
      isManualCbmOverride: isManualOverride,
      priceCurrency: item.input_price_currency ?? 'CNY',
      priceValueRaw: item.input_price_value ?? item.unit_price_cny,
      sku: item.sku ?? null,
      weight_kg: item.weight_kg ?? null,
    };
  });

  return {
    userId,
    shipmentId: shipment.id,
    originalStatus: shipment.status,
    originalVersion: shipment.version,
    title: shipment.title,
    shipmentDate: shipment.shipment_date ?? '',
    cargoRateRaw: shipment.cargo_rate_per_cbm,
    cnyUsdRateRaw: shipment.cny_usd_rate ?? '',
    cnyUsdUpdatedAt: shipment.cny_usd_updated_at,
    usdUzsRateRaw: shipment.usd_uzs_rate ?? '',
    usdUzsSource: shipment.usd_uzs_source,
    usdUzsFetchedAt: shipment.usd_uzs_fetched_at,
    usdUzsSourceDate: null,
    notes: shipment.notes,
    items: draftItems.length > 0 ? draftItems : [createEmptyDraftItem()],
    expenses: expenses.map((exp) => ({
      id: exp.id,
      title: exp.title,
      amountRaw: exp.amount,
      currency: exp.currency,
    })),
    savedAt: new Date().toISOString(),
  };
}

export function buildShipmentSummaries(
  shipments: DbShipment[],
  allItems: DbShipmentItem[],
  allRevisions: DbShipmentRevision[]
): ShipmentListSummary[] {
  const itemsByShipment = new Map<string, DbShipmentItem[]>();
  for (const item of allItems) {
    if (item.deleted_at !== null) {
      continue;
    }
    const list = itemsByShipment.get(item.shipment_id) ?? [];
    list.push(item);
    itemsByShipment.set(item.shipment_id, list);
  }

  const revisionsByShipment = new Map<string, DbShipmentRevision[]>();
  for (const rev of allRevisions) {
    const list = revisionsByShipment.get(rev.shipment_id) ?? [];
    list.push(rev);
    revisionsByShipment.set(rev.shipment_id, list);
  }

  return shipments.map((shipment) => {
    const items = itemsByShipment.get(shipment.id) ?? [];
    const revisions = revisionsByShipment.get(shipment.id) ?? [];
    const supplierKeys = new Set<string>();
    let totalPurchaseCnyDec = new CalcDecimal(0);

    for (const item of items) {
      if (item.supplier_id) {
        supplierKeys.add(`id:${item.supplier_id}`);
      } else if (item.supplier_name && item.supplier_name.trim()) {
        supplierKeys.add(`name:${item.supplier_name.trim().toLowerCase()}`);
      }
      try {
        const units = new CalcDecimal(item.boxes_count).mul(item.units_per_box);
        totalPurchaseCnyDec = totalPurchaseCnyDec.plus(units.mul(item.unit_price_cny));
      } catch {
        // Игнорируем некорректные черновые числа
      }
    }

    let totalPurchaseUsd: number | null = null;
    let totalPurchaseCny: number | null = null;
    if (items.length > 0) {
      totalPurchaseCny = totalPurchaseCnyDec.toDecimalPlaces(2, CalcDecimal.ROUND_HALF_UP).toNumber();
      if (shipment.cny_usd_rate) {
        try {
          const cnyRate = new CalcDecimal(shipment.cny_usd_rate);
          if (cnyRate.gt(0)) {
            totalPurchaseUsd = totalPurchaseCnyDec
              .div(cnyRate)
              .toDecimalPlaces(2, CalcDecimal.ROUND_HALF_UP)
              .toNumber();
          }
        } catch {
          totalPurchaseUsd = null;
        }
      }
    }

    const latestRevisionNumber = revisions.reduce(
      (max, rev) => (rev.revision_number > max ? rev.revision_number : max),
      0
    );

    const searchableText = [
      shipment.title,
      shipment.shipment_date ?? '',
      shipment.notes,
      ...items.map((i) => i.product_name),
      ...items.map((i) => i.sku ?? ''),
      ...items.map((i) => i.supplier_name ?? ''),
      ...items.map((i) => i.category_name ?? ''),
    ]
      .filter(Boolean)
      .join(' ')
      .toLocaleLowerCase('ru-RU');

    return {
      shipment,
      itemsCount: items.length,
      suppliersCount: supplierKeys.size,
      revisionsCount: revisions.length,
      latestRevisionNumber,
      totalPurchaseUsd,
      totalPurchaseCny,
      searchableText,
    };
  });
}

export function filterShipmentSummaries(
  summaries: ShipmentListSummary[],
  options: { searchQuery: string; statusFilter: ShipmentStatusFilter }
): ShipmentListSummary[] {
  const q = options.searchQuery.trim().toLocaleLowerCase('ru-RU');
  return summaries.filter((summary) => {
    if (options.statusFilter !== 'ALL' && summary.shipment.status !== options.statusFilter) {
      return false;
    }
    if (!q) {
      return true;
    }
    return summary.searchableText.includes(q);
  });
}

export async function loadShipmentEditorDraft(
  userId: string,
  db: CargoDatabase = cargoDb
): Promise<ShipmentEditorDraftRecord | null> {
  const setting = await db.workspace_settings.get('shipment_editor_draft');
  if (!setting || setting.key !== 'shipment_editor_draft') {
    return null;
  }
  const entry = setting.value[userId];
  return entry ?? null;
}

export async function saveShipmentEditorDraft(
  userId: string,
  draft: ShipmentEditorDraftRecord,
  db: CargoDatabase = cargoDb
): Promise<void> {
  const nowIso = new Date().toISOString();
  await db.transaction('rw', db.workspace_settings, async () => {
    const existing = await db.workspace_settings.get('shipment_editor_draft');
    const currentMap: Record<string, ShipmentEditorDraftRecord> =
      existing && existing.key === 'shipment_editor_draft' ? { ...existing.value } : {};
    currentMap[userId] = { ...draft, userId, savedAt: nowIso };
    await db.workspace_settings.put({
      key: 'shipment_editor_draft',
      value: currentMap,
      updated_at: nowIso,
    });
  });
}

export async function clearShipmentEditorDraft(
  userId: string,
  db: CargoDatabase = cargoDb
): Promise<void> {
  const nowIso = new Date().toISOString();
  await db.transaction('rw', db.workspace_settings, async () => {
    const existing = await db.workspace_settings.get('shipment_editor_draft');
    if (!existing || existing.key !== 'shipment_editor_draft') {
      return;
    }
    if (!(userId in existing.value)) {
      return;
    }
    const nextMap = { ...existing.value };
    delete nextMap[userId];
    await db.workspace_settings.put({
      key: 'shipment_editor_draft',
      value: nextMap,
      updated_at: nowIso,
    });
  });
}

function parsePositiveIntOrNull(raw: string): number | null {
  const normalized = normalizeDecimalRaw(raw);
  if (!normalized) {
    return null;
  }
  const num = Number(normalized);
  if (!Number.isInteger(num) || num <= 0) {
    return null;
  }
  return num;
}

function parseNonNegativeIntOrNull(raw: string): number | null {
  const normalized = normalizeDecimalRaw(raw);
  if (!normalized) {
    return null;
  }
  const num = Number(normalized);
  if (!Number.isInteger(num) || num < 0) {
    return null;
  }
  return num;
}

function parseOptionalPositiveNumber(raw: string): number | null {
  const str = parsePositiveDecimalString(raw);
  return str !== null ? Number(str) : null;
}

export interface LiveDraftCalculationResult {
  calculation: AdaptedShipmentCalculation | null;
  reason: string | null;
}

export function computeDraftCalculation(
  draft: ShipmentEditorDraftRecord
): LiveDraftCalculationResult {
  const cnyRate = parsePositiveDecimalString(draft.cnyUsdRateRaw);
  const uzsRate = parsePositiveDecimalString(draft.usdUzsRateRaw);
  if (!cnyRate || !uzsRate) {
    return {
      calculation: null,
      reason: 'Задайте положительные курсы CNY/USD и USD/UZS для расчёта себестоимости.',
    };
  }

  const cargoRate =
    draft.cargoRateRaw.trim() === ''
      ? '0'
      : parseNonNegativeDecimalString(draft.cargoRateRaw);
  if (cargoRate === null) {
    return {
      calculation: null,
      reason: 'Тариф доставки (USD/CBM) должен быть неотрицательным числом.',
    };
  }

  const preparedItems = [];
  for (let i = 0; i < draft.items.length; i++) {
    const item = draft.items[i];
    const boxes = parseNonNegativeIntOrNull(item.boxesCountRaw);
    const units = parseNonNegativeIntOrNull(item.unitsPerBoxRaw);
    const cbm =
      item.boxCbmRaw.trim() === '' ? '0' : parseNonNegativeDecimalString(item.boxCbmRaw);
    const unitPriceCny =
      item.priceValueRaw.trim() === ''
        ? '0'
        : convertItemPriceToCnyExact(
            item.priceValueRaw,
            item.priceCurrency,
            cnyRate,
            uzsRate
          );

    if (boxes === null || units === null || cbm === null || unitPriceCny === null) {
      return {
        calculation: null,
        reason: `Проверьте числовые параметры в позиции №${i + 1}.`,
      };
    }

    preparedItems.push({
      id: item.id,
      productId: item.productId,
      supplierId: item.supplierId,
      productName: item.productName.trim() || `Позиция ${i + 1}`,
      categoryName: item.categoryName,
      supplierName: item.supplierName,
      boxesCount: boxes,
      unitsPerBox: units,
      boxCbm: cbm,
      unitPriceCny,
    });
  }

  const preparedExpenses = [];
  for (let i = 0; i < draft.expenses.length; i++) {
    const exp = draft.expenses[i];
    if (exp.title.trim() === '' && exp.amountRaw.trim() === '') {
      continue;
    }
    const amount =
      exp.amountRaw.trim() === '' ? '0' : parseNonNegativeDecimalString(exp.amountRaw);
    if (amount === null) {
      return {
        calculation: null,
        reason: `Некорректная сумма в дополнительном расходе №${i + 1}.`,
      };
    }
    preparedExpenses.push({
      id: exp.id,
      title: exp.title.trim() || `Расход ${i + 1}`,
      amount,
      currency: exp.currency,
    });
  }

  const calculation = calculateShipmentWithLrm({
    cargoRatePerCbm: cargoRate,
    cnyUsdRate: cnyRate,
    usdUzsRate: uzsRate,
    items: preparedItems,
    expenses: preparedExpenses,
  });

  return { calculation, reason: null };
}

export function buildUpsertInputFromDraft(
  draft: ShipmentEditorDraftRecord,
  targetStatus: ShipmentStatus
): ShipmentUpsertInput {
  const cnyRate = parsePositiveDecimalString(draft.cnyUsdRateRaw);
  const uzsRate = parsePositiveDecimalString(draft.usdUzsRateRaw);
  const cargoRate =
    draft.cargoRateRaw.trim() === ''
      ? targetStatus === 'draft'
        ? '0'
        : null
      : parseNonNegativeDecimalString(draft.cargoRateRaw);

  if (targetStatus === 'saved') {
    if (!draft.title.trim()) {
      throw new Error('Укажите название или номер поставки.');
    }
    if (cargoRate === null) {
      throw new Error('Укажите корректный тариф доставки (USD/CBM).');
    }
    if (!cnyRate) {
      throw new Error('Укажите положительный курс CNY/USD (сколько CNY за 1 USD).');
    }
    if (!uzsRate) {
      throw new Error('Укажите положительный курс USD/UZS (сколько UZS за 1 USD).');
    }
    if (draft.items.length === 0) {
      throw new Error('Добавьте хотя бы одну позицию товара.');
    }
  } else if (draft.cargoRateRaw.trim() !== '' && cargoRate === null) {
    throw new Error('Тариф доставки (USD/CBM) должен быть неотрицательным числом.');
  }

  const items = draft.items.map((item, idx) => {
    const label = item.productName.trim() || `Позиция №${idx + 1}`;
    const len = item.boxLengthRaw.trim() !== '' ? parseOptionalPositiveNumber(item.boxLengthRaw) : null;
    const wid = item.boxWidthRaw.trim() !== '' ? parseOptionalPositiveNumber(item.boxWidthRaw) : null;
    const hei = item.boxHeightRaw.trim() !== '' ? parseOptionalPositiveNumber(item.boxHeightRaw) : null;

    const hasAnyDim =
      item.boxLengthRaw.trim() !== '' ||
      item.boxWidthRaw.trim() !== '' ||
      item.boxHeightRaw.trim() !== '';
    if (hasAnyDim && (len === null || wid === null || hei === null)) {
      throw new Error(
        `"${label}": укажите все три положительных габарита (Д, Ш, В) или очистите габариты.`
      );
    }

    const skuNormalized = item.sku?.trim() ? item.sku.trim() : null;
    const rawWeight = item.weight_kg ?? '';
    let weightKgNormalized: string | null = null;
    if (rawWeight.trim() !== '') {
      const parsedWeight = parseNonNegativeDecimalString(rawWeight);
      if (parsedWeight === null) {
        throw new Error(`"${label}": вес (weight_kg) должен быть неотрицательным числом.`);
      }
      weightKgNormalized = parsedWeight;
    }

    if (targetStatus === 'saved') {
      if (!item.productName.trim()) {
        throw new Error(`Позиция №${idx + 1}: укажите название товара.`);
      }
      const boxes = parsePositiveIntOrNull(item.boxesCountRaw);
      if (boxes === null) {
        throw new Error(`"${label}": количество коробок должно быть целым числом больше 0.`);
      }
      const units = parsePositiveIntOrNull(item.unitsPerBoxRaw);
      if (units === null) {
        throw new Error(`"${label}": количество единиц в коробке должно быть целым числом больше 0.`);
      }
      const cbm = parsePositiveDecimalString(item.boxCbmRaw);
      if (!cbm) {
        throw new Error(`"${label}": объём CBM одной коробки должен быть больше 0.`);
      }
      const priceInput = parseNonNegativeDecimalString(item.priceValueRaw);
      if (priceInput === null) {
        throw new Error(`"${label}": укажите корректную закупочную цену.`);
      }
      const unitPriceCny = convertItemPriceToCnyExact(
        priceInput,
        item.priceCurrency,
        cnyRate!,
        uzsRate!
      );
      if (unitPriceCny === null) {
        throw new Error(`"${label}": не удалось перевести закупочную цену в CNY.`);
      }

      return {
        id: item.id,
        productId: item.productId,
        supplierId: item.supplierId,
        productName: item.productName.trim(),
        categoryName: item.categoryName,
        supplierName: item.supplierName,
        boxesCount: boxes,
        unitsPerBox: units,
        boxCbm: cbm,
        unitPriceCny,
        boxLengthCm: len,
        boxWidthCm: wid,
        boxHeightCm: hei,
        inputPriceCurrency: item.priceCurrency,
        inputPriceValue: priceInput,
        sku: skuNormalized,
        weight_kg: weightKgNormalized,
      };
    }

    // Черновой режим
    const boxesDraft =
      item.boxesCountRaw.trim() === '' ? 0 : parseNonNegativeIntOrNull(item.boxesCountRaw);
    if (boxesDraft === null) {
      throw new Error(`"${label}": количество коробок должно быть целым неотрицательным числом.`);
    }
    const unitsDraft =
      item.unitsPerBoxRaw.trim() === '' ? 0 : parseNonNegativeIntOrNull(item.unitsPerBoxRaw);
    if (unitsDraft === null) {
      throw new Error(`"${label}": количество штук в коробке должно быть целым неотрицательным числом.`);
    }
    const cbmDraft =
      item.boxCbmRaw.trim() === '' ? '0' : parseNonNegativeDecimalString(item.boxCbmRaw);
    if (cbmDraft === null) {
      throw new Error(`"${label}": некорректное значение CBM.`);
    }
    const priceInputDraft =
      item.priceValueRaw.trim() === ''
        ? null
        : parseNonNegativeDecimalString(item.priceValueRaw);
    if (item.priceValueRaw.trim() !== '' && priceInputDraft === null) {
      throw new Error(`"${label}": некорректная закупочная цена.`);
    }

    let unitPriceCnyDraft = '0';
    if (priceInputDraft !== null) {
      const converted = convertItemPriceToCnyExact(
        priceInputDraft,
        item.priceCurrency,
        cnyRate ?? '',
        uzsRate ?? ''
      );
      unitPriceCnyDraft = converted ?? '0';
    }

    return {
      id: item.id,
      productId: item.productId,
      supplierId: item.supplierId,
      productName: item.productName.trim(),
      categoryName: item.categoryName,
      supplierName: item.supplierName,
      boxesCount: boxesDraft,
      unitsPerBox: unitsDraft,
      boxCbm: cbmDraft,
      unitPriceCny: unitPriceCnyDraft,
      boxLengthCm: len,
      boxWidthCm: wid,
      boxHeightCm: hei,
      inputPriceCurrency: item.priceCurrency,
      inputPriceValue: priceInputDraft,
      sku: skuNormalized,
      weight_kg: weightKgNormalized,
    };
  });

  const expenses = draft.expenses
    .filter((exp) => !(exp.title.trim() === '' && exp.amountRaw.trim() === ''))
    .map((exp, idx) => {
      const title = exp.title.trim();
      if (targetStatus === 'saved' && !title) {
        throw new Error(`Доп. расход №${idx + 1}: укажите название статьи расхода.`);
      }
      const amount =
        exp.amountRaw.trim() === ''
          ? targetStatus === 'draft'
            ? '0'
            : null
          : parseNonNegativeDecimalString(exp.amountRaw);
      if (amount === null) {
        throw new Error(`Расход "${title || idx + 1}": укажите неотрицательную сумму.`);
      }
      return {
        id: exp.id,
        title: title || `Расход ${idx + 1}`,
        amount,
        currency: exp.currency,
      };
    });

  return {
    id: draft.shipmentId ?? undefined,
    status: targetStatus,
    title: draft.title.trim(),
    shipmentDate: draft.shipmentDate.trim() || null,
    cargoRatePerCbm: cargoRate ?? '0',
    cnyUsdRate: cnyRate,
    cnyUsdUpdatedAt: draft.cnyUsdUpdatedAt,
    usdUzsRate: uzsRate,
    usdUzsSource: draft.usdUzsSource,
    usdUzsFetchedAt: draft.usdUzsFetchedAt,
    usdUzsSourceDate: draft.usdUzsSourceDate,
    notes: draft.notes.trim(),
    items,
    expenses,
  };
}

