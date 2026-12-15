import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  Box,
  Check,
  FolderTree,
  Package,
  Pencil,
  Plus,
  Search,
  Trash2,
  Truck,
  X,
} from 'lucide-react';
import type { DbCategory, DbProduct, DbSupplier } from '../db/cargoDb';
import {
  listCategories,
  listProducts,
  listSuppliers,
  softDeleteCategory,
  softDeleteProduct,
  softDeleteSupplier,
  upsertCategory,
  upsertProduct,
  upsertSupplier,
} from '../db/catalogRepo';
import type {
  CatalogProductPrefill,
  CbmPackageEntry,
  CurrencyCode,
  WorkspaceTab,
} from '../types/cargo';
import {
  FILTER_ALL,
  FILTER_NONE,
  filterCategories,
  filterProducts,
  filterSuppliers,
  resolveProductDisplayPrice,
} from '../utils/catalogFilter';
import { calculateUnitBoxCbm } from '../utils/cbm';
import { formatCbm, formatCurrencyValue, parseDecimalInput } from '../utils/format';

type CatalogSection = 'products' | 'suppliers' | 'categories';

interface CatalogViewProps {
  userId: string;
  cbmEntries: CbmPackageEntry[];
  productPrefill: CatalogProductPrefill | null;
  onClearProductPrefill: () => void;
  onNavigate: (tab: WorkspaceTab) => void;
}

interface ProductFormState {
  id: string | null;
  name: string;
  categoryId: string;
  defaultSupplierId: string;
  priceCurrency: CurrencyCode;
  priceValueRaw: string;
  lengthRaw: string;
  widthRaw: string;
  heightRaw: string;
  unitsPerBoxRaw: string;
  boxCbmRaw: string;
  isManualCbmOverride: boolean;
  notes: string;
}

interface SupplierFormState {
  id: string | null;
  name: string;
  contactInfo: string;
  notes: string;
}

interface CategoryFormState {
  id: string | null;
  name: string;
}

function createEmptyProductForm(): ProductFormState {
  return {
    id: null,
    name: '',
    categoryId: '',
    defaultSupplierId: '',
    priceCurrency: 'CNY',
    priceValueRaw: '',
    lengthRaw: '',
    widthRaw: '',
    heightRaw: '',
    unitsPerBoxRaw: '1',
    boxCbmRaw: '',
    isManualCbmOverride: false,
    notes: '',
  };
}

function createEmptySupplierForm(): SupplierFormState {
  return {
    id: null,
    name: '',
    contactInfo: '',
    notes: '',
  };
}

function createEmptyCategoryForm(): CategoryFormState {
  return {
    id: null,
    name: '',
  };
}

function toCbmString(cbm: number): string {
  if (!Number.isFinite(cbm) || cbm <= 0) {
    return '';
  }
  return String(Number(cbm.toFixed(6)));
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return fallback;
}

export function CatalogView({
  userId,
  cbmEntries,
  productPrefill,
  onClearProductPrefill,
  onNavigate,
}: CatalogViewProps) {
  const [activeSection, setActiveSection] = useState<CatalogSection>('products');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Реактивная загрузка справочников с жёсткой изоляцией по user_id
  const categories = useLiveQuery(() => listCategories(userId), [userId]);
  const suppliers = useLiveQuery(() => listSuppliers(userId), [userId]);
  const products = useLiveQuery(() => listProducts(userId), [userId]);

  const safeCategories = categories ?? [];
  const safeSuppliers = suppliers ?? [];
  const safeProducts = products ?? [];
  const isLoading = categories === undefined || suppliers === undefined || products === undefined;

  // Фильтры и поиск
  const [productSearch, setProductSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>(FILTER_ALL);
  const [supplierFilter, setSupplierFilter] = useState<string>(FILTER_ALL);
  const [supplierSearch, setSupplierSearch] = useState('');
  const [categorySearch, setCategorySearch] = useState('');

  // Формы CRUD
  const [isProductFormOpen, setIsProductFormOpen] = useState(false);
  const [productForm, setProductForm] = useState<ProductFormState>(createEmptyProductForm);
  const [productFormError, setProductFormError] = useState<string | null>(null);
  const [isSavingProduct, setIsSavingProduct] = useState(false);
  const [confirmDeleteProductId, setConfirmDeleteProductId] = useState<string | null>(null);

  const [isSupplierFormOpen, setIsSupplierFormOpen] = useState(false);
  const [supplierForm, setSupplierForm] = useState<SupplierFormState>(createEmptySupplierForm);
  const [supplierFormError, setSupplierFormError] = useState<string | null>(null);
  const [isSavingSupplier, setIsSavingSupplier] = useState(false);
  const [confirmDeleteSupplierId, setConfirmDeleteSupplierId] = useState<string | null>(null);

  const [isCategoryFormOpen, setIsCategoryFormOpen] = useState(false);
  const [categoryForm, setCategoryForm] = useState<CategoryFormState>(createEmptyCategoryForm);
  const [categoryFormError, setCategoryFormError] = useState<string | null>(null);
  const [isSavingCategory, setIsSavingCategory] = useState(false);
  const [confirmDeleteCategoryId, setConfirmDeleteCategoryId] = useState<string | null>(null);

  // Обработка передачи габаритов из калькулятора CBM
  useEffect(() => {
    if (!productPrefill) {
      return;
    }
    const calculatedCbm = calculateUnitBoxCbm(
      productPrefill.lengthCm,
      productPrefill.widthCm,
      productPrefill.heightCm
    );
    setActiveSection('products');
    setIsProductFormOpen(true);
    setProductFormError(null);
    setProductForm({
      id: null,
      name: productPrefill.name,
      categoryId: '',
      defaultSupplierId: '',
      priceCurrency: 'CNY',
      priceValueRaw: '',
      lengthRaw: String(productPrefill.lengthCm),
      widthRaw: String(productPrefill.widthCm),
      heightRaw: String(productPrefill.heightCm),
      unitsPerBoxRaw:
        productPrefill.unitsPerBox && productPrefill.unitsPerBox > 0
          ? String(productPrefill.unitsPerBox)
          : '1',
      boxCbmRaw: toCbmString(calculatedCbm),
      isManualCbmOverride: false,
      notes: '',
    });
    setFeedback({
      type: 'success',
      text: 'Габариты упаковки подставлены из калькулятора CBM. Дополните цену и сохраните товар.',
    });
    onClearProductPrefill();
  }, [productPrefill, onClearProductPrefill]);

  // Словари для быстрого отображения имён
  const categoryNameById = useMemo(
    () => new Map(safeCategories.map((c) => [c.id, c.name])),
    [safeCategories]
  );
  const supplierNameById = useMemo(
    () => new Map(safeSuppliers.map((s) => [s.id, s.name])),
    [safeSuppliers]
  );

  // Подсчёт связанных товаров по категориям и поставщикам
  const productCountByCategory = useMemo(() => {
    const counts = new Map<string, number>();
    for (const product of safeProducts) {
      if (product.category_id) {
        counts.set(product.category_id, (counts.get(product.category_id) ?? 0) + 1);
      }
    }
    return counts;
  }, [safeProducts]);

  const productCountBySupplier = useMemo(() => {
    const counts = new Map<string, number>();
    for (const product of safeProducts) {
      if (product.default_supplier_id) {
        counts.set(
          product.default_supplier_id,
          (counts.get(product.default_supplier_id) ?? 0) + 1
        );
      }
    }
    return counts;
  }, [safeProducts]);

  // Отфильтрованные списки
  const filteredProducts = useMemo(
    () =>
      filterProducts(safeProducts, {
        searchQuery: productSearch,
        categoryFilter,
        supplierFilter,
        categoryNameById,
        supplierNameById,
      }),
    [safeProducts, productSearch, categoryFilter, supplierFilter, categoryNameById, supplierNameById]
  );

  const filteredSuppliers = useMemo(
    () => filterSuppliers(safeSuppliers, supplierSearch),
    [safeSuppliers, supplierSearch]
  );

  const filteredCategories = useMemo(
    () => filterCategories(safeCategories, categorySearch),
    [safeCategories, categorySearch]
  );

  // Авторасчёт CBM из габаритов (Д × Ш × В) в форме товара
  const parsedLength = parseDecimalInput(productForm.lengthRaw);
  const parsedWidth = parseDecimalInput(productForm.widthRaw);
  const parsedHeight = parseDecimalInput(productForm.heightRaw);
  const hasCompleteDimensions =
    parsedLength !== null &&
    parsedLength > 0 &&
    parsedWidth !== null &&
    parsedWidth > 0 &&
    parsedHeight !== null &&
    parsedHeight > 0;
  const computedDimensionCbm = hasCompleteDimensions
    ? calculateUnitBoxCbm(parsedLength, parsedWidth, parsedHeight)
    : null;

  function updateProductDimensions(
    patch: Partial<Pick<ProductFormState, 'lengthRaw' | 'widthRaw' | 'heightRaw'>>
  ) {
    setProductForm((prev) => {
      const next = { ...prev, ...patch };
      const l = parseDecimalInput(next.lengthRaw);
      const w = parseDecimalInput(next.widthRaw);
      const h = parseDecimalInput(next.heightRaw);
      if (l && l > 0 && w && w > 0 && h && h > 0) {
        const autoCbm = calculateUnitBoxCbm(l, w, h);
        return {
          ...next,
          boxCbmRaw: toCbmString(autoCbm),
          isManualCbmOverride: false,
        };
      }
      return {
        ...next,
        isManualCbmOverride: false,
      };
    });
  }

  function handleApplyCbmEntry(entryId: string) {
    const entry = cbmEntries.find((item) => item.id === entryId);
    if (!entry) {
      return;
    }
    const autoCbm = calculateUnitBoxCbm(entry.lengthCm, entry.widthCm, entry.heightCm);
    setProductForm((prev) => ({
      ...prev,
      name: prev.name.trim() ? prev.name : entry.name,
      lengthRaw: String(entry.lengthCm),
      widthRaw: String(entry.widthCm),
      heightRaw: String(entry.heightCm),
      unitsPerBoxRaw:
        entry.unitsPerBox && entry.unitsPerBox > 0 ? String(entry.unitsPerBox) : prev.unitsPerBoxRaw,
      boxCbmRaw: toCbmString(autoCbm),
      isManualCbmOverride: false,
    }));
  }

  function handleOpenNewProduct() {
    setFeedback(null);
    setProductFormError(null);
    setProductForm(createEmptyProductForm());
    setIsProductFormOpen(true);
  }

  function handleEditProduct(product: DbProduct) {
    setFeedback(null);
    setProductFormError(null);
    const { amount, currency } = resolveProductDisplayPrice(product);
    const hasDims =
      typeof product.default_length_cm === 'number' &&
      product.default_length_cm > 0 &&
      typeof product.default_width_cm === 'number' &&
      product.default_width_cm > 0 &&
      typeof product.default_height_cm === 'number' &&
      product.default_height_cm > 0;
    const expectedAutoCbm = hasDims
      ? calculateUnitBoxCbm(
          product.default_length_cm!,
          product.default_width_cm!,
          product.default_height_cm!
        )
      : null;
    const storedCbm = parseDecimalInput(product.default_box_cbm);
    const isManualOverride =
      expectedAutoCbm !== null &&
      storedCbm !== null &&
      Math.abs(expectedAutoCbm - storedCbm) > 1e-7;

    setProductForm({
      id: product.id,
      name: product.name,
      categoryId: product.category_id && categoryNameById.has(product.category_id) ? product.category_id : '',
      defaultSupplierId:
        product.default_supplier_id && supplierNameById.has(product.default_supplier_id)
          ? product.default_supplier_id
          : '',
      priceCurrency: currency,
      priceValueRaw: amount !== null ? String(amount) : '',
      lengthRaw: product.default_length_cm ? String(product.default_length_cm) : '',
      widthRaw: product.default_width_cm ? String(product.default_width_cm) : '',
      heightRaw: product.default_height_cm ? String(product.default_height_cm) : '',
      unitsPerBoxRaw: String(product.default_units_per_box),
      boxCbmRaw: product.default_box_cbm,
      isManualCbmOverride: isManualOverride,
      notes: product.notes ?? '',
    });
    setIsProductFormOpen(true);
  }

  async function handleSaveProduct(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setProductFormError(null);
    setFeedback(null);

    const trimmedName = productForm.name.trim();
    if (!trimmedName) {
      setProductFormError('Укажите название товара.');
      return;
    }

    const unitsParsed = parseDecimalInput(productForm.unitsPerBoxRaw);
    if (unitsParsed === null || !Number.isInteger(unitsParsed) || unitsParsed < 0) {
      setProductFormError('Количество единиц в упаковке должно быть целым неотрицательным числом.');
      return;
    }

    const hasAnyDim =
      productForm.lengthRaw.trim() !== '' ||
      productForm.widthRaw.trim() !== '' ||
      productForm.heightRaw.trim() !== '';

    if (hasAnyDim && !hasCompleteDimensions) {
      setProductFormError(
        'Укажите все три габарита упаковки (длину, ширину и высоту > 0 см) или оставьте поля габаритов пустыми.'
      );
      return;
    }

    const boxCbmParsed = parseDecimalInput(productForm.boxCbmRaw);
    if (boxCbmParsed === null && !hasCompleteDimensions) {
      setProductFormError('Укажите габариты упаковки (Д×Ш×В) или введите CBM упаковки вручную.');
      return;
    }

    let priceValue: number | null = null;
    if (productForm.priceValueRaw.trim() !== '') {
      const parsedPrice = parseDecimalInput(productForm.priceValueRaw);
      if (parsedPrice === null || parsedPrice < 0) {
        setProductFormError('Закупочная цена должна быть корректным неотрицательным числом.');
        return;
      }
      priceValue = parsedPrice;
    }

    setIsSavingProduct(true);
    try {
      const categoryId = productForm.categoryId || null;
      const categoryName = categoryId ? (categoryNameById.get(categoryId) ?? null) : null;
      await upsertProduct(userId, {
        id: productForm.id ?? undefined,
        name: trimmedName,
        categoryId,
        categoryName,
        defaultSupplierId: productForm.defaultSupplierId || null,
        defaultUnitsPerBox: unitsParsed,
        defaultBoxCbm: boxCbmParsed !== null ? boxCbmParsed : undefined,
        defaultPriceCurrency: productForm.priceCurrency,
        defaultPriceValue: priceValue,
        defaultLengthCm: hasCompleteDimensions ? parsedLength : null,
        defaultWidthCm: hasCompleteDimensions ? parsedWidth : null,
        defaultHeightCm: hasCompleteDimensions ? parsedHeight : null,
        notes: productForm.notes.trim(),
      });

      setIsProductFormOpen(false);
      setProductForm(createEmptyProductForm());
      setFeedback({
        type: 'success',
        text: productForm.id ? 'Товар обновлён.' : 'Товар добавлен в справочник.',
      });
    } catch (error) {
      setProductFormError(getErrorMessage(error, 'Не удалось сохранить товар.'));
    } finally {
      setIsSavingProduct(false);
    }
  }

  async function handleSoftDeleteProduct(id: string) {
    setFeedback(null);
    try {
      const deleted = await softDeleteProduct(userId, id);
      setConfirmDeleteProductId(null);
      if (deleted) {
        if (productForm.id === id) {
          setIsProductFormOpen(false);
          setProductForm(createEmptyProductForm());
        }
        setFeedback({ type: 'success', text: 'Товар удалён из справочника.' });
      }
    } catch (error) {
      setFeedback({ type: 'error', text: getErrorMessage(error, 'Ошибка при удалении товара.') });
    }
  }

  function handleOpenNewSupplier() {
    setFeedback(null);
    setSupplierFormError(null);
    setSupplierForm(createEmptySupplierForm());
    setIsSupplierFormOpen(true);
  }

  function handleEditSupplier(supplier: DbSupplier) {
    setFeedback(null);
    setSupplierFormError(null);
    setSupplierForm({
      id: supplier.id,
      name: supplier.name,
      contactInfo: supplier.contact_info,
      notes: supplier.notes,
    });
    setIsSupplierFormOpen(true);
  }

  async function handleSaveSupplier(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSupplierFormError(null);
    setFeedback(null);

    if (!supplierForm.name.trim()) {
      setSupplierFormError('Укажите название поставщика.');
      return;
    }

    setIsSavingSupplier(true);
    try {
      await upsertSupplier(userId, {
        id: supplierForm.id ?? undefined,
        name: supplierForm.name.trim(),
        contactInfo: supplierForm.contactInfo.trim(),
        notes: supplierForm.notes.trim(),
      });
      setIsSupplierFormOpen(false);
      setSupplierForm(createEmptySupplierForm());
      setFeedback({
        type: 'success',
        text: supplierForm.id ? 'Данные поставщика обновлены.' : 'Поставщик добавлен.',
      });
    } catch (error) {
      setSupplierFormError(getErrorMessage(error, 'Не удалось сохранить поставщика.'));
    } finally {
      setIsSavingSupplier(false);
    }
  }

  async function handleSoftDeleteSupplier(id: string) {
    setFeedback(null);
    try {
      const deleted = await softDeleteSupplier(userId, id);
      setConfirmDeleteSupplierId(null);
      if (deleted) {
        if (supplierForm.id === id) {
          setIsSupplierFormOpen(false);
          setSupplierForm(createEmptySupplierForm());
        }
        if (supplierFilter === id) {
          setSupplierFilter(FILTER_ALL);
        }
        setFeedback({ type: 'success', text: 'Поставщик удалён из справочника.' });
      }
    } catch (error) {
      setFeedback({
        type: 'error',
        text: getErrorMessage(error, 'Ошибка при удалении поставщика.'),
      });
    }
  }

  function handleOpenNewCategory() {
    setFeedback(null);
    setCategoryFormError(null);
    setCategoryForm(createEmptyCategoryForm());
    setIsCategoryFormOpen(true);
  }

  function handleEditCategory(category: DbCategory) {
    setFeedback(null);
    setCategoryFormError(null);
    setCategoryForm({
      id: category.id,
      name: category.name,
    });
    setIsCategoryFormOpen(true);
  }

  async function handleSaveCategory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCategoryFormError(null);
    setFeedback(null);

    if (!categoryForm.name.trim()) {
      setCategoryFormError('Укажите название категории.');
      return;
    }

    setIsSavingCategory(true);
    try {
      await upsertCategory(userId, {
        id: categoryForm.id ?? undefined,
        name: categoryForm.name.trim(),
      });
      setIsCategoryFormOpen(false);
      setCategoryForm(createEmptyCategoryForm());
      setFeedback({
        type: 'success',
        text: categoryForm.id ? 'Категория обновлена.' : 'Категория добавлена.',
      });
    } catch (error) {
      setCategoryFormError(getErrorMessage(error, 'Не удалось сохранить категорию.'));
    } finally {
      setIsSavingCategory(false);
    }
  }

  async function handleSoftDeleteCategory(id: string) {
    setFeedback(null);
    try {
      const deleted = await softDeleteCategory(userId, id);
      setConfirmDeleteCategoryId(null);
      if (deleted) {
        if (categoryForm.id === id) {
          setIsCategoryFormOpen(false);
          setCategoryForm(createEmptyCategoryForm());
        }
        if (categoryFilter === id) {
          setCategoryFilter(FILTER_ALL);
        }
        setFeedback({ type: 'success', text: 'Категория удалена из справочника.' });
      }
    } catch (error) {
      setFeedback({
        type: 'error',
        text: getErrorMessage(error, 'Ошибка при удалении категории.'),
      });
    }
  }

  const hasProductFilters =
    productSearch.trim() !== '' || categoryFilter !== FILTER_ALL || supplierFilter !== FILTER_ALL;

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Заголовок и переключение разделов */}
      <div className="flex items-center md:items-end justify-between gap-3">
        <div className="space-y-1 sm:space-y-1.5 min-w-0">
          <h2 className="text-lg sm:text-2xl md:text-[26px] font-semibold tracking-tight text-[#F2F0EB] leading-snug">
            <span className="sm:hidden">Справочники</span>
            <span className="hidden sm:inline">Справочники номенклатуры и контрагентов</span>
          </h2>
          <p className="hidden sm:block text-sm text-[#929292]">
            Управляйте категориями, поставщиками и товарами с авторасчётом CBM по габаритам упаковки.
          </p>
        </div>

        <button
          type="button"
          onClick={() => onNavigate('cbm')}
          className="cc-btn-secondary min-h-[38px] sm:min-h-[44px] px-3 sm:px-4 text-xs sm:text-sm"
        >
          <Box className="w-4 h-4 text-[#B89A62] shrink-0" />
          <span className="sm:hidden">CBM</span>
          <span className="hidden sm:inline">Калькулятор CBM</span>
        </button>
      </div>

      {/* Вкладки справочников */}
      <div
        role="tablist"
        aria-label="Разделы справочников"
        className="grid grid-cols-3 gap-1 sm:gap-1.5 bg-[#171719] border border-[#27272B] p-1 rounded-xl"
      >
        <button
          type="button"
          role="tab"
          aria-selected={activeSection === 'products'}
          onClick={() => {
            setActiveSection('products');
            setFeedback(null);
          }}
          className={`min-h-[48px] sm:min-h-[44px] flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-2 px-1 sm:px-3 py-1.5 sm:py-2 rounded-lg font-medium transition-colors min-w-0 overflow-hidden ${
            activeSection === 'products'
              ? 'bg-[#222225] text-[#F2F0EB] font-semibold'
              : 'text-[#929292] hover:text-[#F2F0EB]'
          }`}
        >
          <span className="inline-flex items-center gap-1 sm:contents">
            <Package
              className={`w-4 h-4 shrink-0 ${
                activeSection === 'products' ? 'text-[#B89A62]' : 'text-[#737378]'
              }`}
            />
            <span className="sm:order-3 font-mono text-[11px] sm:text-xs text-[#929292] tabular-nums">
              ({safeProducts.length})
            </span>
          </span>
          <span className="text-[11px] sm:text-sm leading-tight truncate max-w-full">Товары</span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeSection === 'suppliers'}
          onClick={() => {
            setActiveSection('suppliers');
            setFeedback(null);
          }}
          className={`min-h-[48px] sm:min-h-[44px] flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-2 px-1 sm:px-3 py-1.5 sm:py-2 rounded-lg font-medium transition-colors min-w-0 overflow-hidden ${
            activeSection === 'suppliers'
              ? 'bg-[#222225] text-[#F2F0EB] font-semibold'
              : 'text-[#929292] hover:text-[#F2F0EB]'
          }`}
        >
          <span className="inline-flex items-center gap-1 sm:contents">
            <Truck
              className={`w-4 h-4 shrink-0 ${
                activeSection === 'suppliers' ? 'text-[#B89A62]' : 'text-[#737378]'
              }`}
            />
            <span className="sm:order-3 font-mono text-[11px] sm:text-xs text-[#929292] tabular-nums">
              ({safeSuppliers.length})
            </span>
          </span>
          <span className="text-[11px] sm:text-sm leading-tight truncate max-w-full">
            Поставщики
          </span>
        </button>

        <button
          type="button"
          role="tab"
          aria-selected={activeSection === 'categories'}
          onClick={() => {
            setActiveSection('categories');
            setFeedback(null);
          }}
          className={`min-h-[48px] sm:min-h-[44px] flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-2 px-1 sm:px-3 py-1.5 sm:py-2 rounded-lg font-medium transition-colors min-w-0 overflow-hidden ${
            activeSection === 'categories'
              ? 'bg-[#222225] text-[#F2F0EB] font-semibold'
              : 'text-[#929292] hover:text-[#F2F0EB]'
          }`}
        >
          <span className="inline-flex items-center gap-1 sm:contents">
            <FolderTree
              className={`w-4 h-4 shrink-0 ${
                activeSection === 'categories' ? 'text-[#B89A62]' : 'text-[#737378]'
              }`}
            />
            <span className="sm:order-3 font-mono text-[11px] sm:text-xs text-[#929292] tabular-nums">
              ({safeCategories.length})
            </span>
          </span>
          <span className="text-[11px] sm:text-sm leading-tight truncate max-w-full">
            Категории
          </span>
        </button>
      </div>

      {/* Сообщение об операции */}
      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          className={`${feedback.type === 'error' ? 'cc-alert-error' : 'cc-alert-success'} px-4 py-3 text-sm flex items-center justify-between gap-3`}
        >
          <span className="min-w-0 break-words">{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            aria-label="Скрыть уведомление"
            className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg hover:bg-white/5 shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {isLoading ? (
        <div className="cc-card p-6 space-y-3 animate-pulse">
          <div className="h-5 w-44 bg-[#222225] rounded" />
          <div className="h-4 w-72 bg-[#222225]/70 rounded" />
        </div>
      ) : (
        <>
          {/* =================================================================
              Раздел: ТОВАРЫ
             ================================================================= */}
          {activeSection === 'products' && (
            <div className="space-y-4">
              {/* Панель поиска, фильтров и кнопка создания */}
              <div className="cc-card p-3.5 sm:p-4 space-y-2.5 sm:space-y-3">
                <div className="flex flex-col lg:flex-row lg:items-center gap-2.5 sm:gap-3">
                  <div className="relative w-full lg:flex-1 min-w-0">
                    <Search className="w-4 h-4 text-[#737378] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="search"
                      value={productSearch}
                      onChange={(e) => setProductSearch(e.target.value)}
                      placeholder="Поиск товаров..."
                      aria-label="Поиск товаров"
                      className="cc-input pl-10"
                    />
                  </div>

                  <div className="grid grid-cols-2 lg:flex lg:items-center gap-2.5 sm:gap-3">
                    <select
                      aria-label="Фильтр по категории"
                      value={categoryFilter}
                      onChange={(e) => setCategoryFilter(e.target.value)}
                      className="cc-input text-xs sm:text-sm lg:w-auto lg:min-w-[160px]"
                    >
                      <option value={FILTER_ALL}>Все категории</option>
                      <option value={FILTER_NONE}>Без категории</option>
                      {safeCategories.map((cat) => (
                        <option key={cat.id} value={cat.id}>
                          {cat.name}
                        </option>
                      ))}
                    </select>

                    <select
                      aria-label="Фильтр по поставщику"
                      value={supplierFilter}
                      onChange={(e) => setSupplierFilter(e.target.value)}
                      className="cc-input text-xs sm:text-sm lg:w-auto lg:min-w-[160px]"
                    >
                      <option value={FILTER_ALL}>Все поставщики</option>
                      <option value={FILTER_NONE}>Без поставщика</option>
                      {safeSuppliers.map((sup) => (
                        <option key={sup.id} value={sup.id}>
                          {sup.name}
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      onClick={handleOpenNewProduct}
                      className="cc-btn-primary col-span-2 lg:col-span-1 w-full lg:w-auto"
                    >
                      <Plus className="w-4 h-4" />
                      <span>Добавить товар</span>
                    </button>
                  </div>
                </div>

                {hasProductFilters && (
                  <div className="flex items-center justify-between text-xs text-[#929292] pt-1">
                    <span>
                      Найдено позиций:{' '}
                      <strong className="font-mono tabular-nums text-[#F2F0EB]">
                        {filteredProducts.length}
                      </strong>{' '}
                      из {safeProducts.length}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setProductSearch('');
                        setCategoryFilter(FILTER_ALL);
                        setSupplierFilter(FILTER_ALL);
                      }}
                      className="text-[#B89A62] hover:underline font-medium"
                    >
                      Сбросить фильтры
                    </button>
                  </div>
                )}
              </div>

              {/* Форма создания / редактирования товара */}
              {isProductFormOpen && (
                <form
                  onSubmit={handleSaveProduct}
                  className="cc-card border-[#B89A62]/40 p-4 sm:p-6 space-y-5"
                >
                  <div className="flex items-center justify-between gap-3 border-b border-[#27272B] pb-3.5">
                    <h3 className="text-base font-semibold text-[#F2F0EB]">
                      {productForm.id ? 'Редактирование товара' : 'Новый товар'}
                    </h3>
                    <button
                      type="button"
                      onClick={() => {
                        setIsProductFormOpen(false);
                        setProductFormError(null);
                      }}
                      aria-label="Закрыть форму товара"
                      className="cc-icon-btn"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  {/* Быстрая подстановка из черновика CBM */}
                  {cbmEntries.length > 0 && (
                    <div className="bg-[#121214] border border-[#27272B] rounded-lg p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                      <span className="text-xs text-[#B5B3AE]">
                        Подставить габариты из черновика калькулятора CBM:
                      </span>
                      <select
                        aria-label="Выбрать позицию из черновика CBM"
                        defaultValue=""
                        onChange={(e) => {
                          if (e.target.value) {
                            handleApplyCbmEntry(e.target.value);
                            e.target.value = '';
                          }
                        }}
                        className="cc-input-compact sm:w-auto sm:min-w-[260px] text-xs sm:text-sm"
                      >
                        <option value="">Выберите коробку из CBM...</option>
                        {cbmEntries.map((entry) => (
                          <option key={entry.id} value={entry.id}>
                            {entry.name} ({entry.lengthCm}×{entry.widthCm}×{entry.heightCm} см)
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    <div className="sm:col-span-2 lg:col-span-1">
                      <label
                        htmlFor="product-name"
                        className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                      >
                        Название товара *
                      </label>
                      <input
                        id="product-name"
                        type="text"
                        required
                        value={productForm.name}
                        onChange={(e) =>
                          setProductForm((prev) => ({ ...prev, name: e.target.value }))
                        }
                        placeholder="Например: Кроссовки мужские"
                        className="cc-input"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="product-category"
                        className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                      >
                        Категория
                      </label>
                      <select
                        id="product-category"
                        value={productForm.categoryId}
                        onChange={(e) =>
                          setProductForm((prev) => ({ ...prev, categoryId: e.target.value }))
                        }
                        className="cc-input"
                      >
                        <option value="">Без категории</option>
                        {safeCategories.map((cat) => (
                          <option key={cat.id} value={cat.id}>
                            {cat.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label
                        htmlFor="product-supplier"
                        className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                      >
                        Поставщик
                      </label>
                      <select
                        id="product-supplier"
                        value={productForm.defaultSupplierId}
                        onChange={(e) =>
                          setProductForm((prev) => ({
                            ...prev,
                            defaultSupplierId: e.target.value,
                          }))
                        }
                        className="cc-input"
                      >
                        <option value="">Не указан</option>
                        {safeSuppliers.map((sup) => (
                          <option key={sup.id} value={sup.id}>
                            {sup.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <div className="col-span-2">
                        <label
                          htmlFor="product-price"
                          className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                        >
                          Закупочная цена
                        </label>
                        <input
                          id="product-price"
                          type="text"
                          inputMode="decimal"
                          value={productForm.priceValueRaw}
                          onChange={(e) =>
                            setProductForm((prev) => ({ ...prev, priceValueRaw: e.target.value }))
                          }
                          placeholder="0.00"
                          className="cc-input font-mono tabular-nums"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor="product-currency"
                          className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                        >
                          Валюта
                        </label>
                        <select
                          id="product-currency"
                          value={productForm.priceCurrency}
                          onChange={(e) =>
                            setProductForm((prev) => ({
                              ...prev,
                              priceCurrency: e.target.value as CurrencyCode,
                            }))
                          }
                          className="cc-input px-2 font-mono"
                        >
                          <option value="CNY">CNY</option>
                          <option value="USD">USD</option>
                          <option value="UZS">UZS</option>
                        </select>
                      </div>
                    </div>

                    <div>
                      <label
                        htmlFor="product-units"
                        className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                      >
                        Единиц в упаковке *
                      </label>
                      <input
                        id="product-units"
                        type="text"
                        inputMode="numeric"
                        required
                        value={productForm.unitsPerBoxRaw}
                        onChange={(e) =>
                          setProductForm((prev) => ({ ...prev, unitsPerBoxRaw: e.target.value }))
                        }
                        placeholder="1"
                        className="cc-input font-mono tabular-nums"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between mb-1.5">
                        <label
                          htmlFor="product-cbm"
                          className="block text-xs font-medium text-[#B5B3AE]"
                        >
                          CBM упаковки (м³) *
                        </label>
                        {productForm.isManualCbmOverride && computedDimensionCbm !== null && (
                          <button
                            type="button"
                            onClick={() =>
                              setProductForm((prev) => ({
                                ...prev,
                                boxCbmRaw: toCbmString(computedDimensionCbm),
                                isManualCbmOverride: false,
                              }))
                            }
                            className="text-[11px] font-medium text-[#B89A62] hover:underline"
                          >
                            Пересчитать по Д×Ш×В
                          </button>
                        )}
                      </div>
                      <input
                        id="product-cbm"
                        type="text"
                        inputMode="decimal"
                        value={productForm.boxCbmRaw}
                        onChange={(e) =>
                          setProductForm((prev) => ({
                            ...prev,
                            boxCbmRaw: e.target.value,
                            isManualCbmOverride: true,
                          }))
                        }
                        placeholder="Авторасчёт из Д×Ш×В"
                        className="cc-input font-mono tabular-nums"
                      />
                    </div>
                  </div>

                  {/* Блок габаритов упаковки (связь с формулой CBM) */}
                  <div className="bg-[#121214] border border-[#27272B] rounded-xl p-4 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
                      <span className="text-xs font-medium text-[#D6D3CD]">
                        Габариты упаковки (см) — авторасчёт CBM
                      </span>
                      <span className="text-xs text-[#B89A62] font-mono tabular-nums">
                        {computedDimensionCbm !== null
                          ? `Расчёт: ${formatCbm(computedDimensionCbm)}`
                          : 'Введите Д, Ш и В для авторасчёта'}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-3">
                      <div>
                        <label
                          htmlFor="product-length"
                          className="block text-xs font-medium text-[#929292] mb-1"
                        >
                          Длина (см)
                        </label>
                        <input
                          id="product-length"
                          type="text"
                          inputMode="decimal"
                          value={productForm.lengthRaw}
                          onChange={(e) => updateProductDimensions({ lengthRaw: e.target.value })}
                          placeholder="0"
                          className="cc-input font-mono tabular-nums"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="product-width"
                          className="block text-xs font-medium text-[#929292] mb-1"
                        >
                          Ширина (см)
                        </label>
                        <input
                          id="product-width"
                          type="text"
                          inputMode="decimal"
                          value={productForm.widthRaw}
                          onChange={(e) => updateProductDimensions({ widthRaw: e.target.value })}
                          placeholder="0"
                          className="cc-input font-mono tabular-nums"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="product-height"
                          className="block text-xs font-medium text-[#929292] mb-1"
                        >
                          Высота (см)
                        </label>
                        <input
                          id="product-height"
                          type="text"
                          inputMode="decimal"
                          value={productForm.heightRaw}
                          onChange={(e) => updateProductDimensions({ heightRaw: e.target.value })}
                          placeholder="0"
                          className="cc-input font-mono tabular-nums"
                        />
                      </div>
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="product-notes"
                      className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                    >
                      Примечания
                    </label>
                    <textarea
                      id="product-notes"
                      rows={2}
                      value={productForm.notes}
                      onChange={(e) =>
                        setProductForm((prev) => ({ ...prev, notes: e.target.value }))
                      }
                      placeholder="Артикул, цвет, особенности упаковки или маркировки..."
                      className="cc-input min-h-[72px]"
                    />
                  </div>

                  {productFormError && (
                    <p role="alert" className="text-sm text-[#E08A8A] font-medium">
                      {productFormError}
                    </p>
                  )}

                  <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 pt-3 border-t border-[#27272B]">
                    <button
                      type="button"
                      onClick={() => {
                        setIsProductFormOpen(false);
                        setProductFormError(null);
                      }}
                      className="cc-btn-secondary"
                    >
                      Отмена
                    </button>
                    <button
                      type="submit"
                      disabled={isSavingProduct}
                      className="cc-btn-primary"
                    >
                      {isSavingProduct
                        ? 'Сохранение...'
                        : productForm.id
                          ? 'Сохранить изменения'
                          : 'Сохранить товар'}
                    </button>
                  </div>
                </form>
              )}

              {/* Список товаров */}
              <section className="cc-card overflow-hidden">
                {filteredProducts.length === 0 ? (
                  <div className="px-6 py-14 text-center space-y-2">
                    <p className="text-sm font-medium text-[#F2F0EB]">
                      {safeProducts.length === 0
                        ? 'Справочник товаров пока пуст'
                        : 'По заданным фильтрам товары не найдены'}
                    </p>
                    <p className="text-xs text-[#929292] max-w-md mx-auto">
                      {safeProducts.length === 0
                        ? 'Добавьте первый товар вручную или перенесите готовые габариты коробки из калькулятора CBM.'
                        : 'Попробуйте изменить строку поиска или сбросить фильтры по категориям и поставщикам.'}
                    </p>
                  </div>
                ) : (
                  <>
                    {/* Desktop таблица */}
                    <div className="hidden md:block overflow-x-auto">
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-[#27272B] bg-[#131315] text-xs font-medium text-[#929292]">
                            <th className="py-3.5 px-6">Товар</th>
                            <th className="py-3.5 px-4">Категория</th>
                            <th className="py-3.5 px-4">Поставщик</th>
                            <th className="py-3.5 px-4 text-right">Цена</th>
                            <th className="py-3.5 px-4 text-right">Упаковка</th>
                            <th className="py-3.5 px-4 text-right">CBM (1 уп.)</th>
                            <th className="py-3.5 px-6 text-right">Действия</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[#27272B] text-sm">
                          {filteredProducts.map((product) => {
                            const categoryLabel =
                              (product.category_id
                                ? categoryNameById.get(product.category_id)
                                : undefined) ??
                              product.category_name_cache ??
                              'Без категории';
                            const supplierLabel =
                              (product.default_supplier_id
                                ? supplierNameById.get(product.default_supplier_id)
                                : undefined) ?? 'Не указан';
                            const priceInfo = resolveProductDisplayPrice(product);
                            const cbmNum = parseDecimalInput(product.default_box_cbm);
                            const hasDims =
                              product.default_length_cm &&
                              product.default_width_cm &&
                              product.default_height_cm;

                            return (
                              <tr key={product.id} className="hover:bg-[#1E1E22] transition-colors">
                                <td className="py-3.5 px-6">
                                  <div className="font-medium text-[#F2F0EB]">{product.name}</div>
                                  {product.notes && (
                                    <div className="text-xs text-[#929292] truncate max-w-xs mt-0.5">
                                      {product.notes}
                                    </div>
                                  )}
                                </td>
                                <td className="py-3.5 px-4 text-[#B5B3AE]">{categoryLabel}</td>
                                <td className="py-3.5 px-4 text-[#B5B3AE]">{supplierLabel}</td>
                                <td className="py-3.5 px-4 text-right font-mono tabular-nums text-[#B89A62] font-medium whitespace-nowrap">
                                  {priceInfo.amount !== null
                                    ? formatCurrencyValue(priceInfo.amount, priceInfo.currency)
                                    : '—'}
                                </td>
                                <td className="py-3.5 px-4 text-right font-mono tabular-nums text-xs text-[#929292] whitespace-nowrap">
                                  <div className="text-[#D6D3CD]">
                                    {product.default_units_per_box} шт/уп
                                  </div>
                                  {hasDims && (
                                    <div className="mt-0.5">
                                      {product.default_length_cm}×{product.default_width_cm}×
                                      {product.default_height_cm} см
                                    </div>
                                  )}
                                </td>
                                <td className="py-3.5 px-4 text-right font-mono font-semibold tabular-nums text-[#F2F0EB] whitespace-nowrap">
                                  {formatCbm(cbmNum)}
                                </td>
                                <td className="py-3.5 px-6 text-right">
                                  {confirmDeleteProductId === product.id ? (
                                    <div className="inline-flex items-center justify-end gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => void handleSoftDeleteProduct(product.id)}
                                        aria-label={`Подтвердить удаление ${product.name}`}
                                        className="cc-btn-danger min-h-[36px] px-2.5 py-1 text-xs"
                                      >
                                        Удалить
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteProductId(null)}
                                        className="cc-btn-secondary min-h-[36px] px-2.5 py-1 text-xs"
                                      >
                                        Нет
                                      </button>
                                    </div>
                                  ) : (
                                    <div className="inline-flex items-center justify-end gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => handleEditProduct(product)}
                                        aria-label={`Редактировать ${product.name}`}
                                        className="cc-icon-btn min-h-[40px] min-w-[40px] hover:text-[#B89A62]"
                                      >
                                        <Pencil className="w-4 h-4" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmDeleteProductId(product.id)}
                                        aria-label={`Удалить ${product.name}`}
                                        className="cc-icon-btn-danger min-h-[40px] min-w-[40px]"
                                      >
                                        <Trash2 className="w-4 h-4" />
                                      </button>
                                    </div>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>

                    {/* Мобильные карточки (Android Chrome) */}
                    <div className="md:hidden divide-y divide-[#27272B]">
                      {filteredProducts.map((product) => {
                        const categoryLabel =
                          (product.category_id
                            ? categoryNameById.get(product.category_id)
                            : undefined) ??
                          product.category_name_cache ??
                          'Без категории';
                        const supplierLabel =
                          (product.default_supplier_id
                            ? supplierNameById.get(product.default_supplier_id)
                            : undefined) ?? 'Не указан';
                        const priceInfo = resolveProductDisplayPrice(product);
                        const cbmNum = parseDecimalInput(product.default_box_cbm);
                        const hasDims =
                          product.default_length_cm &&
                          product.default_width_cm &&
                          product.default_height_cm;

                        return (
                          <div key={product.id} className="p-4 space-y-2.5">
                            <div className="flex items-start justify-between gap-3">
                              <div className="min-w-0">
                                <h4 className="text-sm font-semibold text-[#F2F0EB] break-words">
                                  {product.name}
                                </h4>
                                <p className="text-xs text-[#929292] mt-0.5">
                                  {categoryLabel} · {supplierLabel}
                                </p>
                              </div>
                              <div className="text-right shrink-0">
                                <div className="text-sm font-mono font-semibold tabular-nums text-[#B89A62]">
                                  {priceInfo.amount !== null
                                    ? formatCurrencyValue(priceInfo.amount, priceInfo.currency)
                                    : 'Цена не указана'}
                                </div>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs font-mono tabular-nums text-[#929292]">
                              <span className="text-[#D6D3CD]">
                                {product.default_units_per_box} шт/уп
                              </span>
                              {hasDims && (
                                <span>
                                  {product.default_length_cm}×{product.default_width_cm}×
                                  {product.default_height_cm} см
                                </span>
                              )}
                              <span className="font-semibold text-[#F2F0EB]">
                                {formatCbm(cbmNum)}
                              </span>
                            </div>

                            {product.notes && (
                              <p className="text-xs text-[#929292] break-words">{product.notes}</p>
                            )}

                            <div className="flex items-center justify-end gap-2 pt-1">
                              {confirmDeleteProductId === product.id ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => void handleSoftDeleteProduct(product.id)}
                                    className="cc-btn-danger px-3 py-2 text-xs"
                                  >
                                    Подтвердить удаление
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteProductId(null)}
                                    className="cc-btn-secondary px-3 py-2 text-xs"
                                  >
                                    Отмена
                                  </button>
                                </>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => handleEditProduct(product)}
                                    className="cc-btn-secondary px-3 py-2 text-xs"
                                  >
                                    <Pencil className="w-3.5 h-3.5 text-[#B5B3AE]" />
                                    <span>Изменить</span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeleteProductId(product.id)}
                                    aria-label={`Удалить ${product.name}`}
                                    className="cc-icon-btn-danger"
                                  >
                                    <Trash2 className="w-4 h-4" />
                                  </button>
                                </>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </section>
            </div>
          )}

          {/* =================================================================
              Раздел: ПОСТАВЩИКИ
             ================================================================= */}
          {activeSection === 'suppliers' && (
            <div className="space-y-4">
              <div className="cc-card p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3">
                <div className="relative w-full sm:flex-1 min-w-0">
                  <Search className="w-4 h-4 text-[#737378] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={supplierSearch}
                    onChange={(e) => setSupplierSearch(e.target.value)}
                    placeholder="Поиск поставщиков..."
                    aria-label="Поиск поставщиков"
                    className="cc-input pl-10"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleOpenNewSupplier}
                  className="cc-btn-primary w-full sm:w-auto"
                >
                  <Plus className="w-4 h-4" />
                  <span>Добавить поставщика</span>
                </button>
              </div>

              {isSupplierFormOpen && (
                <form
                  onSubmit={handleSaveSupplier}
                  className="cc-card border-[#B89A62]/40 p-4 sm:p-6 space-y-4"
                >
                  <div className="flex items-center justify-between gap-3 border-b border-[#27272B] pb-3.5">
                    <h3 className="text-base font-semibold text-[#F2F0EB]">
                      {supplierForm.id ? 'Редактирование поставщика' : 'Новый поставщик'}
                    </h3>
                    <button
                      type="button"
                      onClick={() => {
                        setIsSupplierFormOpen(false);
                        setSupplierFormError(null);
                      }}
                      aria-label="Закрыть форму поставщика"
                      className="cc-icon-btn"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label
                        htmlFor="supplier-name"
                        className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                      >
                        Название поставщика *
                      </label>
                      <input
                        id="supplier-name"
                        type="text"
                        required
                        value={supplierForm.name}
                        onChange={(e) =>
                          setSupplierForm((prev) => ({ ...prev, name: e.target.value }))
                        }
                        placeholder="Например: Гуанчжоу Текстиль"
                        className="cc-input"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="supplier-contact"
                        className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                      >
                        Контакты (телефон, WeChat, адрес)
                      </label>
                      <input
                        id="supplier-contact"
                        type="text"
                        value={supplierForm.contactInfo}
                        onChange={(e) =>
                          setSupplierForm((prev) => ({ ...prev, contactInfo: e.target.value }))
                        }
                        placeholder="+86 ... / WeChat ID"
                        className="cc-input"
                      />
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="supplier-notes"
                      className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                    >
                      Примечания
                    </label>
                    <textarea
                      id="supplier-notes"
                      rows={2}
                      value={supplierForm.notes}
                      onChange={(e) =>
                        setSupplierForm((prev) => ({ ...prev, notes: e.target.value }))
                      }
                      placeholder="Условия оплаты, рынок или склад в Китае..."
                      className="cc-input min-h-[72px]"
                    />
                  </div>

                  {supplierFormError && (
                    <p role="alert" className="text-sm text-[#E08A8A] font-medium">
                      {supplierFormError}
                    </p>
                  )}

                  <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 pt-3 border-t border-[#27272B]">
                    <button
                      type="button"
                      onClick={() => {
                        setIsSupplierFormOpen(false);
                        setSupplierFormError(null);
                      }}
                      className="cc-btn-secondary"
                    >
                      Отмена
                    </button>
                    <button
                      type="submit"
                      disabled={isSavingSupplier}
                      className="cc-btn-primary"
                    >
                      {isSavingSupplier
                        ? 'Сохранение...'
                        : supplierForm.id
                          ? 'Сохранить изменения'
                          : 'Сохранить поставщика'}
                    </button>
                  </div>
                </form>
              )}

              <section className="cc-card overflow-hidden">
                {filteredSuppliers.length === 0 ? (
                  <div className="px-6 py-14 text-center space-y-2">
                    <p className="text-sm font-medium text-[#F2F0EB]">
                      {safeSuppliers.length === 0
                        ? 'Список поставщиков пуст'
                        : 'Поставщики по запросу не найдены'}
                    </p>
                    <p className="text-xs text-[#929292] max-w-md mx-auto">
                      Добавьте поставщиков или фабрики в Китае, чтобы привязывать их к товарам и поставкам.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-[#27272B]">
                    {filteredSuppliers.map((supplier) => {
                      const linkedProducts = productCountBySupplier.get(supplier.id) ?? 0;

                      return (
                        <div
                          key={supplier.id}
                          className="p-4 sm:px-6 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-[#1E1E22] transition-colors"
                        >
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-baseline gap-2.5">
                              <h4 className="text-sm font-semibold text-[#F2F0EB]">
                                {supplier.name}
                              </h4>
                              <span className="text-xs font-mono tabular-nums text-[#929292]">
                                Товаров: {linkedProducts}
                              </span>
                            </div>
                            {supplier.contact_info && (
                              <p className="text-xs text-[#B5B3AE] break-words">
                                Контакты: {supplier.contact_info}
                              </p>
                            )}
                            {supplier.notes && (
                              <p className="text-xs text-[#929292] break-words">{supplier.notes}</p>
                            )}
                          </div>

                          <div className="flex items-center justify-end gap-2 shrink-0">
                            {confirmDeleteSupplierId === supplier.id ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => void handleSoftDeleteSupplier(supplier.id)}
                                  className="cc-btn-danger px-3 py-2 text-xs"
                                >
                                  Удалить
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteSupplierId(null)}
                                  className="cc-btn-secondary px-3 py-2 text-xs"
                                >
                                  Нет
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleEditSupplier(supplier)}
                                  aria-label={`Редактировать поставщика ${supplier.name}`}
                                  className="cc-btn-secondary px-3 py-2 text-xs"
                                >
                                  <Pencil className="w-3.5 h-3.5 text-[#B5B3AE]" />
                                  <span>Изменить</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteSupplierId(supplier.id)}
                                  aria-label={`Удалить поставщика ${supplier.name}`}
                                  className="cc-icon-btn-danger"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}

          {/* =================================================================
              Раздел: КАТЕГОРИИ ТОВАРОВ
             ================================================================= */}
          {activeSection === 'categories' && (
            <div className="space-y-4">
              <div className="cc-card p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3">
                <div className="relative w-full sm:flex-1 min-w-0">
                  <Search className="w-4 h-4 text-[#737378] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="search"
                    value={categorySearch}
                    onChange={(e) => setCategorySearch(e.target.value)}
                    placeholder="Поиск категорий..."
                    aria-label="Поиск категорий"
                    className="cc-input pl-10"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleOpenNewCategory}
                  className="cc-btn-primary w-full sm:w-auto"
                >
                  <Plus className="w-4 h-4" />
                  <span>Добавить категорию</span>
                </button>
              </div>

              {isCategoryFormOpen && (
                <form
                  onSubmit={handleSaveCategory}
                  className="cc-card border-[#B89A62]/40 p-4 sm:p-6 space-y-4"
                >
                  <div className="flex items-center justify-between gap-3 border-b border-[#27272B] pb-3.5">
                    <h3 className="text-base font-semibold text-[#F2F0EB]">
                      {categoryForm.id ? 'Редактирование категории' : 'Новая категория товаров'}
                    </h3>
                    <button
                      type="button"
                      onClick={() => {
                        setIsCategoryFormOpen(false);
                        setCategoryFormError(null);
                      }}
                      aria-label="Закрыть форму категории"
                      className="cc-icon-btn"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                    <div className="w-full sm:flex-1 min-w-0">
                      <label
                        htmlFor="category-name"
                        className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                      >
                        Название категории *
                      </label>
                      <input
                        id="category-name"
                        type="text"
                        required
                        value={categoryForm.name}
                        onChange={(e) =>
                          setCategoryForm((prev) => ({ ...prev, name: e.target.value }))
                        }
                        placeholder="Например: Обувь, Электроника, Аксессуары"
                        className="cc-input"
                      />
                    </div>

                    <div className="grid grid-cols-2 sm:flex sm:items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setIsCategoryFormOpen(false);
                          setCategoryFormError(null);
                        }}
                        className="cc-btn-secondary w-full sm:w-auto"
                      >
                        Отмена
                      </button>
                      <button
                        type="submit"
                        disabled={isSavingCategory}
                        className="cc-btn-primary w-full sm:w-auto"
                      >
                        <Check className="w-4 h-4" />
                        <span>{isSavingCategory ? 'Сохранение...' : 'Сохранить'}</span>
                      </button>
                    </div>
                  </div>

                  {categoryFormError && (
                    <p role="alert" className="text-sm text-[#E08A8A] font-medium">
                      {categoryFormError}
                    </p>
                  )}
                </form>
              )}

              <section className="cc-card overflow-hidden">
                {filteredCategories.length === 0 ? (
                  <div className="px-6 py-14 text-center space-y-2">
                    <p className="text-sm font-medium text-[#F2F0EB]">
                      {safeCategories.length === 0
                        ? 'Категории товаров ещё не созданы'
                        : 'Категории по запросу не найдены'}
                    </p>
                    <p className="text-xs text-[#929292] max-w-md mx-auto">
                      Создайте категории для удобной группировки и фильтрации товаров в справочнике.
                    </p>
                  </div>
                ) : (
                  <div className="divide-y divide-[#27272B]">
                    {filteredCategories.map((category) => {
                      const linkedProducts = productCountByCategory.get(category.id) ?? 0;

                      return (
                        <div
                          key={category.id}
                          className="p-4 sm:px-6 flex items-center justify-between gap-3 hover:bg-[#1E1E22] transition-colors"
                        >
                          <div className="min-w-0">
                            <h4 className="text-sm font-semibold text-[#F2F0EB] truncate">
                              {category.name}
                            </h4>
                            <p className="text-xs font-mono tabular-nums text-[#929292] mt-0.5">
                              Товаров в категории: {linkedProducts}
                            </p>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            {confirmDeleteCategoryId === category.id ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => void handleSoftDeleteCategory(category.id)}
                                  className="cc-btn-danger px-3 py-2 text-xs"
                                >
                                  Удалить
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteCategoryId(null)}
                                  className="cc-btn-secondary px-3 py-2 text-xs"
                                >
                                  Нет
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  onClick={() => handleEditCategory(category)}
                                  aria-label={`Редактировать категорию ${category.name}`}
                                  className="cc-btn-secondary px-3 py-2 text-xs"
                                >
                                  <Pencil className="w-3.5 h-3.5 text-[#B5B3AE]" />
                                  <span>Изменить</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteCategoryId(category.id)}
                                  aria-label={`Удалить категорию ${category.name}`}
                                  className="cc-icon-btn-danger"
                                >
                                  <Trash2 className="w-4 h-4" />
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>
            </div>
          )}
        </>
      )}
    </div>
  );
}
