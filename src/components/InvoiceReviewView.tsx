import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  FileSpreadsheet,
  Info,
  Plus,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Truck,
  Upload,
  Wrench,
} from 'lucide-react';
import { CalcDecimal, type CurrencyCode } from '../core/calculator';
import type {
  DbCategory,
  DbProduct,
  DbShipment,
  DbSupplier,
  InvoiceImportDraftRecord,
  ShipmentEditorDraftRecord,
} from '../db/cargoDb';
import { clearInvoiceImportDraft, saveInvoiceImportDraft } from '../db/invoiceImportDraftStore';
import { getShipmentDetails } from '../db/shipmentsRepo';
import {
  extractInvoiceFromSheet,
  INVOICE_COLUMN_LABELS_RU,
  parseInvoiceFileLocally,
  type ColumnMapping,
  type InvoiceColumnKey,
  type LocalSpreadsheetParseResult,
} from '../services/excelInvoiceParser';
import type { UserCatalogSnapshot } from '../services/invoiceCatalogMatcher';
import {
  applyCargoInvoiceToDraft,
  buildShipmentDraftFromSupplierInvoice,
} from '../services/invoiceToDraftAdapter';
import { validateExtractedInvoice } from '../services/invoiceValidator';
import type { InvoiceOcrMeta } from '../services/invoiceOcrClient';
import { InvoiceMediaIntakePanel } from './InvoiceMediaIntakePanel';
import type { ExchangeRates } from '../types/cargo';
import type {
  InvoiceDocumentType,
  InvoiceValidationIssue,
  RawExtractedCargoInfo,
  RawExtractedInvoiceExpense,
  RawExtractedInvoiceItem,
  RawInvoiceExtraction,
} from '../types/invoiceImport';
import {
  buildEditorDraftFromShipment,
  createClientEntityId,
} from '../utils/shipmentHelpers';

interface InvoiceReviewViewProps {
  userId: string;
  rates: ExchangeRates;
  categories: DbCategory[];
  suppliers: DbSupplier[];
  products: DbProduct[];
  existingShipments: DbShipment[];
  activeEditorDraft: ShipmentEditorDraftRecord | null;
  initialImportDraft: InvoiceImportDraftRecord | null;
  onDraftChanged: (draft: InvoiceImportDraftRecord | null) => void;
  onConfirmToShipmentEditor: (draft: ShipmentEditorDraftRecord, notice: string) => void;
  onCancel: () => void;
}

const CURRENCIES: CurrencyCode[] = ['CNY', 'USD', 'UZS'];
const COLUMN_KEY_OPTIONS: Array<InvoiceColumnKey | 'ignore'> = [
  'ignore',
  'originalName',
  'translatedName',
  'sku',
  'boxesCount',
  'unitsPerBox',
  'totalQty',
  'unitPrice',
  'currency',
  'lineTotal',
  'dimensionsRaw',
  'boxLengthCm',
  'boxWidthCm',
  'boxHeightCm',
  'boxCbm',
  'totalCbm',
  'grossWeightKg',
  'netWeightKg',
  'supplierName',
  'categoryName',
  'notes',
];

function parseOptionalIntInput(raw: string): number | null {
  const clean = raw.trim().replace(/\s+/g, '');
  if (!clean) return null;
  const num = Number(clean);
  if (!Number.isInteger(num) || num <= 0) return null;
  return num;
}

function parseOptionalPositiveNum(raw: string): number | null {
  const clean = raw.trim().replace(/\s+/g, '').replace(',', '.');
  if (!clean) return null;
  const num = Number(clean);
  if (!Number.isFinite(num) || num <= 0) return null;
  return num;
}

function issueIcon(severity: InvoiceValidationIssue['severity']) {
  if (severity === 'error') {
    return <AlertCircle className="w-3.5 h-3.5 text-[#E08A8A] shrink-0 mt-0.5" />;
  }
  if (severity === 'warning') {
    return <AlertTriangle className="w-3.5 h-3.5 text-[#C99D55] shrink-0 mt-0.5" />;
  }
  return <Info className="w-3.5 h-3.5 text-[#B89A62] shrink-0 mt-0.5" />;
}

export function InvoiceReviewView({
  userId,
  rates,
  categories,
  suppliers,
  products,
  existingShipments,
  activeEditorDraft,
  initialImportDraft,
  onDraftChanged,
  onConfirmToShipmentEditor,
  onCancel,
}: InvoiceReviewViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [sessionId, setSessionId] = useState<string>(
    initialImportDraft?.sessionId ?? createClientEntityId()
  );
  const [parsedSpreadsheet, setParsedSpreadsheet] = useState<LocalSpreadsheetParseResult | null>(
    null
  );
  const [extraction, setExtraction] = useState<RawInvoiceExtraction | null>(
    initialImportDraft?.extraction ?? null
  );
  const [selectedItemIds, setSelectedItemIds] = useState<string[]>(
    initialImportDraft?.selectedItemIds ??
      initialImportDraft?.extraction.items.map((i) => i.id) ??
      []
  );
  const [selectedExpenseIds, setSelectedExpenseIds] = useState<string[]>(
    initialImportDraft?.selectedExpenseIds ??
      initialImportDraft?.extraction.expenses.map((e) => e.id) ??
      []
  );
  const [applyCatalogCbmIfMissing, setApplyCatalogCbmIfMissing] = useState<boolean>(
    initialImportDraft?.applyCatalogCbmIfMissing ?? true
  );
  const [targetMode, setTargetMode] = useState<'new_shipment' | 'apply_cargo_to_shipment'>(
    initialImportDraft?.targetMode ?? 'new_shipment'
  );
  const [targetShipmentId, setTargetShipmentId] = useState<string | null>(
    initialImportDraft?.targetShipmentId ??
      (activeEditorDraft ? '__active_draft__' : existingShipments[0]?.id ?? null)
  );

  const [showColumnMapper, setShowColumnMapper] = useState(false);
  const [intakeMode, setIntakeMode] = useState<'spreadsheet' | 'media'>(
    initialImportDraft?.extraction.sourceFormat === 'image' ||
      initialImportDraft?.extraction.sourceFormat === 'pdf'
      ? 'media'
      : 'spreadsheet'
  );
  const [showMediaUploaderWhileReviewing, setShowMediaUploaderWhileReviewing] = useState(false);
  const [ocrMeta, setOcrMeta] = useState<InvoiceOcrMeta | null>(null);
  const [itemFilter, setItemFilter] = useState<'all' | 'issues'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [warningsAcknowledged, setWarningsAcknowledged] = useState(false);
  const [isParsingFile, setIsParsingFile] = useState(false);
  const [isTransferring, setIsTransferring] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [infoBanner, setInfoBanner] = useState<string | null>(null);

  const catalogSnapshot: UserCatalogSnapshot = useMemo(
    () => ({
      userId,
      products,
      suppliers,
      categories,
    }),
    [userId, products, suppliers, categories]
  );

  const validation = useMemo(() => {
    if (!extraction) return null;
    return validateExtractedInvoice(extraction, { catalog: catalogSnapshot });
  }, [extraction, catalogSnapshot]);

  // Автоматическое сохранение черновика импорта в IndexedDB
  const latestDraftRef = useRef<InvoiceImportDraftRecord | null>(null);
  useEffect(() => {
    if (!extraction) {
      latestDraftRef.current = null;
      return;
    }
    const record: InvoiceImportDraftRecord = {
      userId,
      sessionId,
      extraction,
      selectedItemIds,
      selectedExpenseIds,
      applyCatalogCbmIfMissing,
      targetMode,
      targetShipmentId,
      savedAt: new Date().toISOString(),
    };
    latestDraftRef.current = record;

    const timer = window.setTimeout(() => {
      onDraftChanged(record);
      void saveInvoiceImportDraft(userId, record);
    }, 350);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    userId,
    sessionId,
    extraction,
    selectedItemIds,
    selectedExpenseIds,
    applyCatalogCbmIfMissing,
    targetMode,
    targetShipmentId,
    onDraftChanged,
  ]);

  useEffect(() => {
    const flush = () => {
      if (latestDraftRef.current) {
        void saveInvoiceImportDraft(userId, latestDraftRef.current);
      }
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'hidden') {
        flush();
      }
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', handleVisibility);
      flush();
    };
  }, [userId]);

  const applyParsedResult = useCallback(
    (result: LocalSpreadsheetParseResult) => {
      const nextSessionId = createClientEntityId();
      setSessionId(nextSessionId);
      setParsedSpreadsheet(result);
      setOcrMeta(null);
      setShowMediaUploaderWhileReviewing(false);
      setExtraction(result.extraction);
      setSelectedItemIds(result.extraction.items.map((i) => i.id));
      setSelectedExpenseIds(result.extraction.expenses.map((e) => e.id));
      setWarningsAcknowledged(false);
      setErrorBanner(null);

      if (result.extraction.documentType === 'cargo_invoice') {
        setTargetMode('apply_cargo_to_shipment');
      } else {
        setTargetMode('new_shipment');
      }

      const sheetLabel =
        result.sheets.length > 1
          ? ` · лист «${result.sheets[result.activeSheetIndex]?.sheetName}»`
          : '';
      setInfoBanner(
        `Файл «${result.fileName}»${sheetLabel} разобран локально: позиций ${result.extraction.items.length}, расходов ${result.extraction.expenses.length}.`
      );
    },
    []
  );

  const applyOcrExtraction = useCallback(
    (nextExtraction: RawInvoiceExtraction, meta: InvoiceOcrMeta) => {
      const nextSessionId = createClientEntityId();
      setSessionId(nextSessionId);
      setParsedSpreadsheet(null);
      setOcrMeta(meta);
      setShowMediaUploaderWhileReviewing(false);
      setExtraction(nextExtraction);
      setSelectedItemIds(nextExtraction.items.map((i) => i.id));
      setSelectedExpenseIds(nextExtraction.expenses.map((e) => e.id));
      setWarningsAcknowledged(false);
      setErrorBanner(null);

      if (nextExtraction.documentType === 'cargo_invoice') {
        setTargetMode('apply_cargo_to_shipment');
      } else {
        setTargetMode('new_shipment');
      }

      const sec = (meta.durationMs / 1000).toFixed(1);
      setInfoBanner(
        `Документ распознан (${meta.model}, стр.: ${meta.totalPages}, ${sec} сек): позиций ${nextExtraction.items.length}, расходов ${nextExtraction.expenses.length}. Исходные файлы удалены из памяти браузера.`
      );
    },
    []
  );

  async function handleFileSelected(file: File | null | undefined) {
    if (!file) return;
    setErrorBanner(null);
    setInfoBanner(null);
    setIsParsingFile(true);
    try {
      const parsed = await parseInvoiceFileLocally(file);
      applyParsedResult(parsed);
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Не удалось прочитать выбранный файл таблицы.'
      );
    } finally {
      setIsParsingFile(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  }

  function handleReextractSheet(
    nextSheetIndex: number,
    nextHeaderRowIndex?: number,
    nextMapping?: ColumnMapping
  ) {
    if (!parsedSpreadsheet) return;
    const sheet = parsedSpreadsheet.sheets[nextSheetIndex];
    if (!sheet) return;
    const resolvedHeaderRow = nextHeaderRowIndex ?? sheet.detectedHeaderRowIndex;
    const resolvedMapping = nextMapping ?? sheet.detectedMapping;

    const nextExtraction = extractInvoiceFromSheet({
      fileName: parsedSpreadsheet.fileName,
      format: parsedSpreadsheet.format,
      sheet,
      headerRowIndex: resolvedHeaderRow,
      columnMapping: resolvedMapping,
      sessionId,
    });

    setParsedSpreadsheet({
      ...parsedSpreadsheet,
      activeSheetIndex: nextSheetIndex,
      activeHeaderRowIndex: resolvedHeaderRow,
      activeMapping: resolvedMapping,
      extraction: nextExtraction,
    });
    setExtraction(nextExtraction);
    setSelectedItemIds(nextExtraction.items.map((i) => i.id));
    setSelectedExpenseIds(nextExtraction.expenses.map((e) => e.id));
    setWarningsAcknowledged(false);
    if (nextExtraction.documentType === 'cargo_invoice') {
      setTargetMode('apply_cargo_to_shipment');
    } else {
      setTargetMode('new_shipment');
    }
  }

  function updateExtraction(updater: (prev: RawInvoiceExtraction) => RawInvoiceExtraction) {
    setExtraction((prev) => (prev ? updater(prev) : prev));
    setWarningsAcknowledged(false);
  }

  function updateItem(
    itemId: string,
    updater: (item: RawExtractedInvoiceItem) => RawExtractedInvoiceItem
  ) {
    updateExtraction((prev) => ({
      ...prev,
      items: prev.items.map((item) => (item.id === itemId ? updater(item) : item)),
    }));
  }

  function handleAddManualItem() {
    if (!extraction) return;
    const newId = createClientEntityId();
    const newItem: RawExtractedInvoiceItem = {
      id: newId,
      sourcePage: 1,
      originalName: '',
      sku: null,
      boxesCount: 1,
      unitsPerBox: 1,
      totalQty: 1,
      unitPrice: '',
      currency: extraction.defaultCurrency ?? 'CNY',
      lineTotal: null,
      boxCbm: null,
      grossWeightKg: null,
      confidence: 1,
    };
    updateExtraction((prev) => ({ ...prev, items: [...prev.items, newItem] }));
    setSelectedItemIds((prev) => [...prev, newId]);
  }

  function handleDeleteItem(itemId: string) {
    updateExtraction((prev) => ({
      ...prev,
      items: prev.items.filter((i) => i.id !== itemId),
    }));
    setSelectedItemIds((prev) => prev.filter((id) => id !== itemId));
  }

  function handleFixPricePerBox(itemId: string, unitPriceRaw: string, unitsPerBox: number) {
    try {
      const converted = new CalcDecimal(unitPriceRaw)
        .div(unitsPerBox)
        .toDecimalPlaces(6, CalcDecimal.ROUND_HALF_UP)
        .toString();
      updateItem(itemId, (prev) => ({
        ...prev,
        unitPrice: converted,
      }));
    } catch {
      // Игнорируем некорректное число
    }
  }

  function updateExpense(
    expenseId: string,
    updater: (exp: RawExtractedInvoiceExpense) => RawExtractedInvoiceExpense
  ) {
    updateExtraction((prev) => ({
      ...prev,
      expenses: prev.expenses.map((e) => (e.id === expenseId ? updater(e) : e)),
    }));
  }

  function handleAddExpense() {
    if (!extraction) return;
    const newId = createClientEntityId();
    const newExp: RawExtractedInvoiceExpense = {
      id: newId,
      title: '',
      amount: '',
      currency: extraction.defaultCurrency ?? 'USD',
      sourcePage: 1,
      confidence: 1,
    };
    updateExtraction((prev) => ({ ...prev, expenses: [...prev.expenses, newExp] }));
    setSelectedExpenseIds((prev) => [...prev, newId]);
  }

  function handleDeleteExpense(expenseId: string) {
    updateExtraction((prev) => ({
      ...prev,
      expenses: prev.expenses.filter((e) => e.id !== expenseId),
    }));
    setSelectedExpenseIds((prev) => prev.filter((id) => id !== expenseId));
  }

  function updateCargo(updater: (cargo: RawExtractedCargoInfo) => RawExtractedCargoInfo) {
    updateExtraction((prev) => ({
      ...prev,
      cargo: updater(
        prev.cargo ?? {
          carrierName: null,
          trackingCode: null,
          totalBoxes: null,
          totalCbm: null,
          totalWeightKg: null,
          ratePerCbm: null,
          ratePerKg: null,
          rateCurrency: 'USD',
          declaredFreightTotal: null,
        }
      ),
    }));
  }

  async function handleDiscardImport() {
    latestDraftRef.current = null;
    await clearInvoiceImportDraft(userId);
    onDraftChanged(null);
    onCancel();
  }

  async function handleConfirmTransfer() {
    if (!validation || !extraction) return;
    setErrorBanner(null);
    setIsTransferring(true);
    try {
      const resolvedDocType =
        extraction.documentType !== 'unknown'
          ? extraction.documentType
          : validation.resolvedDocumentType;

      if (resolvedDocType === 'cargo_invoice' || targetMode === 'apply_cargo_to_shipment') {
        let baseDraft: ShipmentEditorDraftRecord | null = null;
        if (targetShipmentId === '__active_draft__' && activeEditorDraft) {
          baseDraft = activeEditorDraft;
        } else if (targetShipmentId && targetShipmentId !== '__active_draft__') {
          const details = await getShipmentDetails(userId, targetShipmentId);
          if (!details) {
            throw new Error('Выбранная поставка не найдена. Выберите другую поставку.');
          }
          baseDraft = buildEditorDraftFromShipment(
            userId,
            details.shipment,
            details.items,
            details.expenses
          );
        }

        if (!baseDraft) {
          throw new Error(
            'Для карго-инвойса выберите поставку или активный черновик, к которому нужно применить тариф доставки и сборы.'
          );
        }

        const transfer = applyCargoInvoiceToDraft(baseDraft, validation, {
          userId,
          userConfirmed: true,
          overwriteCargoRate: true,
          selectedExpenseIds,
        });

        latestDraftRef.current = null;
        await clearInvoiceImportDraft(userId);
        onDraftChanged(null);
        const warningNote =
          transfer.warnings.length > 0
            ? ` Обратите внимание: предупреждений ${transfer.warnings.length}.`
            : '';
        onConfirmToShipmentEditor(
          transfer.draft,
          `Данные карго-инвойса перенесены в редактор поставки (расходов: ${transfer.appliedExpensesCount}).${warningNote} Проверьте расчёт и сохраните поставку.`
        );
        return;
      }

      const transfer = buildShipmentDraftFromSupplierInvoice(validation, {
        userId,
        rates,
        userConfirmed: true,
        applyCatalogCbmIfMissing,
        includeSkuInProductName: false,
        appendLogisticsNotes: true,
        fallbackCurrency: extraction.defaultCurrency ?? 'CNY',
        selectedItemIds,
        selectedExpenseIds,
      });

      latestDraftRef.current = null;
      await clearInvoiceImportDraft(userId);
      onDraftChanged(null);
      onConfirmToShipmentEditor(
        transfer.draft,
        `Из инвойса перенесено позиций: ${transfer.appliedItemsCount}, расходов: ${transfer.appliedExpensesCount}. Поставка открыта в редакторе и ещё не сохранена.`
      );
    } catch (err) {
      setErrorBanner(
        err instanceof Error ? err.message : 'Не удалось перенести данные в редактор поставки.'
      );
    } finally {
      setIsTransferring(false);
    }
  }

  const selectedItemsSet = useMemo(() => new Set(selectedItemIds), [selectedItemIds]);
  const selectedExpensesSet = useMemo(() => new Set(selectedExpenseIds), [selectedExpenseIds]);

  const effectiveDocType: InvoiceDocumentType = useMemo(() => {
    if (!extraction) return 'supplier_invoice';
    if (extraction.documentType !== 'unknown') return extraction.documentType;
    return validation?.resolvedDocumentType ?? 'supplier_invoice';
  }, [extraction, validation]);

  const displayedItems = useMemo(() => {
    if (!validation) return [];
    const q = searchQuery.trim().toLowerCase();
    return validation.items.filter((item) => {
      if (itemFilter === 'issues') {
        const hasProblem = item.issues.some(
          (i) => i.severity === 'error' || i.severity === 'warning'
        );
        if (!hasProblem) return false;
      }
      if (!q) return true;
      const hay = [
        item.displayName,
        item.raw.originalName,
        item.sku ?? '',
        item.supplierName ?? '',
        item.catalogMatch?.productName ?? '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [validation, itemFilter, searchQuery]);

  // Считаем ошибки и предупреждения среди выбранных позиций/расходов/документа
  const activeIssuesCount = useMemo(() => {
    if (!validation) return { errors: 0, warnings: 0 };
    let errors = 0;
    let warnings = 0;

    const countList = (list: InvoiceValidationIssue[]) => {
      for (const issue of list) {
        if (issue.severity === 'error') errors += 1;
        else if (issue.severity === 'warning') warnings += 1;
      }
    };

    countList(validation.issues);
    if (effectiveDocType !== 'cargo_invoice') {
      for (const item of validation.items) {
        if (!selectedItemsSet.has(item.id)) continue;
        countList(item.issues);
      }
    }
    for (const exp of validation.expenses) {
      if (!selectedExpensesSet.has(exp.id)) continue;
      countList(exp.issues);
    }
    if (validation.cargo && (effectiveDocType === 'cargo_invoice' || effectiveDocType === 'mixed')) {
      countList(validation.cargo.issues);
    }

    return { errors, warnings };
  }, [validation, effectiveDocType, selectedItemsSet, selectedExpensesSet]);

  const requiresWarningAck = activeIssuesCount.errors > 0 || activeIssuesCount.warnings > 0;
  const canConfirm =
    Boolean(extraction && validation) &&
    !isTransferring &&
    (!requiresWarningAck || warningsAcknowledged) &&
    (effectiveDocType === 'cargo_invoice' || targetMode === 'apply_cargo_to_shipment'
      ? Boolean(targetShipmentId)
      : selectedItemIds.length > 0);

  const activeSheet = parsedSpreadsheet?.sheets[parsedSpreadsheet.activeSheetIndex] ?? null;

  return (
    <div className="space-y-5">
      {/* Верхняя панель навигации */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <button
            type="button"
            onClick={onCancel}
            className="cc-icon-btn"
            aria-label="Вернуться к списку поставок"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="space-y-0.5">
            <h2 className="text-xl sm:text-2xl font-semibold tracking-tight text-[#F2F0EB]">
              Импорт и проверка инвойса
            </h2>
            <p className="text-xs sm:text-sm text-[#929292]">
              Загрузите таблицу .xlsx/.csv локально или распознайте фото/PDF через Gemini API,
              проверьте позиции и подтвердите перенос в черновик поставки.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <input
            ref={fileInputRef}
            type="file"
            accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            className="hidden"
            onChange={(e) => void handleFileSelected(e.target.files?.[0])}
          />
          <button
            type="button"
            disabled={isParsingFile}
            onClick={() => fileInputRef.current?.click()}
            className="cc-btn-secondary px-3.5"
          >
            <Upload className="w-4 h-4 text-[#B89A62]" />
            <span>{extraction ? 'Другой .xlsx / .csv' : 'Выбрать .xlsx / .csv'}</span>
          </button>

          {extraction && (
            <button
              type="button"
              onClick={() => setShowMediaUploaderWhileReviewing((v) => !v)}
              className="cc-btn-secondary px-3.5"
            >
              <Camera className="w-4 h-4 text-[#B89A62]" />
              <span>{showMediaUploaderWhileReviewing ? 'Скрыть фото / PDF' : 'Фото / PDF'}</span>
            </button>
          )}

          {extraction && (
            <button
              type="button"
              onClick={() => void handleDiscardImport()}
              className="cc-btn-danger-outline px-3"
            >
              <Trash2 className="w-4 h-4" />
              <span>Очистить</span>
            </button>
          )}
        </div>
      </div>

      {/* Уведомления */}
      {errorBanner && (
        <div role="alert" className="cc-alert-error px-4 py-3 text-sm flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#E08A8A]" />
          <span>{errorBanner}</span>
        </div>
      )}

      {infoBanner && (
        <div role="status" className="cc-alert-info px-4 py-3 text-sm flex items-start gap-2.5">
          <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-[#B89A62]" />
          <span>{infoBanner}</span>
        </div>
      )}

      {/* Стартовый экран выбора источника, если инвойс ещё не загружен */}
      {!extraction ? (
        <div className="space-y-4">
          <div
            role="tablist"
            aria-label="Способ загрузки инвойса"
            className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 p-1.5 rounded-xl border border-[#27272B] bg-[#171719]"
          >
            <button
              type="button"
              role="tab"
              aria-selected={intakeMode === 'spreadsheet'}
              onClick={() => setIntakeMode('spreadsheet')}
              className={`min-h-[44px] flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors border ${
                intakeMode === 'spreadsheet'
                  ? 'bg-[#222225] text-[#F2F0EB] border-[#B89A62]/45'
                  : 'border-transparent text-[#929292] hover:bg-[#222225]/60 hover:text-[#F2F0EB]'
              }`}
            >
              <FileSpreadsheet className="w-4 h-4 text-[#6FA67E]" />
              <span>Таблица Excel / CSV (локально)</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={intakeMode === 'media'}
              onClick={() => setIntakeMode('media')}
              className={`min-h-[44px] flex items-center justify-center gap-2 px-4 py-2 rounded-lg text-sm font-medium transition-colors border ${
                intakeMode === 'media'
                  ? 'bg-[#222225] text-[#F2F0EB] border-[#B89A62]/45'
                  : 'border-transparent text-[#929292] hover:bg-[#222225]/60 hover:text-[#F2F0EB]'
              }`}
            >
              <Camera className="w-4 h-4 text-[#B89A62]" />
              <span>Фото и PDF (Gemini API)</span>
            </button>
          </div>

          {intakeMode === 'spreadsheet' ? (
            <section className="cc-card p-6 sm:p-10 text-center space-y-5">
              <div className="mx-auto w-12 h-12 rounded-xl bg-[#222225] border border-[#2E2E33] flex items-center justify-center text-[#6FA67E]">
                <FileSpreadsheet className="w-6 h-6" />
              </div>

              <div className="space-y-2 max-w-lg mx-auto">
                <h3 className="text-base sm:text-lg font-semibold text-[#F2F0EB]">
                  Загрузите инвойс в формате Excel (.xlsx) или CSV (.csv)
                </h3>
                <p className="text-sm text-[#929292] leading-relaxed">
                  Парсер автоматически распознаёт колонки на китайском (品名, 货号, 箱数, 装箱数,
                  单价, 外箱尺寸, 毛重), английском и русском языках. При необходимости колонки
                  можно переназначить вручную.
                </p>
              </div>

              <div className="flex flex-col sm:flex-row items-center justify-center gap-3">
                <button
                  type="button"
                  disabled={isParsingFile}
                  onClick={() => fileInputRef.current?.click()}
                  className="cc-btn-primary w-full sm:w-auto px-6"
                >
                  <Upload className="w-4 h-4" />
                  <span>{isParsingFile ? 'Чтение таблицы...' : 'Выбрать файл .xlsx или .csv'}</span>
                </button>
              </div>

              <div className="pt-4 border-t border-[#27272B] flex flex-wrap items-center justify-center gap-x-4 gap-y-1.5 text-xs text-[#929292]">
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-[#6FA67E]" />
                  100% локальная обработка на устройстве (без отправки в сеть)
                </span>
                <span className="text-[#36363C]">·</span>
                <span>Поставка создаётся только после ручного подтверждения</span>
              </div>
            </section>
          ) : (
            <InvoiceMediaIntakePanel onExtractionReady={applyOcrExtraction} />
          )}
        </div>
      ) : (
        <>
          {showMediaUploaderWhileReviewing && (
            <InvoiceMediaIntakePanel onExtractionReady={applyOcrExtraction} />
          )}

          {/* Панель метаданных распознавания фото / PDF */}
          {(extraction.sourceFormat === 'image' || extraction.sourceFormat === 'pdf') && (
            <section className="cc-card p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-[#B5B3AE]">
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                <Camera className="w-4 h-4 text-[#B89A62] shrink-0" />
                <span className="font-semibold text-[#F2F0EB]">
                  {extraction.sourceFormat === 'pdf' ? 'PDF-инвойс' : 'Фото-инвойс'}
                </span>
                <span className="text-[#36363C]">·</span>
                <span>
                  Файлов:{' '}
                  <span className="font-mono tabular-nums text-[#F2F0EB]">
                    {extraction.sourceFiles.length}
                  </span>{' '}
                  (
                  {extraction.sourceFiles
                    .slice(0, 3)
                    .map((f) => f.fileName)
                    .join(', ')}
                  {extraction.sourceFiles.length > 3 ? '…' : ''})
                </span>
                {ocrMeta && (
                  <>
                    <span className="text-[#36363C]">·</span>
                    <span className="font-mono text-[#D6D3CD]">{ocrMeta.model}</span>
                    <span className="text-[#36363C]">·</span>
                    <span
                      className={
                        ocrMeta.billingTier === 'paid' ? 'text-[#6FA67E]' : 'text-[#C99D55]'
                      }
                    >
                      {ocrMeta.billingTier === 'paid' ? 'Paid Tier' : 'Free Tier'}
                    </span>
                    <span className="text-[#36363C]">·</span>
                    <span className="font-mono text-[#929292]">store: false</span>
                  </>
                )}
              </div>
              <span className="text-[11px] text-[#737378]">
                В черновике сохранён только распознанный результат (без исходных фото/PDF)
              </span>
            </section>
          )}

          {/* Панель листов и ручного маппинга колонок (для загруженного .xlsx/.csv) */}
          {parsedSpreadsheet && activeSheet && (
            <section className="cc-card p-4 space-y-3">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 text-xs text-[#B5B3AE]">
                  <FileSpreadsheet className="w-4 h-4 text-[#6FA67E] shrink-0" />
                  <span className="font-semibold text-[#F2F0EB]">{parsedSpreadsheet.fileName}</span>
                  <span className="text-[#36363C]">·</span>
                  <span>
                    Строк в листе:{' '}
                    <span className="font-mono tabular-nums text-[#F2F0EB]">
                      {activeSheet.nonEmptyRowsCount}
                    </span>
                  </span>
                  <span className="text-[#36363C]">·</span>
                  <span>Локальный разбор</span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {parsedSpreadsheet.sheets.length > 1 && (
                    <select
                      aria-label="Выбрать лист Excel"
                      value={parsedSpreadsheet.activeSheetIndex}
                      onChange={(e) => handleReextractSheet(Number(e.target.value))}
                      className="cc-input-compact w-auto text-xs sm:text-sm"
                    >
                      {parsedSpreadsheet.sheets.map((s, idx) => (
                        <option key={`${s.sheetName}-${idx}`} value={idx}>
                          Лист: {s.sheetName} ({s.nonEmptyRowsCount} стр.)
                        </option>
                      ))}
                    </select>
                  )}

                  <button
                    type="button"
                    onClick={() => setShowColumnMapper((v) => !v)}
                    className="cc-btn-secondary min-h-[40px] px-3 py-1.5 text-xs"
                  >
                    <SlidersHorizontal className="w-3.5 h-3.5 text-[#B89A62]" />
                    <span>Настроить колонки</span>
                    {showColumnMapper ? (
                      <ChevronUp className="w-3.5 h-3.5" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5" />
                    )}
                  </button>
                </div>
              </div>

              {showColumnMapper && (
                <div className="pt-3 border-t border-[#27272B] space-y-3">
                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    <label
                      htmlFor="invoice-header-row-select"
                      className="font-medium text-[#B5B3AE]"
                    >
                      Строка заголовков таблицы:
                    </label>
                    <select
                      id="invoice-header-row-select"
                      value={parsedSpreadsheet.activeHeaderRowIndex}
                      onChange={(e) => {
                        const nextHeaderIdx = Number(e.target.value);
                        handleReextractSheet(parsedSpreadsheet.activeSheetIndex, nextHeaderIdx);
                      }}
                      className="cc-input-compact w-auto text-xs"
                    >
                      {activeSheet.rows.slice(0, 15).map((r, idx) => (
                        <option key={idx} value={idx}>
                          Строка {idx + 1}: {r.filter(Boolean).slice(0, 4).join(' | ').slice(0, 60)}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                    {(activeSheet.rows[parsedSpreadsheet.activeHeaderRowIndex] ?? []).map(
                      (headerText, colIdx) => (
                        <div
                          key={colIdx}
                          className="flex flex-col gap-1.5 p-2.5 rounded-lg border border-[#27272B] bg-[#121214]"
                        >
                          <div className="text-xs font-medium text-[#D6D3CD] truncate">
                            Кол. {colIdx + 1}: {headerText || '(без заголовка)'}
                          </div>
                          <select
                            aria-label={`Назначение колонки ${colIdx + 1}`}
                            value={parsedSpreadsheet.activeMapping[colIdx] ?? 'ignore'}
                            onChange={(e) => {
                              const nextMapping: ColumnMapping = {
                                ...parsedSpreadsheet.activeMapping,
                                [colIdx]: e.target.value as InvoiceColumnKey | 'ignore',
                              };
                              handleReextractSheet(
                                parsedSpreadsheet.activeSheetIndex,
                                parsedSpreadsheet.activeHeaderRowIndex,
                                nextMapping
                              );
                            }}
                            className="cc-input-compact text-xs"
                          >
                            {COLUMN_KEY_OPTIONS.map((keyOpt) => (
                              <option key={keyOpt} value={keyOpt}>
                                {INVOICE_COLUMN_LABELS_RU[keyOpt]}
                              </option>
                            ))}
                          </select>
                        </div>
                      )
                    )}
                  </div>
                </div>
              )}
            </section>
          )}

          {/* Параметры документа и тип инвойса */}
          <section className="cc-card p-4 sm:p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-[#27272B] pb-3">
              <div className="text-sm font-semibold text-[#F2F0EB]">Реквизиты и тип документа</div>

              <div
                role="radiogroup"
                aria-label="Тип документа"
                className="grid grid-cols-3 sm:inline-flex w-full sm:w-auto rounded-lg border border-[#27272B] bg-[#121214] p-1"
              >
                {(
                  [
                    { id: 'supplier_invoice', label: 'Поставщик' },
                    { id: 'cargo_invoice', label: 'Карго' },
                    { id: 'mixed', label: 'Смешанный' },
                  ] as const
                ).map((opt) => {
                  const active = effectiveDocType === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      onClick={() => {
                        updateExtraction((prev) => ({ ...prev, documentType: opt.id }));
                        if (opt.id === 'cargo_invoice') {
                          setTargetMode('apply_cargo_to_shipment');
                        } else {
                          setTargetMode('new_shipment');
                        }
                      }}
                      className={`min-h-[38px] px-2 sm:px-3 py-1.5 rounded-md text-[11px] sm:text-xs font-medium transition-colors border truncate ${
                        active
                          ? 'bg-[#222225] text-[#F2F0EB] border-[#B89A62]/45'
                          : 'border-transparent text-[#929292] hover:text-[#F2F0EB]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label
                  htmlFor="inv-doc-number"
                  className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                >
                  Номер инвойса
                </label>
                <input
                  id="inv-doc-number"
                  type="text"
                  value={extraction.documentNumber ?? ''}
                  onChange={(e) =>
                    updateExtraction((prev) => ({
                      ...prev,
                      documentNumber: e.target.value || null,
                    }))
                  }
                  placeholder="Например, CI-2026-01"
                  className="cc-input"
                />
              </div>

              <div>
                <label
                  htmlFor="inv-doc-date"
                  className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                >
                  Дата документа
                </label>
                <input
                  id="inv-doc-date"
                  type="date"
                  value={extraction.documentDate ?? ''}
                  onChange={(e) =>
                    updateExtraction((prev) => ({
                      ...prev,
                      documentDate: e.target.value || null,
                    }))
                  }
                  className="cc-input font-mono tabular-nums"
                />
              </div>

              <div>
                <label
                  htmlFor="inv-supplier-name"
                  className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                >
                  Поставщик / отправитель
                </label>
                <input
                  id="inv-supplier-name"
                  type="text"
                  value={extraction.supplierName ?? ''}
                  onChange={(e) =>
                    updateExtraction((prev) => ({
                      ...prev,
                      supplierName: e.target.value || null,
                    }))
                  }
                  placeholder="Название поставщика"
                  className="cc-input"
                />
                {validation?.documentSupplierMatch && (
                  <p className="mt-1 text-[11px] text-[#6FA67E] flex items-center gap-1">
                    <Check className="w-3 h-3 shrink-0" />
                    <span>Каталог: {validation.documentSupplierMatch.supplierName}</span>
                  </p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label
                    htmlFor="inv-default-currency"
                    className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                  >
                    Валюта
                  </label>
                  <select
                    id="inv-default-currency"
                    value={extraction.defaultCurrency ?? 'CNY'}
                    onChange={(e) =>
                      updateExtraction((prev) => ({
                        ...prev,
                        defaultCurrency: e.target.value as CurrencyCode,
                        rawDefaultCurrencyText: null,
                      }))
                    }
                    className="cc-input px-2.5 font-mono"
                  >
                    {CURRENCIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label
                    htmlFor="inv-declared-total"
                    className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                  >
                    Итого в док.
                  </label>
                  <input
                    id="inv-declared-total"
                    type="text"
                    inputMode="decimal"
                    value={extraction.declaredGrandTotal ?? ''}
                    onChange={(e) =>
                      updateExtraction((prev) => ({
                        ...prev,
                        declaredGrandTotal: e.target.value || null,
                      }))
                    }
                    placeholder="0.00"
                    className="cc-input px-2.5 font-mono tabular-nums"
                  />
                </div>
              </div>
            </div>

            {/* Общие логистические итоги документа (хранятся отдельно от позиций) */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-3 border-t border-[#27272B]">
              <div>
                <label
                  htmlFor="inv-declared-total-cbm"
                  className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                >
                  Общий объём по док. (CBM, м³)
                </label>
                <input
                  id="inv-declared-total-cbm"
                  type="text"
                  inputMode="decimal"
                  value={extraction.declaredTotalCbm ?? ''}
                  onChange={(e) =>
                    updateExtraction((prev) => ({
                      ...prev,
                      declaredTotalCbm: e.target.value || null,
                    }))
                  }
                  placeholder="—"
                  className="cc-input font-mono tabular-nums"
                />
              </div>

              <div>
                <label
                  htmlFor="inv-declared-total-weight"
                  className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                >
                  Общий вес по док. (кг)
                </label>
                <input
                  id="inv-declared-total-weight"
                  type="text"
                  inputMode="decimal"
                  value={extraction.declaredTotalWeightKg ?? ''}
                  onChange={(e) =>
                    updateExtraction((prev) => ({
                      ...prev,
                      declaredTotalWeightKg: e.target.value || null,
                    }))
                  }
                  placeholder="—"
                  className="cc-input font-mono tabular-nums"
                />
              </div>

              <div>
                <label
                  htmlFor="inv-declared-total-boxes"
                  className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                >
                  Всего коробок по док.
                </label>
                <input
                  id="inv-declared-total-boxes"
                  type="text"
                  inputMode="numeric"
                  value={extraction.declaredTotalBoxes ?? ''}
                  onChange={(e) =>
                    updateExtraction((prev) => ({
                      ...prev,
                      declaredTotalBoxes: parseOptionalIntInput(e.target.value),
                    }))
                  }
                  placeholder="—"
                  className="cc-input font-mono tabular-nums"
                />
              </div>
            </div>

            {validation && validation.issues.length > 0 && (
              <div className="pt-2 space-y-1.5">
                {validation.issues.map((issue, i) => (
                  <div
                    key={`${issue.code}-${i}`}
                    className={`rounded-lg px-3 py-2 text-xs flex items-start gap-2 ${
                      issue.severity === 'error'
                        ? 'cc-alert-error'
                        : issue.severity === 'warning'
                          ? 'cc-alert-warning'
                          : 'cc-alert-info'
                    }`}
                  >
                    {issueIcon(issue.severity)}
                    <span>{issue.message}</span>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Компактная сводка сверки (4 метрики) */}
          {validation && (
            <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="cc-card p-3.5 sm:p-4 space-y-1">
                <div className="text-xs text-[#929292]">Выбрано позиций</div>
                <div className="text-lg font-mono font-semibold tabular-nums text-[#F2F0EB]">
                  {selectedItemIds.length} / {validation.items.length}
                </div>
                <div className="text-[11px] font-mono tabular-nums text-[#737378]">
                  Расходов: {selectedExpenseIds.length} / {validation.expenses.length}
                </div>
              </div>

              <div className="cc-card p-3.5 sm:p-4 space-y-1">
                <div className="text-xs text-[#929292]">Проверка данных</div>
                <div
                  className={`text-lg font-mono font-semibold tabular-nums ${
                    activeIssuesCount.errors > 0
                      ? 'text-[#E08A8A]'
                      : activeIssuesCount.warnings > 0
                        ? 'text-[#C99D55]'
                        : 'text-[#6FA67E]'
                  }`}
                >
                  {activeIssuesCount.errors === 0 && activeIssuesCount.warnings === 0
                    ? 'Без ошибок'
                    : `${activeIssuesCount.errors} ош. · ${activeIssuesCount.warnings} пред.`}
                </div>
                <div className="text-[11px] text-[#737378]">
                  {activeIssuesCount.errors > 0
                    ? 'Исправьте ошибки перед переносом'
                    : activeIssuesCount.warnings > 0
                      ? 'Проверьте выделенные строки'
                      : 'Все строки согласованы'}
                </div>
              </div>

              <div className="cc-card p-3.5 sm:p-4 space-y-1">
                <div className="text-xs text-[#929292]">Объём и вес</div>
                <div className="text-lg font-mono font-semibold tabular-nums text-[#F2F0EB]">
                  {validation.summary.effectiveTotalCbm
                    ? `${validation.summary.effectiveTotalCbm} м³`
                    : 'Не указан'}
                </div>
                <div className="text-[11px] font-mono tabular-nums text-[#737378] space-y-0.5">
                  <div>
                    {validation.summary.itemsComputedTotalCbm
                      ? validation.summary.declaredTotalCbm
                        ? `По поз. · в док.: ${validation.summary.declaredTotalCbm} м³`
                        : 'По позициям'
                      : validation.summary.declaredTotalCbm
                        ? 'По документу (не распределён)'
                        : 'CBM позиций не задан'}
                  </div>
                  <div>
                    {validation.summary.itemsComputedTotalWeightKg
                      ? `Вес: ${validation.summary.itemsComputedTotalWeightKg} кг`
                      : validation.summary.declaredTotalWeightKg
                        ? `Вес по док.: ${validation.summary.declaredTotalWeightKg} кг`
                        : 'Вес: не указан'}
                  </div>
                </div>
              </div>

              <div className="cc-card border-[#B89A62]/35 p-3.5 sm:p-4 space-y-1">
                <div className="text-xs text-[#929292]">Сумма позиций</div>
                <div className="text-lg font-mono font-semibold tabular-nums text-[#B89A62]">
                  {validation.summary.computedItemsTotal
                    ? `${validation.summary.computedItemsTotal} ${validation.summary.itemsCurrency ?? ''}`
                    : '—'}
                </div>
                <div className="text-[11px] font-mono tabular-nums text-[#737378]">
                  В док.: {validation.summary.declaredGrandTotal ?? 'не указано'}
                </div>
              </div>
            </section>
          )}

          {/* Секция карго-инвойса (для cargo_invoice и mixed) */}
          {(effectiveDocType === 'cargo_invoice' || effectiveDocType === 'mixed') && (
            <section className="cc-card p-4 sm:p-5 space-y-4">
              <div className="flex items-center gap-2 border-b border-[#27272B] pb-3">
                <Truck className="w-4 h-4 text-[#B89A62]" />
                <h3 className="text-sm font-semibold text-[#F2F0EB]">
                  Параметры доставки (инвойс карго-компании)
                </h3>
              </div>

              {effectiveDocType === 'cargo_invoice' && (
                <div className="space-y-1.5">
                  <label
                    htmlFor="cargo-target-shipment"
                    className="block text-xs font-medium text-[#B5B3AE]"
                  >
                    К какой поставке применить тариф карго и сборы *
                  </label>
                  <select
                    id="cargo-target-shipment"
                    value={targetShipmentId ?? ''}
                    onChange={(e) => setTargetShipmentId(e.target.value || null)}
                    className="cc-input"
                  >
                    <option value="">— Выберите поставку или черновик —</option>
                    {activeEditorDraft && (
                      <option value="__active_draft__">
                        Активный черновик: «{activeEditorDraft.title || 'Без названия'}» (
                        {activeEditorDraft.items.length} поз.)
                      </option>
                    )}
                    {existingShipments.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title || 'Черновик без названия'} ({s.shipment_date || 'без даты'} ·{' '}
                        {s.status === 'saved' ? 'Сохранена' : 'Черновик'})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label
                    htmlFor="cargo-carrier"
                    className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                  >
                    Перевозчик (карго)
                  </label>
                  <input
                    id="cargo-carrier"
                    type="text"
                    value={extraction.cargo?.carrierName ?? ''}
                    onChange={(e) =>
                      updateCargo((c) => ({ ...c, carrierName: e.target.value || null }))
                    }
                    className="cc-input"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cargo-tracking"
                    className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                  >
                    Трек / № накладной
                  </label>
                  <input
                    id="cargo-tracking"
                    type="text"
                    value={extraction.cargo?.trackingCode ?? ''}
                    onChange={(e) =>
                      updateCargo((c) => ({ ...c, trackingCode: e.target.value || null }))
                    }
                    className="cc-input font-mono"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cargo-cbm"
                    className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                  >
                    Общий объём (CBM)
                  </label>
                  <input
                    id="cargo-cbm"
                    type="text"
                    inputMode="decimal"
                    value={extraction.cargo?.totalCbm ?? ''}
                    onChange={(e) =>
                      updateCargo((c) => ({ ...c, totalCbm: e.target.value || null }))
                    }
                    className="cc-input font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cargo-weight"
                    className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                  >
                    Общий вес (кг)
                  </label>
                  <input
                    id="cargo-weight"
                    type="text"
                    inputMode="decimal"
                    value={extraction.cargo?.totalWeightKg ?? ''}
                    onChange={(e) =>
                      updateCargo((c) => ({ ...c, totalWeightKg: e.target.value || null }))
                    }
                    className="cc-input font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cargo-rate-cbm"
                    className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                  >
                    Тариф за 1 CBM
                  </label>
                  <input
                    id="cargo-rate-cbm"
                    type="text"
                    inputMode="decimal"
                    value={extraction.cargo?.ratePerCbm ?? ''}
                    onChange={(e) =>
                      updateCargo((c) => ({ ...c, ratePerCbm: e.target.value || null }))
                    }
                    className="cc-input font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cargo-rate-kg"
                    className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                  >
                    Тариф за 1 кг (если по весу)
                  </label>
                  <input
                    id="cargo-rate-kg"
                    type="text"
                    inputMode="decimal"
                    value={extraction.cargo?.ratePerKg ?? ''}
                    onChange={(e) =>
                      updateCargo((c) => ({ ...c, ratePerKg: e.target.value || null }))
                    }
                    className="cc-input font-mono tabular-nums"
                  />
                </div>
                <div>
                  <label
                    htmlFor="cargo-currency"
                    className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                  >
                    Валюта тарифа
                  </label>
                  <select
                    id="cargo-currency"
                    value={extraction.cargo?.rateCurrency ?? 'USD'}
                    onChange={(e) =>
                      updateCargo((c) => ({
                        ...c,
                        rateCurrency: e.target.value as CurrencyCode,
                        rawRateCurrencyText: null,
                      }))
                    }
                    className="cc-input font-mono"
                  >
                    {CURRENCIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="cargo-freight-total"
                    className="block text-xs font-medium text-[#B5B3AE] mb-1.5"
                  >
                    Итого фрахт
                  </label>
                  <input
                    id="cargo-freight-total"
                    type="text"
                    inputMode="decimal"
                    value={extraction.cargo?.declaredFreightTotal ?? ''}
                    onChange={(e) =>
                      updateCargo((c) => ({
                        ...c,
                        declaredFreightTotal: e.target.value || null,
                      }))
                    }
                    className="cc-input font-mono tabular-nums"
                  />
                </div>
              </div>

              {validation?.cargo && validation.cargo.issues.length > 0 && (
                <div className="space-y-1.5">
                  {validation.cargo.issues.map((issue, idx) => (
                    <div
                      key={`${issue.code}-${idx}`}
                      className={`rounded-lg px-3 py-2 text-xs flex items-start gap-2 ${
                        issue.severity === 'error'
                          ? 'cc-alert-error'
                          : issue.severity === 'warning'
                            ? 'cc-alert-warning'
                            : 'cc-alert-info'
                      }`}
                    >
                      {issueIcon(issue.severity)}
                      <span>{issue.message}</span>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* Товарные позиции (для supplier_invoice и mixed) */}
          {effectiveDocType !== 'cargo_invoice' && validation && (
            <section className="cc-card overflow-hidden">
              <div className="p-4 border-b border-[#27272B] space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-[#F2F0EB]">
                      Товарные позиции (
                      <span className="font-mono tabular-nums">{validation.items.length}</span>)
                    </h3>
                    <p className="text-xs text-[#929292]">
                      Отредактируйте любые поля, SKU или вес до переноса в редактор поставки.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedItemIds(
                          selectedItemIds.length === validation.items.length
                            ? []
                            : validation.items.map((i) => i.id)
                        )
                      }
                      className="cc-btn-secondary min-h-[40px] px-3 py-1.5 text-xs"
                    >
                      {selectedItemIds.length === validation.items.length
                        ? 'Снять все'
                        : 'Выбрать все'}
                    </button>
                    <button
                      type="button"
                      onClick={handleAddManualItem}
                      className="cc-btn-secondary min-h-[40px] px-3 py-1.5 text-xs"
                    >
                      <Plus className="w-3.5 h-3.5 text-[#B89A62]" />
                      <span>Добавить позицию</span>
                    </button>
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3">
                  <div className="flex flex-col sm:flex-row sm:items-center gap-2 w-full sm:flex-1 min-w-0">
                    <div className="relative w-full sm:flex-1 min-w-0">
                      <Search className="w-4 h-4 text-[#737378] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="search"
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder="Поиск по названию, SKU..."
                        aria-label="Поиск по позициям инвойса"
                        className="cc-input-compact pl-9 text-xs sm:text-sm"
                      />
                    </div>

                    <div className="grid grid-cols-2 sm:inline-flex w-full sm:w-auto rounded-lg border border-[#27272B] bg-[#121214] p-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => setItemFilter('all')}
                        className={`min-h-[36px] px-2.5 sm:px-3 rounded-md text-xs font-medium border transition-colors whitespace-nowrap truncate ${
                          itemFilter === 'all'
                            ? 'bg-[#222225] text-[#F2F0EB] border-[#B89A62]/45'
                            : 'border-transparent text-[#929292] hover:text-[#F2F0EB]'
                        }`}
                      >
                        Все ({validation.items.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setItemFilter('issues')}
                        className={`min-h-[36px] px-2.5 sm:px-3 rounded-md text-xs font-medium border transition-colors whitespace-nowrap truncate ${
                          itemFilter === 'issues'
                            ? 'bg-[#222225] text-[#EAD1A3] border-[#C99D55]/45'
                            : 'border-transparent text-[#929292] hover:text-[#F2F0EB]'
                        }`}
                      >
                        С вопросами (
                        {
                          validation.items.filter((it) =>
                            it.issues.some((x) => x.severity === 'error' || x.severity === 'warning')
                          ).length
                        }
                        )
                      </button>
                    </div>
                  </div>

                  <label className="inline-flex items-center gap-2 text-xs text-[#D6D3CD] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={applyCatalogCbmIfMissing}
                      onChange={(e) => setApplyCatalogCbmIfMissing(e.target.checked)}
                      className="w-4 h-4 rounded border-[#36363C] bg-[#222225]"
                    />
                    <span>Подставлять CBM и габариты из каталога</span>
                  </label>
                </div>
              </div>

              {displayedItems.length === 0 ? (
                <div className="p-8 text-center text-sm text-[#929292]">
                  Позиций не найдено. Измените фильтр или добавьте позицию вручную.
                </div>
              ) : (
                <div className="divide-y divide-[#27272B]">
                  {displayedItems.map((vItem, idx) => {
                    const raw = vItem.raw;
                    const isChecked = selectedItemsSet.has(vItem.id);
                    const hasPricePerBoxIssue = vItem.issues.some(
                      (iss) => iss.code === 'PRICE_LIKELY_PER_BOX'
                    );

                    return (
                      <div
                        key={vItem.id}
                        className={`p-4 space-y-3 transition-colors ${
                          isChecked ? 'bg-transparent' : 'bg-[#121214]/80 opacity-60'
                        }`}
                      >
                        {/* Заголовок строки: чекбокс, номер, совпадение каталога, удаление */}
                        <div className="flex items-center justify-between gap-2">
                          <label className="inline-flex items-center gap-2.5 min-w-0 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={(e) => {
                                const checked = e.target.checked;
                                setSelectedItemIds((prev) =>
                                  checked
                                    ? Array.from(new Set([...prev, vItem.id]))
                                    : prev.filter((id) => id !== vItem.id)
                                );
                              }}
                              className="w-5 h-5 rounded border-[#36363C] bg-[#222225] shrink-0"
                            />
                            <span className="text-xs font-mono tabular-nums font-semibold text-[#B89A62]">
                              #{idx + 1}
                            </span>
                            {vItem.catalogMatch && (
                              <span className="text-xs text-[#6FA67E] truncate">
                                Каталог: {vItem.catalogMatch.productName}
                              </span>
                            )}
                          </label>

                          <button
                            type="button"
                            onClick={() => handleDeleteItem(vItem.id)}
                            aria-label={`Удалить позицию ${vItem.displayName || idx + 1}`}
                            className="cc-icon-btn-danger min-h-[40px] min-w-[40px]"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>

                        {/* Поля редактирования позиции */}
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5">
                          <div className="sm:col-span-2 lg:col-span-4">
                            <label className="block text-[11px] font-medium text-[#929292] mb-1">
                              Название товара
                            </label>
                            <input
                              type="text"
                              value={raw.translatedName ?? raw.originalName}
                              onChange={(e) =>
                                updateItem(vItem.id, (prev) => ({
                                  ...prev,
                                  originalName: e.target.value,
                                  translatedName: null,
                                }))
                              }
                              className="cc-input"
                            />
                            {raw.translatedName &&
                              raw.originalName &&
                              raw.translatedName !== raw.originalName && (
                                <div className="mt-1 text-[11px] text-[#737378] truncate">
                                  Оригинал: {raw.originalName}
                                </div>
                              )}
                          </div>

                          <div className="lg:col-span-2">
                            <label className="block text-[11px] font-medium text-[#929292] mb-1">
                              Артикул (SKU)
                            </label>
                            <input
                              type="text"
                              value={raw.sku ?? ''}
                              onChange={(e) =>
                                updateItem(vItem.id, (prev) => ({
                                  ...prev,
                                  sku: e.target.value || null,
                                }))
                              }
                              placeholder="SKU"
                              className="cc-input px-2.5 font-mono"
                            />
                          </div>

                          <div className="grid grid-cols-3 gap-2 sm:col-span-2 lg:col-span-3">
                            <div>
                              <label className="block text-[11px] font-medium text-[#929292] mb-1">
                                Коробок
                              </label>
                              <input
                                type="text"
                                inputMode="numeric"
                                value={raw.boxesCount ?? ''}
                                onChange={(e) =>
                                  updateItem(vItem.id, (prev) => ({
                                    ...prev,
                                    boxesCount: parseOptionalIntInput(e.target.value),
                                  }))
                                }
                                placeholder="—"
                                className="cc-input px-2.5 font-mono tabular-nums"
                              />
                            </div>

                            <div>
                              <label className="block text-[11px] font-medium text-[#929292] mb-1">
                                Шт/кор
                              </label>
                              <input
                                type="text"
                                inputMode="numeric"
                                value={raw.unitsPerBox ?? ''}
                                onChange={(e) =>
                                  updateItem(vItem.id, (prev) => ({
                                    ...prev,
                                    unitsPerBox: parseOptionalIntInput(e.target.value),
                                  }))
                                }
                                placeholder="—"
                                className="cc-input px-2.5 font-mono tabular-nums"
                              />
                              {vItem.recognizedUnitsPerBox === null &&
                                vItem.computedUnitsPerBox !== null && (
                                  <div className="mt-0.5 text-[10px] font-mono tabular-nums text-[#C99D55]">
                                    Расч.: ~{vItem.computedUnitsPerBox} (не подтв.)
                                  </div>
                                )}
                            </div>

                            <div>
                              <label className="block text-[11px] font-medium text-[#929292] mb-1">
                                Всего шт
                              </label>
                              <input
                                type="text"
                                inputMode="numeric"
                                value={raw.totalQty ?? ''}
                                onChange={(e) =>
                                  updateItem(vItem.id, (prev) => ({
                                    ...prev,
                                    totalQty: parseOptionalIntInput(e.target.value),
                                  }))
                                }
                                placeholder={String(vItem.resolvedTotalUnits ?? '')}
                                className="cc-input px-2.5 font-mono tabular-nums"
                              />
                            </div>
                          </div>

                          <div className="grid grid-cols-5 gap-2 sm:col-span-2 lg:col-span-3">
                            <div className="col-span-3">
                              <label className="block text-[11px] font-medium text-[#929292] mb-1">
                                Цена за ед.
                              </label>
                              <input
                                type="text"
                                inputMode="decimal"
                                value={raw.unitPrice ?? ''}
                                onChange={(e) =>
                                  updateItem(vItem.id, (prev) => ({
                                    ...prev,
                                    unitPrice: e.target.value || null,
                                  }))
                                }
                                placeholder="0.00"
                                className="cc-input px-2.5 font-mono tabular-nums"
                              />
                            </div>

                            <div className="col-span-2">
                              <label className="block text-[11px] font-medium text-[#929292] mb-1">
                                Валюта
                              </label>
                              <select
                                value={
                                  raw.currency ?? extraction.defaultCurrency ?? 'CNY'
                                }
                                onChange={(e) =>
                                  updateItem(vItem.id, (prev) => ({
                                    ...prev,
                                    currency: e.target.value as CurrencyCode,
                                    rawCurrencyText: null,
                                  }))
                                }
                                className="cc-input px-2 text-xs font-mono"
                              >
                                {CURRENCIES.map((c) => (
                                  <option key={c} value={c}>
                                    {c}
                                  </option>
                                ))}
                              </select>
                            </div>
                          </div>
                        </div>

                        {/* Вторая строка: CBM, габариты, вес, сумма, поставщик */}
                        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-12 gap-2.5">
                          <div className="lg:col-span-2">
                            <label className="block text-[11px] font-medium text-[#929292] mb-1">
                              CBM 1 коробки
                            </label>
                            <input
                              type="text"
                              inputMode="decimal"
                              value={raw.boxCbm ?? ''}
                              onChange={(e) =>
                                updateItem(vItem.id, (prev) => ({
                                  ...prev,
                                  boxCbm: e.target.value || null,
                                }))
                              }
                              placeholder={
                                vItem.resolvedBoxCbm ??
                                vItem.catalogMatch?.catalogBoxCbm ??
                                '0.000'
                              }
                              className="cc-input px-2.5 font-mono tabular-nums"
                            />
                          </div>

                          <div className="lg:col-span-2">
                            <label className="block text-[11px] font-medium text-[#929292] mb-1">
                              Вес (кг)
                            </label>
                            <input
                              type="text"
                              inputMode="decimal"
                              value={raw.grossWeightKg ?? ''}
                              onChange={(e) =>
                                updateItem(vItem.id, (prev) => ({
                                  ...prev,
                                  grossWeightKg: e.target.value || null,
                                }))
                              }
                              placeholder="0.0"
                              className="cc-input px-2.5 font-mono tabular-nums"
                            />
                          </div>

                          <div className="col-span-2 lg:col-span-3">
                            <label className="block text-[11px] font-medium text-[#929292] mb-1">
                              Габариты Д × Ш × В (см)
                            </label>
                            <div className="grid grid-cols-3 gap-1.5">
                              <input
                                type="text"
                                inputMode="decimal"
                                aria-label="Длина коробки см"
                                value={raw.boxLengthCm ?? ''}
                                onChange={(e) =>
                                  updateItem(vItem.id, (prev) => ({
                                    ...prev,
                                    boxLengthCm: parseOptionalPositiveNum(e.target.value),
                                  }))
                                }
                                placeholder="Д"
                                className="cc-input px-2 text-xs font-mono tabular-nums"
                              />
                              <input
                                type="text"
                                inputMode="decimal"
                                aria-label="Ширина коробки см"
                                value={raw.boxWidthCm ?? ''}
                                onChange={(e) =>
                                  updateItem(vItem.id, (prev) => ({
                                    ...prev,
                                    boxWidthCm: parseOptionalPositiveNum(e.target.value),
                                  }))
                                }
                                placeholder="Ш"
                                className="cc-input px-2 text-xs font-mono tabular-nums"
                              />
                              <input
                                type="text"
                                inputMode="decimal"
                                aria-label="Высота коробки см"
                                value={raw.boxHeightCm ?? ''}
                                onChange={(e) =>
                                  updateItem(vItem.id, (prev) => ({
                                    ...prev,
                                    boxHeightCm: parseOptionalPositiveNum(e.target.value),
                                  }))
                                }
                                placeholder="В"
                                className="cc-input px-2 text-xs font-mono tabular-nums"
                              />
                            </div>
                          </div>

                          <div className="lg:col-span-2">
                            <label className="block text-[11px] font-medium text-[#929292] mb-1">
                              Сумма строки
                            </label>
                            <input
                              type="text"
                              inputMode="decimal"
                              value={raw.lineTotal ?? ''}
                              onChange={(e) =>
                                updateItem(vItem.id, (prev) => ({
                                  ...prev,
                                  lineTotal: e.target.value || null,
                                }))
                              }
                              placeholder={vItem.expectedLineTotal ?? '—'}
                              className="cc-input px-2.5 font-mono tabular-nums"
                            />
                          </div>

                          <div className="lg:col-span-3">
                            <label className="block text-[11px] font-medium text-[#929292] mb-1">
                              Поставщик позиции
                            </label>
                            <select
                              value={raw.supplierName ?? ''}
                              onChange={(e) =>
                                updateItem(vItem.id, (prev) => ({
                                  ...prev,
                                  supplierName: e.target.value || null,
                                }))
                              }
                              className="cc-input px-2.5 text-xs sm:text-sm"
                            >
                              <option value="">
                                {extraction.supplierName
                                  ? `Из шапки (${extraction.supplierName})`
                                  : 'Не указан'}
                              </option>
                              {raw.supplierName &&
                                !suppliers.some((s) => s.name === raw.supplierName) && (
                                  <option value={raw.supplierName}>{raw.supplierName}</option>
                                )}
                              {suppliers.map((sup) => (
                                <option key={sup.id} value={sup.name}>
                                  {sup.name}
                                </option>
                              ))}
                            </select>
                          </div>
                        </div>

                        {/* Предупреждения, ошибки и быстрая починка цены за коробку */}
                        {vItem.issues.length > 0 && (
                          <div className="space-y-1.5">
                            {vItem.issues.map((issue, issueIdx) => (
                              <div
                                key={`${issue.code}-${issueIdx}`}
                                className={`rounded-lg px-3 py-2 text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
                                  issue.severity === 'error'
                                    ? 'cc-alert-error'
                                    : issue.severity === 'warning'
                                      ? 'cc-alert-warning'
                                      : 'border border-[#27272B] bg-[#121214] text-[#B5B3AE]'
                                }`}
                              >
                                <div className="flex items-start gap-2">
                                  {issueIcon(issue.severity)}
                                  <span>{issue.message}</span>
                                </div>

                                {hasPricePerBoxIssue &&
                                  issue.code === 'PRICE_LIKELY_PER_BOX' &&
                                  vItem.resolvedUnitPrice &&
                                  vItem.resolvedUnitsPerBox &&
                                  vItem.resolvedUnitsPerBox > 1 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleFixPricePerBox(
                                          vItem.id,
                                          vItem.resolvedUnitPrice!,
                                          vItem.resolvedUnitsPerBox!
                                        )
                                      }
                                      className="max-w-full min-h-[38px] inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#C99D55] text-[#0B0B0C] text-xs font-semibold hover:bg-[#D6AE69] transition-colors shrink-0 self-start sm:self-auto whitespace-normal text-left"
                                    >
                                      <Wrench className="w-3.5 h-3.5 shrink-0" />
                                      <span>Пересчитать в цену за 1 шт (÷ {vItem.resolvedUnitsPerBox})</span>
                                    </button>
                                  )}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* Дополнительные расходы из инвойса */}
          {validation && (
            <section className="cc-card overflow-hidden">
              <div className="p-4 border-b border-[#27272B] flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-[#F2F0EB]">
                    Дополнительные расходы из документа (
                    <span className="font-mono tabular-nums">{validation.expenses.length}</span>)
                  </h3>
                  <p className="text-xs text-[#929292]">
                    Обрешётка, упаковка, доставка до склада, страховка и сборы.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleAddExpense}
                  className="cc-btn-secondary min-h-[40px] px-3 py-1.5 text-xs"
                >
                  <Plus className="w-3.5 h-3.5 text-[#B89A62]" />
                  <span>Добавить расход</span>
                </button>
              </div>

              {validation.expenses.length === 0 ? (
                <div className="p-5 text-xs text-[#737378]">
                  Дополнительные расходы в таблице не обнаружены.
                </div>
              ) : (
                <div className="divide-y divide-[#27272B]">
                  {validation.expenses.map((vExp) => {
                    const checked = selectedExpensesSet.has(vExp.id);
                    return (
                      <div key={vExp.id} className="p-4 space-y-2">
                        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center">
                          <div className="sm:col-span-6 flex items-center gap-2.5">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                const next = e.target.checked;
                                setSelectedExpenseIds((prev) =>
                                  next
                                    ? Array.from(new Set([...prev, vExp.id]))
                                    : prev.filter((id) => id !== vExp.id)
                                );
                              }}
                              className="w-5 h-5 rounded border-[#36363C] bg-[#222225] shrink-0"
                            />
                            <input
                              type="text"
                              value={vExp.raw.title}
                              onChange={(e) =>
                                updateExpense(vExp.id, (prev) => ({
                                  ...prev,
                                  title: e.target.value,
                                }))
                              }
                              placeholder="Название расхода"
                              className="cc-input"
                            />
                          </div>

                          <div className="sm:col-span-3">
                            <input
                              type="text"
                              inputMode="decimal"
                              value={vExp.raw.amount ?? ''}
                              onChange={(e) =>
                                updateExpense(vExp.id, (prev) => ({
                                  ...prev,
                                  amount: e.target.value || null,
                                }))
                              }
                              placeholder="Сумма"
                              className="cc-input font-mono tabular-nums"
                            />
                          </div>

                          <div className="sm:col-span-2">
                            <select
                              value={
                                vExp.raw.currency ?? extraction.defaultCurrency ?? 'USD'
                              }
                              onChange={(e) =>
                                updateExpense(vExp.id, (prev) => ({
                                  ...prev,
                                  currency: e.target.value as CurrencyCode,
                                  rawCurrencyText: null,
                                }))
                              }
                              className="cc-input px-2.5 font-mono"
                            >
                              {CURRENCIES.map((c) => (
                                <option key={c} value={c}>
                                  {c}
                                </option>
                              ))}
                            </select>
                          </div>

                          <div className="sm:col-span-1 flex justify-end">
                            <button
                              type="button"
                              onClick={() => handleDeleteExpense(vExp.id)}
                              aria-label="Удалить расход"
                              className="cc-icon-btn-danger min-h-[40px] min-w-[40px]"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>

                        {vExp.issues.length > 0 && (
                          <div className="space-y-1">
                            {vExp.issues.map((issue, idx) => (
                              <div
                                key={`${issue.code}-${idx}`}
                                className="text-xs text-[#EAD1A3] flex items-start gap-1.5"
                              >
                                {issueIcon(issue.severity)}
                                <span>{issue.message}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          )}

          {/* Нижняя панель явного подтверждения переноса в черновик */}
          <section className="cc-card border-[#B89A62]/30 p-4 sm:p-5 space-y-4">
            <div className="space-y-2">
              <div className="text-sm font-semibold text-[#F2F0EB]">
                Подтверждение переноса в редактор поставки
              </div>
              <p className="text-xs text-[#929292] leading-relaxed">
                Импорт не создаёт поставку автоматически. После нажатия кнопки данные будут
                перенесены в стандартный редактор поставки, где вы сможете проверить расчёт
                себестоимости и вручную сохранить партию.
              </p>

              {requiresWarningAck && (
                <label className="mt-2 cc-alert-warning flex items-start gap-2.5 p-3 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={warningsAcknowledged}
                    onChange={(e) => setWarningsAcknowledged(e.target.checked)}
                    className="w-5 h-5 rounded border-[#C99D55]/50 bg-[#222225] shrink-0 mt-0.5"
                  />
                  <span>
                    Я проверил(а) все предупреждения и возможные расхождения (ошибок:{' '}
                    <span className="font-mono tabular-nums">{activeIssuesCount.errors}</span>,
                    предупреждений:{' '}
                    <span className="font-mono tabular-nums">{activeIssuesCount.warnings}</span>) и
                    подтверждаю перенос данных в черновик поставки.
                  </span>
                </label>
              )}
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={onCancel}
                className="cc-btn-secondary w-full sm:w-auto whitespace-normal text-center sm:whitespace-nowrap"
              >
                Отложить (черновик сохранён)
              </button>
              <button
                type="button"
                disabled={!canConfirm}
                onClick={() => void handleConfirmTransfer()}
                className="cc-btn-primary w-full sm:w-auto whitespace-normal text-center sm:whitespace-nowrap"
              >
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>
                  {isTransferring
                    ? 'Перенос...'
                    : effectiveDocType === 'cargo_invoice'
                      ? 'Применить к поставке и открыть редактор'
                      : 'Подтвердить и открыть в редакторе поставки'}
                </span>
              </button>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
