import type { DbCategory, DbProduct, DbSupplier } from '../db/cargoDb';
import { normalizeFullWidthChars } from '../core/invoiceImportSchema';
import type {
  CatalogProductMatch,
  CatalogSupplierMatch,
  RawExtractedInvoiceItem,
} from '../types/invoiceImport';

export interface UserCatalogSnapshot {
  userId: string;
  products: DbProduct[];
  suppliers: DbSupplier[];
  categories: DbCategory[];
}

/**
 * Нормализует строку для сопоставления на китайском, английском и русском языках:
 * сохраняет иероглифы CJK, латиницу, кириллицу и цифры.
 */
export function normalizeCatalogMatchText(raw: string | null | undefined): string {
  if (!raw) {
    return '';
  }
  return normalizeFullWidthChars(raw)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Компактная нормализация для артикулов (SKU): убирает пробелы, дефисы, слэши.
 */
export function normalizeSkuToken(raw: string | null | undefined): string {
  if (!raw) {
    return '';
  }
  return normalizeFullWidthChars(raw)
    .toUpperCase()
    .replace(/[^A-Z0-9\u4E00-\u9FFF]+/g, '')
    .trim();
}

function tokenize(normalized: string): string[] {
  if (!normalized) {
    return [];
  }
  return normalized.split(' ').filter((token) => token.length >= 2 || /[\u4E00-\u9FFF]/.test(token));
}

function computeTokenJaccard(a: string, b: string): number {
  const tokensA = new Set(tokenize(a));
  const tokensB = new Set(tokenize(b));
  if (tokensA.size === 0 || tokensB.size === 0) {
    return 0;
  }
  let intersection = 0;
  for (const token of tokensA) {
    if (tokensB.has(token)) {
      intersection += 1;
    }
  }
  const union = tokensA.size + tokensB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function scoreTextSimilarity(queryRaw: string, targetRaw: string): {
  score: number;
  reason: string | null;
} {
  const q = normalizeCatalogMatchText(queryRaw);
  const t = normalizeCatalogMatchText(targetRaw);
  if (!q || !t) {
    return { score: 0, reason: null };
  }
  if (q === t) {
    return { score: 1, reason: 'Точное совпадение названия' };
  }
  if (q.length >= 3 && t.length >= 3 && (t.includes(q) || q.includes(t))) {
    const shorter = Math.min(q.length, t.length);
    const longer = Math.max(q.length, t.length);
    const ratio = shorter / longer;
    if (ratio >= 0.45) {
      return {
        score: Number((0.72 + ratio * 0.2).toFixed(3)),
        reason: 'Частичное совпадение названия',
      };
    }
  }
  const jaccard = computeTokenJaccard(q, t);
  if (jaccard >= 0.5) {
    return {
      score: Number((0.5 + jaccard * 0.35).toFixed(3)),
      reason: 'Совпадение ключевых слов',
    };
  }
  return { score: 0, reason: null };
}

/**
 * Возвращает отфильтрованный срез справочников строго для активного userId
 * (исключая записи других пользователей и мягко удалённые записи).
 */
export function filterCatalogByUser(catalog: UserCatalogSnapshot): UserCatalogSnapshot {
  return {
    userId: catalog.userId,
    products: catalog.products.filter(
      (p) => p.user_id === catalog.userId && p.deleted_at === null
    ),
    suppliers: catalog.suppliers.filter(
      (s) => s.user_id === catalog.userId && s.deleted_at === null
    ),
    categories: catalog.categories.filter(
      (c) => c.user_id === catalog.userId && c.deleted_at === null
    ),
  };
}

export function matchSupplierInCatalog(
  supplierName: string | null | undefined,
  catalog: UserCatalogSnapshot | null | undefined
): CatalogSupplierMatch | null {
  if (!supplierName || !supplierName.trim() || !catalog) {
    return null;
  }

  const scoped = filterCatalogByUser(catalog);
  let best: CatalogSupplierMatch | null = null;

  for (const supplier of scoped.suppliers) {
    const { score, reason } = scoreTextSimilarity(supplierName, supplier.name);
    if (score >= 0.6 && (!best || score > best.score)) {
      best = {
        supplierId: supplier.id,
        supplierName: supplier.name,
        score,
        reasons: reason ? [reason] : [],
      };
    }
  }

  return best;
}

export function matchProductInCatalog(
  item: RawExtractedInvoiceItem,
  catalog: UserCatalogSnapshot | null | undefined,
  matchedSupplierId?: string | null
): CatalogProductMatch | null {
  if (!catalog) {
    return null;
  }

  const scoped = filterCatalogByUser(catalog);
  if (scoped.products.length === 0) {
    return null;
  }

  const categoriesById = new Map(scoped.categories.map((c) => [c.id, c]));
  const suppliersById = new Map(scoped.suppliers.map((s) => [s.id, s]));

  const skuToken = normalizeSkuToken(item.sku);
  const candidateNames = [item.translatedName, item.originalName].filter(
    (v): v is string => typeof v === 'string' && v.trim().length > 0
  );

  let best: CatalogProductMatch | null = null;

  for (const product of scoped.products) {
    let score = 0;
    const reasons: string[] = [];

    // 1. Проверка совпадения артикула SKU в default_sku, названии или примечаниях товара каталога
    if (skuToken.length >= 3) {
      const productDefaultSku = normalizeSkuToken(product.default_sku);
      if (productDefaultSku && productDefaultSku === skuToken) {
        score = Math.max(score, 0.98);
        reasons.push(`Точное совпадение артикула в каталоге (${item.sku?.trim()})`);
      } else {
        const productNameSku = normalizeSkuToken(product.name);
        const productNotesSku = normalizeSkuToken(product.notes);
        if (productNameSku.includes(skuToken) || productNotesSku.includes(skuToken)) {
          score = Math.max(score, 0.94);
          reasons.push(`Совпадение артикула (${item.sku?.trim()})`);
        }
      }
    }

    // 2. Проверка совпадения названия (оригинального CN/EN и переведённого)
    for (const candidateName of candidateNames) {
      const sim = scoreTextSimilarity(candidateName, product.name);
      if (sim.score > score) {
        score = sim.score;
        if (sim.reason && !reasons.includes(sim.reason)) {
          reasons.push(sim.reason);
        }
      }
    }

    // 3. Небольшой бонус, если товар привязан к совпавшему поставщику
    if (
      score >= 0.5 &&
      matchedSupplierId &&
      product.default_supplier_id === matchedSupplierId
    ) {
      score = Math.min(1, Number((score + 0.06).toFixed(3)));
      reasons.push('Совпадает поставщик по умолчанию');
    }

    if (score < 0.6) {
      continue;
    }

    if (!best || score > best.score) {
      const category = product.category_id ? categoriesById.get(product.category_id) : undefined;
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

      const parsedCbm = Number(product.default_box_cbm);
      const catalogBoxCbm =
        Number.isFinite(parsedCbm) && parsedCbm > 0 ? product.default_box_cbm : null;

      best = {
        productId: product.id,
        productName: product.name,
        supplierId: supplier?.id ?? product.default_supplier_id ?? null,
        supplierName: supplier?.name ?? null,
        categoryId: category?.id ?? product.category_id ?? null,
        categoryName: category?.name ?? product.category_name_cache ?? null,
        score,
        reasons,
        catalogBoxCbm,
        catalogUnitsPerBox:
          product.default_units_per_box > 0 ? product.default_units_per_box : null,
        catalogDimensionsCm: hasDims
          ? {
              lengthCm: product.default_length_cm!,
              widthCm: product.default_width_cm!,
              heightCm: product.default_height_cm!,
            }
          : null,
      };
    }
  }

  return best;
}
