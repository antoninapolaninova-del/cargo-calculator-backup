import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Box,
  Calculator,
  PackagePlus,
  Plus,
  RefreshCw,
  Save,
  Trash2,
} from 'lucide-react';
import type {
  DbCategory,
  DbProduct,
  DbSupplier,
  ShipmentEditorDraftExpense,
  ShipmentEditorDraftItem,
  ShipmentEditorDraftRecord,
  ShipmentStatus,
} from '../db/cargoDb';
import { upsertShipment, type ShipmentDetails } from '../db/shipmentsRepo';
import type { CbmPackageEntry, CurrencyCode, ExchangeRates, WorkspaceTab } from '../types/cargo';
import { calculateUnitBoxCbm } from '../utils/cbm';
import { formatCbm, formatCurrencyValue, parseDecimalInput } from '../utils/format';
import {
  buildUpsertInputFromDraft,
  computeDraftCalculation,
  convertItemPriceToCnyExact,
  createClientEntityId,
  createDraftItemFromCbmEntry,
  createDraftItemFromProduct,
  createEmptyDraftItem,
  toCbmInputString,
} from '../utils/shipmentHelpers';

interface ShipmentEditorProps {
  userId: string;
  initialDraft: ShipmentEditorDraftRecord;
  currentRates: ExchangeRates;
  cbmEntries: CbmPackageEntry[];
  categories: DbCategory[];
  suppliers: DbSupplier[];
  products: DbProduct[];
  onDraftPersist: (draft: ShipmentEditorDraftRecord) => void;
  onSaved: (details: ShipmentDetails, savedStatus: ShipmentStatus) => Promise<void> | void;
  onExit: () => void;
  onNavigate: (tab: WorkspaceTab) => void;
}

function getErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  return fallback;
}

export function ShipmentEditor({
  userId,
  initialDraft,
  currentRates,
  cbmEntries,
  categories,
  suppliers,
  products,
  onDraftPersist,
  onSaved,
  onExit,
  onNavigate,
}: ShipmentEditorProps) {
  const [draft, setDraft] = useState<ShipmentEditorDraftRecord>(initialDraft);
  const [isDirty, setIsDirty] = useState(false);
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [selectedCatalogProductId, setSelectedCatalogProductId] = useState('');
  const [selectedCbmEntryId, setSelectedCbmEntryId] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [savingStatus, setSavingStatus] = useState<ShipmentStatus | null>(null);

  const categoriesById = useMemo(
    () => new Map(categories.map((cat) => [cat.id, cat])),
    [categories]
  );
  const suppliersById = useMemo(
    () => new Map(suppliers.map((sup) => [sup.id, sup])),
    [suppliers]
  );

  const latestDraftRef = useRef<ShipmentEditorDraftRecord>(draft);
  const isDirtyRef = useRef<boolean>(isDirty);
  const onDraftPersistRef = useRef(onDraftPersist);

  useEffect(() => {
    latestDraftRef.current = draft;
    isDirtyRef.current = isDirty;
    onDraftPersistRef.current = onDraftPersist;
  }, [draft, isDirty, onDraftPersist]);

  // Автоматически сохраняем незавершённый ввод при изменениях
  useEffect(() => {
    if (!isDirty) {
      return;
    }
    const timer = window.setTimeout(() => {
      onDraftPersist(draft);
    }, 250);
    return () => {
      window.clearTimeout(timer);
    };
  }, [draft, isDirty, onDraftPersist]);

  // Мгновенный сброс черновика в Dexie при сворачивании/закрытии вкладки (Android Chrome / offline)
  useEffect(() => {
    const flushDraftNow = () => {
      if (isDirtyRef.current) {
        onDraftPersistRef.current(latestDraftRef.current);
      }
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushDraftNow();
      }
    };
    window.addEventListener('pagehide', flushDraftNow);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('pagehide', flushDraftNow);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  function updateDraft(
    updater: (prev: ShipmentEditorDraftRecord) => ShipmentEditorDraftRecord
  ) {
    setIsDirty(true);
    setErrorMessage(null);
    setShowCancelConfirm(false);
    setDraft((prev) => updater(prev));
  }

  function updateItem(
    index: number,
    updater: (prev: ShipmentEditorDraftItem) => ShipmentEditorDraftItem
  ) {
    updateDraft((prev) => {
      const nextItems = [...prev.items];
      nextItems[index] = updater(nextItems[index]);
      return { ...prev, items: nextItems };
    });
  }

  function moveItem(index: number, direction: -1 | 1) {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= draft.items.length) {
      return;
    }
    updateDraft((prev) => {
      const nextItems = [...prev.items];
      const [moved] = nextItems.splice(index, 1);
      nextItems.splice(targetIndex, 0, moved);
      return { ...prev, items: nextItems };
    });
  }

  function removeItem(index: number) {
    updateDraft((prev) => ({
      ...prev,
      items: prev.items.filter((_, idx) => idx !== index),
    }));
  }

  function handleItemDimensionsChange(
    index: number,
    patch: Partial<Pick<ShipmentEditorDraftItem, 'boxLengthRaw' | 'boxWidthRaw' | 'boxHeightRaw'>>
  ) {
    updateItem(index, (prev) => {
      const next = { ...prev, ...patch };
      const l = parseDecimalInput(next.boxLengthRaw);
      const w = parseDecimalInput(next.boxWidthRaw);
      const h = parseDecimalInput(next.boxHeightRaw);
      if (l && l > 0 && w && w > 0 && h && h > 0) {
        const autoCbm = calculateUnitBoxCbm(l, w, h);
        return {
          ...next,
          boxCbmRaw: toCbmInputString(autoCbm),
          isManualCbmOverride: false,
        };
      }
      return { ...next, isManualCbmOverride: false };
    });
  }

  function handleAddProductFromCatalog(productId: string) {
    const product = products.find((p) => p.id === productId);
    if (!product) {
      return;
    }
    const newItem = createDraftItemFromProduct(product, categoriesById, suppliersById);
    updateDraft((prev) => {
      const hasOnlyBlankItem =
        prev.items.length === 1 &&
        !prev.items[0].productName.trim() &&
        !prev.items[0].boxCbmRaw.trim() &&
        !prev.items[0].priceValueRaw.trim();
      return {
        ...prev,
        items: hasOnlyBlankItem ? [newItem] : [...prev.items, newItem],
      };
    });
    setSelectedCatalogProductId('');
  }

  function handleAddFromCbmEntry(entryId: string) {
    const entry = cbmEntries.find((item) => item.id === entryId);
    if (!entry) {
      return;
    }
    const newItem = createDraftItemFromCbmEntry(entry);
    updateDraft((prev) => {
      const hasOnlyBlankItem =
        prev.items.length === 1 &&
        !prev.items[0].productName.trim() &&
        !prev.items[0].boxCbmRaw.trim() &&
        !prev.items[0].priceValueRaw.trim();
      return {
        ...prev,
        items: hasOnlyBlankItem ? [newItem] : [...prev.items, newItem],
      };
    });
    setSelectedCbmEntryId('');
  }

  function addBlankItem() {
    updateDraft((prev) => ({
      ...prev,
      items: [...prev.items, createEmptyDraftItem()],
    }));
  }

  function addExpense() {
    const newExp: ShipmentEditorDraftExpense = {
      id: createClientEntityId(),
      title: '',
      amountRaw: '',
      currency: 'USD',
    };
    updateDraft((prev) => ({
      ...prev,
      expenses: [...prev.expenses, newExp],
    }));
  }

  function updateExpense(
    index: number,
    updater: (prev: ShipmentEditorDraftExpense) => ShipmentEditorDraftExpense
  ) {
    updateDraft((prev) => {
      const next = [...prev.expenses];
      next[index] = updater(next[index]);
      return { ...prev, expenses: next };
    });
  }

  function moveExpense(index: number, direction: -1 | 1) {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= draft.expenses.length) {
      return;
    }
    updateDraft((prev) => {
      const next = [...prev.expenses];
      const [moved] = next.splice(index, 1);
      next.splice(targetIndex, 0, moved);
      return { ...prev, expenses: next };
    });
  }

  function removeExpense(index: number) {
    updateDraft((prev) => ({
      ...prev,
      expenses: prev.expenses.filter((_, idx) => idx !== index),
    }));
  }

  function applyWorkspaceRates() {
    updateDraft((prev) => ({
      ...prev,
      cnyUsdRateRaw: currentRates.cnyPerUsd ? String(currentRates.cnyPerUsd) : prev.cnyUsdRateRaw,
      cnyUsdUpdatedAt: currentRates.cnyUsdUpdatedAt,
      usdUzsRateRaw: currentRates.uzsPerUsd ? String(currentRates.uzsPerUsd) : prev.usdUzsRateRaw,
      usdUzsSource: currentRates.usdUzsSource,
      usdUzsFetchedAt: currentRates.usdUzsFetchedAt,
      usdUzsSourceDate: currentRates.usdUzsSourceDate,
    }));
  }

  async function handleSave(targetStatus: ShipmentStatus) {
    setErrorMessage(null);
    setSavingStatus(targetStatus);
    try {
      const input = buildUpsertInputFromDraft(draft, targetStatus);
      const saved = await upsertShipment(userId, input);
      setIsDirty(false);
      await onSaved(saved, targetStatus);
    } catch (error) {
      // Сохраняем весь текущий ввод пользователя при любой ошибке валидации или БД
      onDraftPersist(draft);
      setErrorMessage(getErrorMessage(error, 'Не удалось сохранить поставку. Проверьте поля.'));
    } finally {
      setSavingStatus(null);
    }
  }

  function handleBackClick() {
    if (!isDirty) {
      onExit();
      return;
    }
    setShowCancelConfirm(true);
  }

  const liveCalc = useMemo(() => computeDraftCalculation(draft), [draft]);
  const isEditingSaved = draft.originalStatus === 'saved';

  const canPullCurrentRates =
    (currentRates.cnyPerUsd !== null &&
      String(currentRates.cnyPerUsd) !== draft.cnyUsdRateRaw) ||
    (currentRates.uzsPerUsd !== null &&
      String(currentRates.uzsPerUsd) !== draft.usdUzsRateRaw);

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Шапка редактора */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
        <div className="flex items-start gap-3 min-w-0">
          <button
            type="button"
            onClick={handleBackClick}
            className="cc-icon-btn text-[#D6D3CD]"
            aria-label="Назад к списку поставок"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="space-y-1 min-w-0">
            <h2 className="text-lg sm:text-2xl font-semibold tracking-tight text-[#F2F0EB] break-words">
              {draft.shipmentId
                ? isEditingSaved
                  ? `Редактирование сохранённой поставки (v${draft.originalVersion ?? 1})`
                  : 'Редактирование черновика поставки'
                : 'Новая поставка'}
            </h2>
            <p className="hidden sm:block text-xs sm:text-sm text-[#929292]">
              Все промежуточные вычисления выполняются точно в Decimal.js с LRM-выравниванием итогов.
            </p>
          </div>
        </div>
      </div>

      {/* Предупреждение при редактировании сохранённой поставки */}
      {isEditingSaved && (
        <div
          role="note"
          className="cc-alert-warning p-4 flex items-start gap-3 text-sm"
        >
          <AlertTriangle className="w-5 h-5 text-[#C99D55] shrink-0 mt-0.5" />
          <div>
            <strong className="text-[#F2F0EB]">Редактирование сохранённой поставки:</strong>{' '}
            сохранение изменений создаст новую ревизию (v{(draft.originalVersion ?? 1) + 1}), а
            предыдущие ревизии и их снимки курсов и каталога останутся неизменными.
          </div>
        </div>
      )}

      {/* Подтверждение выхода при несохранённых изменениях (без потери данных) */}
      {showCancelConfirm && (
        <div
          role="alertdialog"
          aria-label="Несохранённые изменения"
          className="cc-alert-info p-4 space-y-3"
        >
          <p className="text-sm font-medium text-[#F2F0EB]">
            У вас есть несохранённые изменения. Выберите действие, чтобы не потерять ввод:
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void handleSave('draft')}
              disabled={savingStatus !== null}
              className="cc-btn-primary text-xs sm:text-sm"
            >
              Сохранить в черновик и закрыть
            </button>
            <button
              type="button"
              onClick={() => setShowCancelConfirm(false)}
              className="cc-btn-secondary text-xs sm:text-sm"
            >
              Остаться в редакторе
            </button>
            <button
              type="button"
              onClick={onExit}
              className="cc-btn-danger-outline text-xs sm:text-sm"
            >
              Выйти без сохранения
            </button>
          </div>
        </div>
      )}

      {/* Основные реквизиты, тариф и курсы */}
      <section className="cc-card p-4 sm:p-6 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-[#27272B] pb-3.5">
          <h3 className="text-base font-semibold text-[#F2F0EB]">Основные параметры и курсы</h3>
          <div className="flex flex-wrap items-center gap-2">
            {canPullCurrentRates && (
              <button
                type="button"
                onClick={applyWorkspaceRates}
                className="cc-btn-secondary min-h-[40px] px-3 py-1.5 text-xs"
              >
                <RefreshCw className="w-3.5 h-3.5 text-[#B89A62]" />
                <span>Подтянуть текущие курсы</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                onDraftPersist(draft);
                onNavigate('rates');
              }}
              className="min-h-[40px] px-3 py-1.5 rounded-lg text-xs font-medium text-[#B89A62] hover:bg-[#222225] transition-colors"
            >
              Настроить курсы валют
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
          <div className="sm:col-span-2">
            <label htmlFor="ship-title" className="block text-xs font-medium text-[#B5B3AE] mb-1.5">
              Название или номер поставки *
            </label>
            <input
              id="ship-title"
              type="text"
              value={draft.title}
              onChange={(e) => updateDraft((prev) => ({ ...prev, title: e.target.value }))}
              placeholder="Например: Контейнер #14 · Гуанчжоу"
              className="cc-input"
            />
          </div>

          <div>
            <label htmlFor="ship-date" className="block text-xs font-medium text-[#B5B3AE] mb-1.5">
              Дата поставки
            </label>
            <input
              id="ship-date"
              type="date"
              value={draft.shipmentDate}
              onChange={(e) => updateDraft((prev) => ({ ...prev, shipmentDate: e.target.value }))}
              className="cc-input font-mono"
            />
          </div>

          <div>
            <label htmlFor="ship-cargo" className="block text-xs font-medium text-[#B5B3AE] mb-1.5">
              Тариф карго ($/CBM) *
            </label>
            <input
              id="ship-cargo"
              type="text"
              inputMode="decimal"
              value={draft.cargoRateRaw}
              onChange={(e) => updateDraft((prev) => ({ ...prev, cargoRateRaw: e.target.value }))}
              placeholder="120"
              className="cc-input font-mono tabular-nums"
            />
          </div>

          <div className="grid grid-cols-2 sm:col-span-2 lg:col-span-1 gap-2">
            <div>
              <label htmlFor="ship-cny" className="block text-xs font-medium text-[#B5B3AE] mb-1.5">
                CNY / 1 USD *
              </label>
              <input
                id="ship-cny"
                type="text"
                inputMode="decimal"
                value={draft.cnyUsdRateRaw}
                onChange={(e) =>
                  updateDraft((prev) => ({ ...prev, cnyUsdRateRaw: e.target.value }))
                }
                placeholder="7.25"
                className="cc-input px-2.5 font-mono tabular-nums"
              />
            </div>

            <div>
              <label htmlFor="ship-uzs" className="block text-xs font-medium text-[#B5B3AE] mb-1.5">
                UZS / 1 USD *
              </label>
              <input
                id="ship-uzs"
                type="text"
                inputMode="decimal"
                value={draft.usdUzsRateRaw}
                onChange={(e) =>
                  updateDraft((prev) => ({
                    ...prev,
                    usdUzsRateRaw: e.target.value,
                    usdUzsSource: 'manual',
                  }))
                }
                placeholder="12850"
                className="cc-input px-2.5 font-mono tabular-nums"
              />
            </div>
          </div>
        </div>

        <div>
          <label htmlFor="ship-notes" className="block text-xs font-medium text-[#B5B3AE] mb-1.5">
            Примечания к поставке
          </label>
          <input
            id="ship-notes"
            type="text"
            value={draft.notes}
            onChange={(e) => updateDraft((prev) => ({ ...prev, notes: e.target.value }))}
            placeholder="Номер фуры, перевозчик, условия..."
            className="cc-input"
          />
        </div>
      </section>

      {/* Позиции товаров */}
      <section className="space-y-4">
        <div className="cc-card p-4 sm:p-5 space-y-3.5">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <h3 className="text-base font-semibold text-[#F2F0EB]">
              Товары в поставке ({draft.items.length})
            </h3>
            <button
              type="button"
              onClick={addBlankItem}
              className="cc-btn-secondary w-full sm:w-auto"
            >
              <Plus className="w-4 h-4 text-[#B89A62]" />
              <span>Добавить позицию</span>
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-1">
            <div className="flex items-center gap-2.5 min-w-0">
              <PackagePlus className="w-4 h-4 text-[#B89A62] shrink-0" />
              <select
                aria-label="Добавить товар из справочника"
                value={selectedCatalogProductId}
                onChange={(e) => {
                  const val = e.target.value;
                  setSelectedCatalogProductId(val);
                  if (val) {
                    handleAddProductFromCatalog(val);
                  }
                }}
                className="cc-input flex-1 min-w-0"
              >
                <option value="">
                  {products.length > 0
                    ? '+ Выбрать товар из справочника...'
                    : 'Справочник товаров пуст'}
                </option>
                {products.map((product) => (
                  <option key={product.id} value={product.id}>
                    {product.name}
                    {product.category_name_cache ? ` (${product.category_name_cache})` : ''}
                  </option>
                ))}
              </select>
            </div>

            {cbmEntries.length > 0 && (
              <div className="flex items-center gap-2.5 min-w-0">
                <Box className="w-4 h-4 text-[#B89A62] shrink-0" />
                <select
                  aria-label="Добавить позицию из черновика CBM"
                  value={selectedCbmEntryId}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSelectedCbmEntryId(val);
                    if (val) {
                      handleAddFromCbmEntry(val);
                    }
                  }}
                  className="cc-input flex-1 min-w-0"
                >
                  <option value="">+ Подставить из черновика CBM...</option>
                  {cbmEntries.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.name} ({entry.lengthCm}×{entry.widthCm}×{entry.heightCm} см ·{' '}
                      {entry.boxCount} мест)
                    </option>
                  ))}
                </select>
              </div>
            )}
          </div>
        </div>

        {draft.items.length === 0 ? (
          <div className="cc-card border-dashed border-[#34343A] p-8 text-center space-y-2">
            <p className="text-sm font-medium text-[#F2F0EB]">В поставке пока нет товаров</p>
            <p className="text-xs text-[#929292]">
              Выберите товар из справочника выше или нажмите «Добавить позицию».
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {draft.items.map((item, index) => {
              const calcItem = liveCalc.calculation?.items.find((ci) => ci.exact.id === item.id);
              const l = parseDecimalInput(item.boxLengthRaw);
              const w = parseDecimalInput(item.boxWidthRaw);
              const h = parseDecimalInput(item.boxHeightRaw);
              const hasCompleteDims = Boolean(l && l > 0 && w && w > 0 && h && h > 0);
              const autoDimCbm = hasCompleteDims ? calculateUnitBoxCbm(l!, w!, h!) : null;
              const convertedCnyPreview =
                item.priceCurrency !== 'CNY' && item.priceValueRaw.trim() !== ''
                  ? convertItemPriceToCnyExact(
                      item.priceValueRaw,
                      item.priceCurrency,
                      draft.cnyUsdRateRaw,
                      draft.usdUzsRateRaw
                    )
                  : null;

              const boxesNum = parseDecimalInput(item.boxesCountRaw) ?? 0;
              const unitsNum = parseDecimalInput(item.unitsPerBoxRaw) ?? 0;
              const boxCbmNum = parseDecimalInput(item.boxCbmRaw) ?? 0;
              const rowUnits = boxesNum * unitsNum;
              const rowCbm = boxesNum * boxCbmNum;

              return (
                <article
                  key={item.id}
                  className="cc-card p-4 sm:p-6 space-y-4"
                >
                  {/* Заголовок позиции и управление порядком */}
                  <div className="flex items-center justify-between gap-2 border-b border-[#27272B] pb-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="font-mono text-xs font-semibold text-[#B89A62] tabular-nums shrink-0">
                        {String(index + 1).padStart(2, '0')}
                      </span>
                      <span className="text-sm sm:text-base font-semibold text-[#F2F0EB] truncate">
                        {item.productName.trim() || `Позиция ${index + 1}`}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={index === 0}
                        onClick={() => moveItem(index, -1)}
                        aria-label={`Переместить позицию ${index + 1} вверх`}
                        className="cc-icon-btn"
                      >
                        <ArrowUp className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={index === draft.items.length - 1}
                        onClick={() => moveItem(index, 1)}
                        aria-label={`Переместить позицию ${index + 1} вниз`}
                        className="cc-icon-btn"
                      >
                        <ArrowDown className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeItem(index)}
                        aria-label={`Удалить позицию ${item.productName || index + 1}`}
                        className="cc-icon-btn-danger"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {/* Основные поля позиции */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
                    <div className="sm:col-span-2">
                      <label
                        htmlFor={`item-name-${item.id}`}
                        className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                      >
                        Название товара *
                      </label>
                      <input
                        id={`item-name-${item.id}`}
                        type="text"
                        value={item.productName}
                        onChange={(e) =>
                          updateItem(index, (prev) => ({ ...prev, productName: e.target.value }))
                        }
                        placeholder="Введите название товара"
                        className="cc-input"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor={`item-cat-${item.id}`}
                        className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                      >
                        Категория
                      </label>
                      <select
                        id={`item-cat-${item.id}`}
                        value={item.categoryName ?? ''}
                        onChange={(e) =>
                          updateItem(index, (prev) => ({
                            ...prev,
                            categoryName: e.target.value || null,
                          }))
                        }
                        className="cc-input"
                      >
                        <option value="">Без категории</option>
                        {item.categoryName &&
                          !categories.some((c) => c.name === item.categoryName) && (
                            <option value={item.categoryName}>{item.categoryName}</option>
                          )}
                        {categories.map((cat) => (
                          <option key={cat.id} value={cat.name}>
                            {cat.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label
                        htmlFor={`item-sup-${item.id}`}
                        className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                      >
                        Поставщик
                      </label>
                      <select
                        id={`item-sup-${item.id}`}
                        value={item.supplierId ?? ''}
                        onChange={(e) => {
                          const supId = e.target.value || null;
                          const sup = supId ? suppliersById.get(supId) : undefined;
                          updateItem(index, (prev) => ({
                            ...prev,
                            supplierId: supId,
                            supplierName: sup ? sup.name : null,
                          }));
                        }}
                        className="cc-input"
                      >
                        <option value="">Не указан</option>
                        {item.supplierId &&
                          !suppliersById.has(item.supplierId) &&
                          item.supplierName && (
                            <option value={item.supplierId}>{item.supplierName}</option>
                          )}
                        {suppliers.map((sup) => (
                          <option key={sup.id} value={sup.id}>
                            {sup.name}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label
                        htmlFor={`item-sku-${item.id}`}
                        className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                      >
                        Артикул (SKU)
                      </label>
                      <input
                        id={`item-sku-${item.id}`}
                        type="text"
                        value={item.sku ?? ''}
                        onChange={(e) =>
                          updateItem(index, (prev) => ({
                            ...prev,
                            sku: e.target.value || null,
                          }))
                        }
                        placeholder="Необязательно"
                        className="cc-input font-mono"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor={`item-weight-${item.id}`}
                        className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                      >
                        Вес партии (кг)
                      </label>
                      <input
                        id={`item-weight-${item.id}`}
                        type="text"
                        inputMode="decimal"
                        value={item.weight_kg ?? ''}
                        onChange={(e) =>
                          updateItem(index, (prev) => ({
                            ...prev,
                            weight_kg: e.target.value || null,
                          }))
                        }
                        placeholder="Необязательно"
                        className="cc-input font-mono tabular-nums"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor={`item-boxes-${item.id}`}
                        className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                      >
                        Коробок *
                      </label>
                      <input
                        id={`item-boxes-${item.id}`}
                        type="text"
                        inputMode="numeric"
                        value={item.boxesCountRaw}
                        onChange={(e) =>
                          updateItem(index, (prev) => ({ ...prev, boxesCountRaw: e.target.value }))
                        }
                        className="cc-input font-mono tabular-nums"
                      />
                    </div>

                    <div>
                      <label
                        htmlFor={`item-units-${item.id}`}
                        className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                      >
                        Шт в коробке *
                      </label>
                      <input
                        id={`item-units-${item.id}`}
                        type="text"
                        inputMode="numeric"
                        value={item.unitsPerBoxRaw}
                        onChange={(e) =>
                          updateItem(index, (prev) => ({
                            ...prev,
                            unitsPerBoxRaw: e.target.value,
                          }))
                        }
                        className="cc-input font-mono tabular-nums"
                      />
                      <div className="text-[11px] font-mono text-[#929292] mt-1 tabular-nums">
                        Всего: {rowUnits} шт
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2 sm:col-span-2 lg:col-span-2">
                      <div className="col-span-2">
                        <label
                          htmlFor={`item-price-${item.id}`}
                          className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                        >
                          Цена за 1 шт *
                        </label>
                        <input
                          id={`item-price-${item.id}`}
                          type="text"
                          inputMode="decimal"
                          value={item.priceValueRaw}
                          onChange={(e) =>
                            updateItem(index, (prev) => ({
                              ...prev,
                              priceValueRaw: e.target.value,
                            }))
                          }
                          placeholder="0.00"
                          className="cc-input font-mono tabular-nums"
                        />
                      </div>
                      <div>
                        <label
                          htmlFor={`item-curr-${item.id}`}
                          className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                        >
                          Валюта
                        </label>
                        <select
                          id={`item-curr-${item.id}`}
                          value={item.priceCurrency}
                          onChange={(e) =>
                            updateItem(index, (prev) => ({
                              ...prev,
                              priceCurrency: e.target.value as CurrencyCode,
                            }))
                          }
                          className="cc-input px-2.5 font-mono"
                        >
                          <option value="CNY">CNY</option>
                          <option value="USD">USD</option>
                          <option value="UZS">UZS</option>
                        </select>
                      </div>
                      {convertedCnyPreview && (
                        <div className="col-span-3 text-[11px] font-mono text-[#929292] tabular-nums">
                          ≈ {formatCurrencyValue(Number(convertedCnyPreview), 'CNY')} за 1 шт
                        </div>
                      )}
                    </div>

                    <div className="sm:col-span-2 lg:col-span-2">
                      <div className="flex items-center justify-between mb-1.5">
                        <label
                          htmlFor={`item-cbm-${item.id}`}
                          className="block text-xs font-medium text-[#B5B3AE]"
                        >
                          CBM 1 коробки *
                        </label>
                        {item.isManualCbmOverride && autoDimCbm !== null && (
                          <button
                            type="button"
                            onClick={() =>
                              updateItem(index, (prev) => ({
                                ...prev,
                                boxCbmRaw: toCbmInputString(autoDimCbm),
                                isManualCbmOverride: false,
                              }))
                            }
                            className="text-[11px] font-medium text-[#B89A62] hover:underline"
                          >
                            По габаритам
                          </button>
                        )}
                      </div>
                      <input
                        id={`item-cbm-${item.id}`}
                        type="text"
                        inputMode="decimal"
                        value={item.boxCbmRaw}
                        onChange={(e) =>
                          updateItem(index, (prev) => ({
                            ...prev,
                            boxCbmRaw: e.target.value,
                            isManualCbmOverride: true,
                          }))
                        }
                        placeholder="0.08"
                        className="cc-input font-mono tabular-nums"
                      />
                      <div className="text-[11px] font-mono text-[#929292] mt-1 tabular-nums">
                        Объём строки: {formatCbm(rowCbm)}
                      </div>
                    </div>
                  </div>

                  {/* Габариты коробки Д×Ш×В (см) */}
                  <div className="bg-[#121214] border border-[#27272B] rounded-lg p-3.5 grid grid-cols-3 sm:grid-cols-4 gap-2.5 items-end">
                    <div>
                      <label
                        htmlFor={`item-l-${item.id}`}
                        className="block text-[11px] font-medium text-[#929292] mb-1"
                      >
                        Длина (см)
                      </label>
                      <input
                        id={`item-l-${item.id}`}
                        type="text"
                        inputMode="decimal"
                        value={item.boxLengthRaw}
                        onChange={(e) =>
                          handleItemDimensionsChange(index, { boxLengthRaw: e.target.value })
                        }
                        placeholder="0"
                        className="cc-input-compact font-mono tabular-nums"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor={`item-w-${item.id}`}
                        className="block text-[11px] font-medium text-[#929292] mb-1"
                      >
                        Ширина (см)
                      </label>
                      <input
                        id={`item-w-${item.id}`}
                        type="text"
                        inputMode="decimal"
                        value={item.boxWidthRaw}
                        onChange={(e) =>
                          handleItemDimensionsChange(index, { boxWidthRaw: e.target.value })
                        }
                        placeholder="0"
                        className="cc-input-compact font-mono tabular-nums"
                      />
                    </div>
                    <div>
                      <label
                        htmlFor={`item-h-${item.id}`}
                        className="block text-[11px] font-medium text-[#929292] mb-1"
                      >
                        Высота (см)
                      </label>
                      <input
                        id={`item-h-${item.id}`}
                        type="text"
                        inputMode="decimal"
                        value={item.boxHeightRaw}
                        onChange={(e) =>
                          handleItemDimensionsChange(index, { boxHeightRaw: e.target.value })
                        }
                        placeholder="0"
                        className="cc-input-compact font-mono tabular-nums"
                      />
                    </div>
                    <div className="col-span-3 sm:col-span-1 text-[11px] text-[#929292] font-mono tabular-nums">
                      {autoDimCbm !== null
                        ? `Авто CBM: ${formatCbm(autoDimCbm)}`
                        : 'Д×Ш×В → авторасчёт CBM'}
                    </div>
                  </div>

                  {/* Живые 4 цены за единицу и итоги по позиции */}
                  {calcItem && (
                    <div className="border-t border-[#27272B] pt-4 space-y-3">
                      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
                        <div className="bg-[#121214] border border-[#27272B] rounded-lg px-3.5 py-2.5">
                          <div className="text-[#929292]">Закуп 1 шт (CNY)</div>
                          <div className="mt-0.5 text-sm font-mono font-medium tabular-nums text-[#F2F0EB]">
                            {calcItem.displayUnitPrices.purchaseCny
                              ? formatCurrencyValue(
                                  calcItem.displayUnitPrices.purchaseCny.toNumber(),
                                  'CNY'
                                )
                              : '—'}
                          </div>
                        </div>
                        <div className="bg-[#121214] border border-[#27272B] rounded-lg px-3.5 py-2.5">
                          <div className="text-[#929292]">Закуп 1 шт (USD)</div>
                          <div className="mt-0.5 text-sm font-mono font-medium tabular-nums text-[#F2F0EB]">
                            {calcItem.displayUnitPrices.purchaseUsd
                              ? formatCurrencyValue(
                                  calcItem.displayUnitPrices.purchaseUsd.toNumber(),
                                  'USD'
                                )
                              : '—'}
                          </div>
                        </div>
                        <div className="bg-[#B89A62]/10 border border-[#B89A62]/30 rounded-lg px-3.5 py-2.5">
                          <div className="text-[#D9C398]">Себест. 1 шт (USD)</div>
                          <div className="mt-0.5 text-sm font-mono font-semibold tabular-nums text-[#B89A62]">
                            {calcItem.displayUnitPrices.landedUsd
                              ? formatCurrencyValue(
                                  calcItem.displayUnitPrices.landedUsd.toNumber(),
                                  'USD'
                                )
                              : '—'}
                          </div>
                        </div>
                        <div className="bg-[#222225] border border-[#323238] rounded-lg px-3.5 py-2.5">
                          <div className="text-[#B5B3AE]">Себест. 1 шт (UZS)</div>
                          <div className="mt-0.5 text-sm font-mono font-semibold tabular-nums text-[#F2F0EB]">
                            {calcItem.displayUnitPrices.landedUzs
                              ? formatCurrencyValue(
                                  calcItem.displayUnitPrices.landedUzs.toNumber(),
                                  'UZS'
                                )
                              : '—'}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#929292] font-mono tabular-nums px-0.5">
                        <span>
                          Закуп:{' '}
                          {formatCurrencyValue(calcItem.allocated.purchaseUsd.toNumber(), 'USD')} ·
                          Карго:{' '}
                          {formatCurrencyValue(
                            calcItem.allocated.baseDeliveryUsd.toNumber(),
                            'USD'
                          )}{' '}
                          · Доп.:{' '}
                          {formatCurrencyValue(
                            calcItem.allocated.extraExpensesUsd.toNumber(),
                            'USD'
                          )}
                        </span>
                        <span className="font-semibold text-[#F2F0EB]">
                          Итого строка:{' '}
                          <span className="text-[#B89A62]">
                            {formatCurrencyValue(calcItem.allocated.totalCostUsd.toNumber(), 'USD')}
                          </span>{' '}
                          / {formatCurrencyValue(calcItem.allocated.totalCostUzs.toNumber(), 'UZS')}
                        </span>
                      </div>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Дополнительные расходы в CNY, USD и UZS */}
      <section className="cc-card p-4 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-semibold text-[#F2F0EB]">
              Дополнительные расходы ({draft.expenses.length})
            </h3>
            <p className="text-xs text-[#929292] mt-0.5">
              Учитываются в CNY, USD и UZS и распределяются пропорционально доле CBM.
            </p>
          </div>
          <button
            type="button"
            onClick={addExpense}
            className="cc-btn-secondary"
          >
            <Plus className="w-4 h-4 text-[#B89A62]" />
            <span>Добавить расход</span>
          </button>
        </div>

        {draft.expenses.length === 0 ? (
          <p className="text-xs text-[#929292]">
            Дополнительные расходы пока не добавлены (упаковка, страховка, разгрузка и т. д.).
          </p>
        ) : (
          <div className="space-y-3">
            {draft.expenses.map((exp, index) => {
              const calcExp = liveCalc.calculation?.expenses.find((ce) => ce.exact.id === exp.id);
              return (
                <div
                  key={exp.id}
                  className="p-3.5 rounded-xl border border-[#27272B] bg-[#121214] space-y-2"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center">
                    <div className="sm:col-span-5">
                      <input
                        type="text"
                        aria-label={`Название расхода №${index + 1}`}
                        value={exp.title}
                        onChange={(e) =>
                          updateExpense(index, (prev) => ({ ...prev, title: e.target.value }))
                        }
                        placeholder="Например: Страховка, упаковка, разгрузка"
                        className="cc-input"
                      />
                    </div>
                    <div className="sm:col-span-3">
                      <input
                        type="text"
                        inputMode="decimal"
                        aria-label={`Сумма расхода №${index + 1}`}
                        value={exp.amountRaw}
                        onChange={(e) =>
                          updateExpense(index, (prev) => ({ ...prev, amountRaw: e.target.value }))
                        }
                        placeholder="0"
                        className="cc-input font-mono tabular-nums"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <select
                        aria-label={`Валюта расхода №${index + 1}`}
                        value={exp.currency}
                        onChange={(e) =>
                          updateExpense(index, (prev) => ({
                            ...prev,
                            currency: e.target.value as CurrencyCode,
                          }))
                        }
                        className="cc-input px-2.5 font-mono"
                      >
                        <option value="USD">USD</option>
                        <option value="CNY">CNY</option>
                        <option value="UZS">UZS</option>
                      </select>
                    </div>
                    <div className="sm:col-span-2 flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        disabled={index === 0}
                        onClick={() => moveExpense(index, -1)}
                        aria-label={`Переместить расход ${index + 1} вверх`}
                        className="cc-icon-btn"
                      >
                        <ArrowUp className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        disabled={index === draft.expenses.length - 1}
                        onClick={() => moveExpense(index, 1)}
                        aria-label={`Переместить расход ${index + 1} вниз`}
                        className="cc-icon-btn"
                      >
                        <ArrowDown className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeExpense(index)}
                        aria-label={`Удалить расход ${exp.title || index + 1}`}
                        className="cc-icon-btn-danger"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                  {calcExp && (
                    <div className="text-xs font-mono text-[#929292] text-right tabular-nums">
                      В пересчёте:{' '}
                      <span className="text-[#D6D3CD]">
                        {formatCurrencyValue(calcExp.displayAmountUsd.toNumber(), 'USD')}
                      </span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Итоговая сводка расчёта и кнопки сохранения */}
      <section className="cc-card p-4 sm:p-6 space-y-5">
        <div className="flex items-center gap-2 text-base font-semibold text-[#F2F0EB]">
          <Calculator className="w-4 h-4 text-[#B89A62]" />
          <span>Итоговая себестоимость поставки</span>
        </div>

        {liveCalc.calculation ? (
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4 pt-1">
            <div className="space-y-1">
              <div className="text-xs text-[#929292]">Общий объём</div>
              <div className="text-lg font-mono font-semibold tabular-nums text-[#F2F0EB]">
                {formatCbm(liveCalc.calculation.totalsDisplay.totalCbmDetail.toNumber())}
              </div>
            </div>
            <div className="space-y-1">
              <div className="text-xs text-[#929292]">Закупка товара</div>
              <div className="text-lg font-mono font-semibold tabular-nums text-[#F2F0EB]">
                {formatCurrencyValue(
                  liveCalc.calculation.totalsDisplay.totalPurchaseUsd.toNumber(),
                  'USD'
                )}
              </div>
              <div className="text-xs font-mono text-[#929292] tabular-nums">
                {formatCurrencyValue(
                  liveCalc.calculation.totalsDisplay.totalPurchaseCny.toNumber(),
                  'CNY'
                )}
              </div>
            </div>
            <div className="space-y-1">
              <div className="text-xs text-[#929292]">Доставка карго</div>
              <div className="text-lg font-mono font-semibold tabular-nums text-[#F2F0EB]">
                {formatCurrencyValue(
                  liveCalc.calculation.totalsDisplay.totalBaseDeliveryUsd.toNumber(),
                  'USD'
                )}
              </div>
            </div>
            <div className="space-y-1">
              <div className="text-xs text-[#929292]">Доп. расходы</div>
              <div className="text-lg font-mono font-semibold tabular-nums text-[#F2F0EB]">
                {formatCurrencyValue(
                  liveCalc.calculation.totalsDisplay.totalExtraExpensesUsd.toNumber(),
                  'USD'
                )}
              </div>
            </div>
            <div className="col-span-2 md:col-span-1 space-y-1 pt-2 md:pt-0 border-t md:border-t-0 border-[#27272B]">
              <div className="text-xs text-[#D9C398]">Итого себестоимость</div>
              <div className="text-xl sm:text-2xl font-mono font-semibold tabular-nums text-[#B89A62]">
                {formatCurrencyValue(
                  liveCalc.calculation.totalsDisplay.totalCostUsd.toNumber(),
                  'USD'
                )}
              </div>
              <div className="text-xs font-mono font-medium tabular-nums text-[#D6D3CD]">
                {formatCurrencyValue(
                  liveCalc.calculation.totalsDisplay.totalCostUzs.toNumber(),
                  'UZS'
                )}
              </div>
            </div>
          </div>
        ) : (
          <p className="text-sm cc-alert-warning px-4 py-3">
            {liveCalc.reason ?? 'Заполните курсы и параметры позиций для расчёта.'}
          </p>
        )}

        {errorMessage && (
          <div role="alert" className="text-sm cc-alert-error px-4 py-3 font-medium">
            {errorMessage}
          </div>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center justify-end gap-2.5 sm:gap-3 pt-4 border-t border-[#27272B]">
          <button
            type="button"
            onClick={handleBackClick}
            className="cc-btn-ghost border border-[#2E2E33] w-full sm:w-auto"
          >
            Отмена
          </button>

          <button
            type="button"
            disabled={savingStatus !== null}
            onClick={() => void handleSave('draft')}
            className="cc-btn-secondary w-full sm:w-auto"
          >
            <Save className="w-4 h-4 text-[#B5B3AE]" />
            <span>
              {savingStatus === 'draft' ? 'Сохранение черновика...' : 'Сохранить черновик'}
            </span>
          </button>

          <button
            type="button"
            disabled={savingStatus !== null}
            onClick={() => void handleSave('saved')}
            className="cc-btn-primary w-full sm:w-auto"
          >
            <Save className="w-4 h-4" />
            <span>
              {savingStatus === 'saved'
                ? 'Сохранение поставки...'
                : isEditingSaved
                  ? 'Сохранить новую ревизию'
                  : 'Сохранить поставку'}
            </span>
          </button>
        </div>
      </section>
    </div>
  );
}
