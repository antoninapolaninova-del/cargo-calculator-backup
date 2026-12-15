import type { DbCategory, DbProduct, DbSupplier } from '../db/cargoDb';
import type { CurrencyCode } from '../types/cargo';
import { parseDecimalInput } from './format';

export const FILTER_ALL = 'ALL';
export const FILTER_NONE = 'NONE';

export interface ProductFilterOptions {
  searchQuery: string;
  categoryFilter: string;
  supplierFilter: string;
  categoryNameById?: ReadonlyMap<string, string>;
  supplierNameById?: ReadonlyMap<string, string>;
}

function normalizeQuery(query: string): string {
  return query.trim().toLocaleLowerCase('ru-RU');
}

export function resolveProductDisplayPrice(product: DbProduct): {
  amount: number | null;
  currency: CurrencyCode;
} {
  const currency: CurrencyCode = product.default_price_currency ?? 'CNY';
  const raw = product.default_price_value ?? product.default_price_cny ?? null;
  if (raw === null || raw === '') {
    return { amount: null, currency };
  }
  const parsed = parseDecimalInput(raw);
  return { amount: parsed, currency };
}

export function filterCategories(categories: DbCategory[], searchQuery: string): DbCategory[] {
  const q = normalizeQuery(searchQuery);
  if (!q) {
    return categories;
  }
  return categories.filter((category) => category.name.toLocaleLowerCase('ru-RU').includes(q));
}

export function filterSuppliers(suppliers: DbSupplier[], searchQuery: string): DbSupplier[] {
  const q = normalizeQuery(searchQuery);
  if (!q) {
    return suppliers;
  }
  return suppliers.filter((supplier) => {
    const haystack = [supplier.name, supplier.contact_info, supplier.notes]
      .filter(Boolean)
      .join(' ')
      .toLocaleLowerCase('ru-RU');
    return haystack.includes(q);
  });
}

export function filterProducts(
  products: DbProduct[],
  options: ProductFilterOptions
): DbProduct[] {
  const q = normalizeQuery(options.searchQuery);
  const { categoryFilter, supplierFilter, categoryNameById, supplierNameById } = options;

  return products.filter((product) => {
    if (categoryFilter === FILTER_NONE) {
      if (product.category_id !== null && product.category_id !== '') {
        return false;
      }
    } else if (categoryFilter !== FILTER_ALL) {
      if (product.category_id !== categoryFilter) {
        return false;
      }
    }

    if (supplierFilter === FILTER_NONE) {
      if (product.default_supplier_id !== null && product.default_supplier_id !== '') {
        return false;
      }
    } else if (supplierFilter !== FILTER_ALL) {
      if (product.default_supplier_id !== supplierFilter) {
        return false;
      }
    }

    if (!q) {
      return true;
    }

    const categoryName =
      (product.category_id ? categoryNameById?.get(product.category_id) : undefined) ??
      product.category_name_cache ??
      '';
    const supplierName =
      (product.default_supplier_id ? supplierNameById?.get(product.default_supplier_id) : undefined) ??
      '';

    const haystack = [product.name, categoryName, supplierName, product.notes ?? '']
      .filter(Boolean)
      .join(' ')
      .toLocaleLowerCase('ru-RU');

    return haystack.includes(q);
  });
}
