import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  Box,
  Coins,
  Eye,
  FileSpreadsheet,
  History,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  cargoDb,
  type InvoiceImportDraftRecord,
  type ShipmentEditorDraftRecord,
  type ShipmentStatus,
} from '../db/cargoDb';
import { listCategories, listProducts, listSuppliers } from '../db/catalogRepo';
import {
  clearInvoiceImportDraft,
  loadInvoiceImportDraft,
} from '../db/invoiceImportDraftStore';
import {
  duplicateShipment,
  getShipmentDetails,
  listShipments,
  softDeleteShipment,
  type ShipmentDetails,
} from '../db/shipmentsRepo';
import type { CbmPackageEntry, ExchangeRates, WorkspaceTab } from '../types/cargo';
import { sumEntriesCbm } from '../utils/cbm';
import { formatCbm, formatCurrencyValue, formatDateTimeRu, formatRateNumber } from '../utils/format';
import {
  buildEditorDraftFromShipment,
  buildInitialEditorDraft,
  buildShipmentSummaries,
  clearShipmentEditorDraft,
  filterShipmentSummaries,
  loadShipmentEditorDraft,
  saveShipmentEditorDraft,
  type ShipmentStatusFilter,
} from '../utils/shipmentHelpers';
import { downloadShipmentsListXlsx } from '../services/excelExport';
import { InvoiceReviewView } from './InvoiceReviewView';
import { ShipmentDetailView } from './ShipmentDetailView';
import { ShipmentEditor } from './ShipmentEditor';

interface ShipmentsWorkspaceProps {
  userId: string;
  rates: ExchangeRates;
  cbmEntries: CbmPackageEntry[];
  requestedShipmentId?: string | null;
  onClearRequestedShipmentId?: () => void;
  onShipmentsChanged: () => void;
  onNavigate: (tab: WorkspaceTab) => void;
}

type WorkspaceMode =
  | { kind: 'list' }
  | { kind: 'detail'; details: ShipmentDetails }
  | { kind: 'edit'; draft: ShipmentEditorDraftRecord }
  | { kind: 'import_invoice' };

export function ShipmentsWorkspace({
  userId,
  rates,
  cbmEntries,
  requestedShipmentId,
  onClearRequestedShipmentId,
  onShipmentsChanged,
  onNavigate,
}: ShipmentsWorkspaceProps) {
  const [mode, setMode] = useState<WorkspaceMode>({ kind: 'list' });
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<ShipmentStatusFilter>('ALL');
  const [recoveryDraft, setRecoveryDraft] = useState<ShipmentEditorDraftRecord | null>(null);
  const [importDraft, setImportDraft] = useState<InvoiceImportDraftRecord | null>(null);
  const [pendingEditWarningId, setPendingEditWarningId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [isExportingList, setIsExportingList] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  // Реактивные данные из Dexie с жёсткой изоляцией по user_id
  const shipments = useLiveQuery(() => listShipments(userId), [userId]);
  const shipmentItems = useLiveQuery(
    () =>
      cargoDb.shipment_items
        .filter((row) => row.user_id === userId && row.deleted_at === null)
        .toArray(),
    [userId]
  );
  const shipmentRevisions = useLiveQuery(
    () => cargoDb.shipment_revisions.filter((row) => row.user_id === userId).toArray(),
    [userId]
  );
  const categories = useLiveQuery(() => listCategories(userId), [userId]);
  const suppliers = useLiveQuery(() => listSuppliers(userId), [userId]);
  const products = useLiveQuery(() => listProducts(userId), [userId]);

  // Загружаем незавершённый черновик редактора и импорта инвойса из Dexie при старте / смене userId
  useEffect(() => {
    let cancelled = false;
    void Promise.all([
      loadShipmentEditorDraft(userId),
      loadInvoiceImportDraft(userId),
    ]).then(([foundEditorDraft, foundImportDraft]) => {
      if (!cancelled) {
        setRecoveryDraft(foundEditorDraft);
        setImportDraft(foundImportDraft);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  // Открытие конкретной поставки при переходе из Архива
  useEffect(() => {
    if (!requestedShipmentId) {
      return;
    }
    let cancelled = false;
    void getShipmentDetails(userId, requestedShipmentId).then((details) => {
      if (cancelled) {
        return;
      }
      if (details) {
        setMode({ kind: 'detail', details });
      }
      onClearRequestedShipmentId?.();
    });
    return () => {
      cancelled = true;
    };
  }, [requestedShipmentId, userId, onClearRequestedShipmentId]);

  const isLoading =
    shipments === undefined ||
    shipmentItems === undefined ||
    shipmentRevisions === undefined ||
    categories === undefined ||
    suppliers === undefined ||
    products === undefined;

  const summaries = useMemo(
    () =>
      buildShipmentSummaries(shipments ?? [], shipmentItems ?? [], shipmentRevisions ?? []),
    [shipments, shipmentItems, shipmentRevisions]
  );

  const filteredSummaries = useMemo(
    () =>
      filterShipmentSummaries(summaries, {
        searchQuery,
        statusFilter,
      }),
    [summaries, searchQuery, statusFilter]
  );

  const handleDraftPersist = useCallback(
    (draft: ShipmentEditorDraftRecord) => {
      setRecoveryDraft(draft);
      void saveShipmentEditorDraft(userId, draft);
    },
    [userId]
  );

  async function handleDiscardRecoveryDraft() {
    await clearShipmentEditorDraft(userId);
    setRecoveryDraft(null);
  }

  async function handleDiscardImportDraft() {
    await clearInvoiceImportDraft(userId);
    setImportDraft(null);
  }

  function handleStartNewShipment() {
    setFeedback(null);
    setPendingEditWarningId(null);
    const initial = buildInitialEditorDraft(userId, rates);
    setMode({ kind: 'edit', draft: initial });
  }

  function handleStartInvoiceImport() {
    setFeedback(null);
    setPendingEditWarningId(null);
    setMode({ kind: 'import_invoice' });
  }

  function handleConfirmImportToEditor(draft: ShipmentEditorDraftRecord, notice: string) {
    setImportDraft(null);
    setRecoveryDraft(draft);
    void saveShipmentEditorDraft(userId, draft);
    setFeedback({ type: 'success', text: notice });
    setMode({ kind: 'edit', draft });
  }

  async function handleOpenDetail(shipmentId: string) {
    setFeedback(null);
    const details = await getShipmentDetails(userId, shipmentId);
    if (!details) {
      setFeedback({ type: 'error', text: 'Не удалось загрузить данные поставки.' });
      return;
    }
    setMode({ kind: 'detail', details });
  }

  async function handleOpenEditorForShipment(shipmentId: string) {
    setFeedback(null);
    setPendingEditWarningId(null);
    const details = await getShipmentDetails(userId, shipmentId);
    if (!details) {
      setFeedback({ type: 'error', text: 'Поставка не найдена.' });
      return;
    }
    const draft = buildEditorDraftFromShipment(
      userId,
      details.shipment,
      details.items,
      details.expenses
    );
    setMode({ kind: 'edit', draft });
  }

  async function handleDuplicate(shipmentId: string) {
    setFeedback(null);
    const duplicated = await duplicateShipment(userId, shipmentId);
    if (!duplicated) {
      setFeedback({ type: 'error', text: 'Не удалось дублировать поставку.' });
      return;
    }
    onShipmentsChanged();
    const draft = buildEditorDraftFromShipment(
      userId,
      duplicated.shipment,
      duplicated.items,
      duplicated.expenses
    );
    setMode({ kind: 'edit', draft });
    setFeedback({ type: 'success', text: 'Создана копия поставки в статусе «Черновик».' });
  }

  async function handleDeleteShipment(shipmentId: string) {
    setFeedback(null);
    const deleted = await softDeleteShipment(userId, shipmentId);
    setConfirmDeleteId(null);
    if (deleted) {
      if (recoveryDraft?.shipmentId === shipmentId) {
        await clearShipmentEditorDraft(userId);
        setRecoveryDraft(null);
      }
      onShipmentsChanged();
      setMode({ kind: 'list' });
      setFeedback({ type: 'success', text: 'Поставка удалена.' });
    }
  }

  async function handleSavedInEditor(details: ShipmentDetails, savedStatus: ShipmentStatus) {
    await clearShipmentEditorDraft(userId);
    setRecoveryDraft(null);
    onShipmentsChanged();
    if (savedStatus === 'saved') {
      setMode({ kind: 'detail', details });
      setFeedback({
        type: 'success',
        text: `Поставка сохранена (ревизия #${details.revisions[0]?.revision_number ?? 1}).`,
      });
    } else {
      setMode({ kind: 'list' });
      setFeedback({ type: 'success', text: 'Черновик поставки сохранён.' });
    }
  }

  async function handleExportListXlsx() {
    setFeedback(null);
    setIsExportingList(true);
    try {
      const { fileName, count } = await downloadShipmentsListXlsx(userId);
      setFeedback({
        type: 'success',
        text: `Список поставок (${count} шт.) выгружен в Excel: ${fileName}`,
      });
    } catch (error) {
      setFeedback({
        type: 'error',
        text:
          error instanceof Error ? error.message : 'Не удалось выгрузить список поставок в Excel.',
      });
    } finally {
      setIsExportingList(false);
    }
  }

  // Экран импорта и проверки инвойса (.xlsx / .csv / фото / PDF)
  if (mode.kind === 'import_invoice') {
    return (
      <InvoiceReviewView
        userId={userId}
        rates={rates}
        categories={categories ?? []}
        suppliers={suppliers ?? []}
        products={products ?? []}
        existingShipments={shipments ?? []}
        activeEditorDraft={recoveryDraft}
        initialImportDraft={importDraft}
        onDraftChanged={setImportDraft}
        onConfirmToShipmentEditor={handleConfirmImportToEditor}
        onCancel={() => setMode({ kind: 'list' })}
      />
    );
  }

  // Экран редактирования / создания
  if (mode.kind === 'edit') {
    return (
      <div className="space-y-4">
        {feedback && (
          <div
            role={feedback.type === 'error' ? 'alert' : 'status'}
            className={`${feedback.type === 'error' ? 'cc-alert-error' : 'cc-alert-success'} px-4 py-3 text-sm flex items-center justify-between gap-3`}
          >
            <span>{feedback.text}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              aria-label="Скрыть уведомление"
              className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg hover:bg-white/5"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}
        <ShipmentEditor
          key={`${mode.draft.shipmentId ?? 'new'}-${mode.draft.savedAt}`}
          userId={userId}
          initialDraft={mode.draft}
          currentRates={rates}
          cbmEntries={cbmEntries}
          categories={categories ?? []}
          suppliers={suppliers ?? []}
          products={products ?? []}
          onDraftPersist={handleDraftPersist}
          onSaved={handleSavedInEditor}
          onExit={() => {
            void handleDiscardRecoveryDraft();
            setMode({ kind: 'list' });
          }}
          onNavigate={onNavigate}
        />
      </div>
    );
  }

  // Экран просмотра поставки и ревизий
  if (mode.kind === 'detail') {
    const detailShipment = mode.details.shipment;
    return (
      <div className="space-y-4">
        {feedback && (
          <div
            role={feedback.type === 'error' ? 'alert' : 'status'}
            className={`${feedback.type === 'error' ? 'cc-alert-error' : 'cc-alert-success'} px-4 py-3 text-sm flex items-center justify-between gap-3`}
          >
            <span>{feedback.text}</span>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              aria-label="Скрыть уведомление"
              className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg hover:bg-white/5"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        <ShipmentDetailView
          details={mode.details}
          onBack={() => setMode({ kind: 'list' })}
          onEdit={() => void handleOpenEditorForShipment(detailShipment.id)}
          onDuplicate={() => void handleDuplicate(detailShipment.id)}
          onDelete={() => handleDeleteShipment(detailShipment.id)}
        />
      </div>
    );
  }

  // Список поставок
  const ratesConfigured = Boolean(rates.cnyPerUsd && rates.uzsPerUsd);
  const cbmTotal = sumEntriesCbm(cbmEntries);

  return (
    <div className="space-y-4 sm:space-y-6">
      {/* Заголовок и основная кнопка */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-3 sm:gap-4">
        <div className="space-y-1 sm:space-y-1.5 min-w-0">
          <h2 className="text-lg sm:text-2xl md:text-[26px] font-semibold tracking-tight text-[#F2F0EB]">
            Поставки и расчёт себестоимости
          </h2>
          <p className="hidden sm:block text-sm text-[#929292] max-w-2xl">
            Создавайте поставки, распределяйте доставку и доп. расходы по CBM и сохраняйте
            ревизии расчётов.
          </p>
        </div>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 sm:gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleStartInvoiceImport}
            className="cc-btn-secondary w-full sm:w-auto px-3 sm:px-4 text-xs sm:text-sm"
          >
            <Upload className="w-4 h-4 text-[#B89A62] shrink-0" />
            <span className="sm:hidden">Импорт</span>
            <span className="hidden sm:inline">Импорт инвойса</span>
          </button>

          <button
            type="button"
            disabled={isExportingList || summaries.length === 0}
            onClick={() => void handleExportListXlsx()}
            className="cc-btn-secondary w-full sm:w-auto px-3 sm:px-4 text-xs sm:text-sm"
          >
            <FileSpreadsheet className="w-4 h-4 text-[#6FA67E] shrink-0" />
            <span className="sm:hidden">{isExportingList ? 'Экспорт...' : 'Excel'}</span>
            <span className="hidden sm:inline">
              {isExportingList ? 'Экспорт...' : 'Экспорт списка в Excel'}
            </span>
          </button>

          <button
            type="button"
            onClick={handleStartNewShipment}
            className="cc-btn-primary col-span-2 sm:col-span-1 w-full sm:w-auto"
          >
            <Plus className="w-4 h-4" />
            <span>Новая поставка</span>
          </button>
        </div>
      </div>

      {/* Баннер восстановления незавершённого импорта инвойса */}
      {importDraft && (
        <div className="cc-alert-warning p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <div className="text-sm font-semibold text-[#F2F0EB]">
              Обнаружен незавершённый импорт инвойса:{' '}
              <span className="text-[#C99D55]">
                «
                {importDraft.extraction.sourceFiles[0]?.fileName ||
                  importDraft.extraction.documentNumber ||
                  'Инвойс'}
                »
              </span>
            </div>
            <div className="text-xs text-[#B5B3AE]">
              Сохранено локально: {formatDateTimeRu(importDraft.savedAt)} · Позиций:{' '}
              {importDraft.extraction.items.length} · Расходов:{' '}
              {importDraft.extraction.expenses.length}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleStartInvoiceImport}
              className="cc-btn-primary px-4 py-2 text-xs sm:text-sm"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Продолжить проверку</span>
            </button>
            <button
              type="button"
              onClick={() => void handleDiscardImportDraft()}
              className="cc-btn-secondary px-3 py-2 text-xs sm:text-sm"
            >
              Удалить
            </button>
          </div>
        </div>
      )}

      {/* Баннер восстановления незавершённого ввода */}
      {recoveryDraft && (
        <div className="cc-alert-info p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-0.5 min-w-0">
            <div className="text-sm font-semibold text-[#F2F0EB]">
              Обнаружен незавершённый ввод:{' '}
              <span className="text-[#B89A62]">
                «{recoveryDraft.title.trim() || 'Поставка без названия'}»
              </span>
            </div>
            <div className="text-xs text-[#B5B3AE]">
              Сохранено локально: {formatDateTimeRu(recoveryDraft.savedAt)} · Позиций:{' '}
              {recoveryDraft.items.length}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setMode({ kind: 'edit', draft: recoveryDraft })}
              className="cc-btn-primary px-4 py-2 text-xs sm:text-sm"
            >
              <RotateCcw className="w-4 h-4" />
              <span>Восстановить ввод</span>
            </button>
            <button
              type="button"
              onClick={() => void handleDiscardRecoveryDraft()}
              className="cc-btn-secondary px-3 py-2 text-xs sm:text-sm"
            >
              Удалить
            </button>
          </div>
        </div>
      )}

      {/* Компактная сводка курсов и черновика CBM */}
      <section className="grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-4">
        <div className="cc-card p-3.5 sm:px-5 sm:py-4 flex items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 text-xs font-medium text-[#929292]">
              <Coins className="w-3.5 h-3.5 text-[#B89A62] shrink-0" />
              <span>Актуальные курсы по умолчанию</span>
            </div>
            <div className="text-xs sm:text-sm font-mono tabular-nums text-[#F2F0EB] break-words">
              {ratesConfigured
                ? `1 USD = ${formatRateNumber(rates.cnyPerUsd)} CNY · ${formatRateNumber(rates.uzsPerUsd, 2)} UZS`
                : 'Курсы ещё не заданы'}
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('rates')}
            className="min-h-[38px] sm:min-h-[40px] px-3 sm:px-3.5 py-1.5 rounded-lg border border-[#323238] bg-[#222225] text-xs font-medium text-[#D6D3CD] hover:border-[#B89A62]/60 hover:text-[#F2F0EB] transition-colors whitespace-nowrap shrink-0"
          >
            Курсы
          </button>
        </div>

        <div className="cc-card p-3.5 sm:px-5 sm:py-4 flex items-center justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 text-xs font-medium text-[#929292]">
              <Box className="w-3.5 h-3.5 text-[#B89A62] shrink-0" />
              <span>Черновик объёма (CBM)</span>
            </div>
            <div className="text-xs sm:text-sm font-mono tabular-nums text-[#F2F0EB] break-words">
              Позиций: {cbmEntries.length} · Объём: {formatCbm(cbmTotal, 3)}
            </div>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('cbm')}
            className="min-h-[38px] sm:min-h-[40px] px-3 sm:px-3.5 py-1.5 rounded-lg border border-[#323238] bg-[#222225] text-xs font-medium text-[#D6D3CD] hover:border-[#B89A62]/60 hover:text-[#F2F0EB] transition-colors whitespace-nowrap shrink-0"
          >
            <span className="sm:hidden">Открыть</span>
            <span className="hidden sm:inline">Калькулятор CBM</span>
          </button>
        </div>
      </section>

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

      {/* Поиск и фильтр по статусу */}
      <div className="cc-card p-3.5 sm:p-4 flex flex-col sm:flex-row sm:items-center gap-2.5 sm:gap-3">
        <div className="relative w-full sm:flex-1 min-w-0">
          <Search className="w-4 h-4 text-[#737378] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Поиск поставок..."
            aria-label="Поиск поставок"
            className="cc-input pl-10"
          />
        </div>

        <select
          aria-label="Фильтр по статусу поставки"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as ShipmentStatusFilter)}
          className="cc-input sm:w-auto sm:min-w-[200px]"
        >
          <option value="ALL">Все статусы ({summaries.length})</option>
          <option value="saved">
            Сохранённые ({summaries.filter((s) => s.shipment.status === 'saved').length})
          </option>
          <option value="draft">
            Черновики ({summaries.filter((s) => s.shipment.status === 'draft').length})
          </option>
        </select>
      </div>

      {/* Список поставок */}
      <section className="cc-card overflow-hidden">
        {isLoading ? (
          <div className="p-6 space-y-3 animate-pulse">
            <div className="h-5 w-48 bg-[#222225] rounded" />
            <div className="h-4 w-72 bg-[#222225]/70 rounded" />
          </div>
        ) : filteredSummaries.length === 0 ? (
          <div className="px-6 py-14 text-center space-y-2.5">
            <p className="text-base font-medium text-[#F2F0EB]">
              {summaries.length === 0
                ? 'Поставок пока нет'
                : 'По вашему запросу поставки не найдены'}
            </p>
            <p className="text-xs sm:text-sm text-[#929292] max-w-md mx-auto">
              {summaries.length === 0
                ? 'Нажмите «Новая поставка», чтобы рассчитать партию из каталога или вручную.'
                : 'Попробуйте изменить текст поиска или переключить фильтр статуса.'}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#27272B]">
            {filteredSummaries.map((summary) => {
              const { shipment } = summary;
              const isSaved = shipment.status === 'saved';
              const showEditWarning = pendingEditWarningId === shipment.id;
              const showDeleteConfirm = confirmDeleteId === shipment.id;

              return (
                <div
                  key={shipment.id}
                  className="p-4 sm:px-6 sm:py-5 space-y-3 hover:bg-[#1C1C1F] transition-colors"
                >
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div className="space-y-1.5 min-w-0">
                      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
                        <button
                          type="button"
                          onClick={() => void handleOpenDetail(shipment.id)}
                          className="text-left text-base font-semibold text-[#F2F0EB] hover:text-[#B89A62] transition-colors break-words"
                        >
                          {shipment.title || 'Черновик без названия'}
                        </button>
                        <span
                          className={`text-xs font-medium ${
                            isSaved ? 'text-[#6FA67E]' : 'text-[#C99D55]'
                          }`}
                        >
                          {isSaved ? 'Сохранена' : 'Черновик'}
                        </span>
                        {summary.revisionsCount > 0 && (
                          <span className="inline-flex items-center gap-1 text-xs font-mono text-[#929292]">
                            <History className="w-3.5 h-3.5 text-[#737378]" />
                            Ревизий: {summary.revisionsCount}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#929292]">
                        <span>Дата: {shipment.shipment_date || 'Не указана'}</span>
                        <span aria-hidden="true" className="text-[#45454D]">
                          ·
                        </span>
                        <span className="font-mono tabular-nums">
                          Товаров: {summary.itemsCount} · Поставщиков: {summary.suppliersCount}
                        </span>
                        <span aria-hidden="true" className="text-[#45454D]">
                          ·
                        </span>
                        <span className="font-mono tabular-nums text-[#B5B3AE]">
                          Объём: {formatCbm(Number(shipment.total_cbm), 3)}
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-col sm:flex-row sm:items-center justify-between lg:justify-end gap-4 sm:gap-6 shrink-0">
                      <div className="grid grid-cols-2 sm:flex sm:items-center gap-4 sm:gap-7 text-left sm:text-right">
                        <div>
                          <div className="text-[11px] text-[#929292]">Закупка товара</div>
                          <div className="mt-0.5 text-sm font-mono font-medium tabular-nums text-[#D6D3CD]">
                            {summary.totalPurchaseUsd !== null
                              ? formatCurrencyValue(summary.totalPurchaseUsd, 'USD')
                              : summary.totalPurchaseCny !== null
                                ? formatCurrencyValue(summary.totalPurchaseCny, 'CNY')
                                : '—'}
                          </div>
                        </div>
                        <div>
                          <div className="text-[11px] text-[#929292]">Полная себестоимость</div>
                          <div className="mt-0.5 text-base font-mono font-semibold tabular-nums text-[#B89A62]">
                            {formatCurrencyValue(Number(shipment.total_cost_usd), 'USD')}
                          </div>
                          <div className="text-xs font-mono tabular-nums text-[#929292]">
                            {formatCurrencyValue(Number(shipment.total_cost_uzs), 'UZS')}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => void handleOpenDetail(shipment.id)}
                          className="cc-btn-secondary px-3 py-2 text-xs"
                        >
                          <Eye className="w-4 h-4 text-[#B5B3AE]" />
                          <span>Открыть</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            if (isSaved) {
                              setConfirmDeleteId(null);
                              setPendingEditWarningId(shipment.id);
                            } else {
                              void handleOpenEditorForShipment(shipment.id);
                            }
                          }}
                          className="cc-btn-secondary px-3 py-2 text-xs"
                        >
                          <Pencil className="w-4 h-4 text-[#B5B3AE]" />
                          <span>Изменить</span>
                        </button>

                        {!showDeleteConfirm && (
                          <button
                            type="button"
                            onClick={() => {
                              setPendingEditWarningId(null);
                              setConfirmDeleteId(shipment.id);
                            }}
                            aria-label={`Удалить поставку ${shipment.title}`}
                            className="cc-icon-btn-danger"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Предупреждение перед редактированием сохранённой поставки */}
                  {showEditWarning && (
                    <div
                      role="alertdialog"
                      className="cc-alert-warning p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs"
                    >
                      <div className="flex items-start gap-2.5">
                        <AlertTriangle className="w-4 h-4 text-[#C99D55] shrink-0 mt-0.5" />
                        <span>
                          Поставка «{shipment.title}» уже сохранена (v{shipment.version}).
                          Редактирование создаст новую ревизию v{shipment.version + 1}, а
                          предыдущие ревизии останутся неизменными.
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleOpenEditorForShipment(shipment.id)}
                          className="cc-btn-primary min-h-[40px] px-3.5 py-1.5 text-xs whitespace-normal text-center sm:whitespace-nowrap"
                        >
                          Продолжить редактирование
                        </button>
                        <button
                          type="button"
                          onClick={() => setPendingEditWarningId(null)}
                          className="cc-btn-secondary min-h-[40px] px-3 py-1.5 text-xs"
                        >
                          Отмена
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Подтверждение мягкого удаления */}
                  {showDeleteConfirm && (
                    <div className="cc-alert-error p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                      <span className="min-w-0 break-words">
                        Удалить поставку «{shipment.title || 'Без названия'}»?
                      </span>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => void handleDeleteShipment(shipment.id)}
                          className="cc-btn-danger min-h-[40px] px-3.5 py-1.5 text-xs"
                        >
                          Подтвердить удаление
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="cc-btn-secondary min-h-[40px] px-3 py-1.5 text-xs"
                        >
                          Отмена
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
