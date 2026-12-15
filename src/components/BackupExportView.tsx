import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileUp,
  RotateCcw,
  ShieldCheck,
  X,
} from 'lucide-react';
import { cargoDb } from '../db/cargoDb';
import { listCategories, listProducts, listSuppliers } from '../db/catalogRepo';
import { getShipmentDetails, listShipments } from '../db/shipmentsRepo';
import {
  downloadUserBackupJson,
  parseAndValidateBackupJson,
  restoreUserBackupFromPayload,
  type ValidatedBackupPreview,
} from '../services/backupService';
import { downloadShipmentDetailsXlsx, downloadShipmentsListXlsx } from '../services/excelExport';
import { formatDateTimeRu } from '../utils/format';

interface BackupExportViewProps {
  userId: string;
  onDataRestored: () => Promise<void>;
}

export function BackupExportView({ userId, onDataRestored }: BackupExportViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [selectedShipmentId, setSelectedShipmentId] = useState<string>('');
  const [isExportingList, setIsExportingList] = useState(false);
  const [isExportingSingle, setIsExportingSingle] = useState(false);
  const [isExportingBackup, setIsExportingBackup] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);

  const [preview, setPreview] = useState<ValidatedBackupPreview | null>(null);
  const [selectedFileName, setSelectedFileName] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(
    null
  );

  const shipments = useLiveQuery(() => listShipments(userId), [userId]);
  const categories = useLiveQuery(() => listCategories(userId), [userId]);
  const suppliers = useLiveQuery(() => listSuppliers(userId), [userId]);
  const products = useLiveQuery(() => listProducts(userId), [userId]);
  const revisionsCount = useLiveQuery(
    () => cargoDb.shipment_revisions.filter((row) => row.user_id === userId).count(),
    [userId]
  );
  const cbmDraftCount = useLiveQuery(
    () => cargoDb.cbm_draft_items.where('user_id').equals(userId).count(),
    [userId]
  );

  useEffect(() => {
    if (!shipments || shipments.length === 0) {
      setSelectedShipmentId('');
      return;
    }
    const stillExists = shipments.some((s) => s.id === selectedShipmentId);
    if (!stillExists) {
      setSelectedShipmentId(shipments[0].id);
    }
  }, [shipments, selectedShipmentId]);

  async function handleExportListXlsx() {
    setFeedback(null);
    setIsExportingList(true);
    try {
      const { fileName, count } = await downloadShipmentsListXlsx(userId);
      setFeedback({
        type: 'success',
        text: `Файл Excel со списком поставок (${count} шт.) скачан: ${fileName}`,
      });
    } catch (error) {
      setFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : 'Не удалось выгрузить список поставок.',
      });
    } finally {
      setIsExportingList(false);
    }
  }

  async function handleExportSingleXlsx() {
    if (!selectedShipmentId) {
      setFeedback({ type: 'error', text: 'Выберите поставку для экспорта в Excel.' });
      return;
    }
    setFeedback(null);
    setIsExportingSingle(true);
    try {
      const details = await getShipmentDetails(userId, selectedShipmentId);
      if (!details) {
        setFeedback({ type: 'error', text: 'Выбранная поставка не найдена.' });
        return;
      }
      const fileName = await downloadShipmentDetailsXlsx(details);
      setFeedback({
        type: 'success',
        text: `Подробный отчёт поставки скачан в Excel: ${fileName}`,
      });
    } catch (error) {
      setFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : 'Не удалось сформировать файл Excel.',
      });
    } finally {
      setIsExportingSingle(false);
    }
  }

  async function handleDownloadJsonBackup() {
    setFeedback(null);
    setIsExportingBackup(true);
    try {
      const { fileName, summary } = await downloadUserBackupJson(userId);
      setFeedback({
        type: 'success',
        text: `Резервная копия JSON скачана: ${fileName} (поставок: ${summary.shipmentsCount}, ревизий: ${summary.revisionsCount}, товаров: ${summary.productsCount}).`,
      });
    } catch (error) {
      setFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : 'Не удалось создать резервную копию JSON.',
      });
    } finally {
      setIsExportingBackup(false);
    }
  }

  async function handleBackupFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) {
      return;
    }

    setFeedback(null);
    setPreview(null);
    setSelectedFileName(file.name);

    try {
      const rawText = await file.text();
      const validated = parseAndValidateBackupJson(rawText, userId);
      setPreview(validated);
    } catch (error) {
      setSelectedFileName(null);
      setFeedback({
        type: 'error',
        text:
          error instanceof Error
            ? error.message
            : 'Не удалось прочитать или проверить файл резервной копии.',
      });
    }
  }

  async function handleConfirmRestore() {
    if (!preview) {
      return;
    }
    setFeedback(null);
    setIsRestoring(true);
    try {
      const summary = await restoreUserBackupFromPayload(userId, preview.payload);
      await onDataRestored();
      setPreview(null);
      setSelectedFileName(null);
      setFeedback({
        type: 'success',
        text: `Данные успешно восстановлены из резервной копии (поставок: ${summary.shipmentsCount}, ревизий: ${summary.revisionsCount}, товаров: ${summary.productsCount}).`,
      });
    } catch (error) {
      setFeedback({
        type: 'error',
        text:
          error instanceof Error
            ? error.message
            : 'Ошибка при восстановлении данных из резервной копии.',
      });
    } finally {
      setIsRestoring(false);
    }
  }

  const activeShipments = shipments ?? [];
  const counts = {
    shipments: activeShipments.length,
    revisions: revisionsCount ?? 0,
    products: products?.length ?? 0,
    suppliers: suppliers?.length ?? 0,
    categories: categories?.length ?? 0,
    cbmDraft: cbmDraftCount ?? 0,
  };

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="space-y-1">
        <h2 className="text-lg sm:text-2xl font-semibold tracking-tight text-[#F2F0EB]">
          Резервное копирование и экспорт
        </h2>
        <p className="hidden sm:block text-sm text-[#929292]">
          Выгружайте отчёты в Excel (.xlsx) с точными суммами и 4 ценами за единицу, а также
          создавайте и восстанавливайте полные резервные копии данных в JSON.
        </p>
      </div>

      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          className={`px-4 py-3 text-sm flex items-start justify-between gap-3 ${
            feedback.type === 'error' ? 'cc-alert-error' : 'cc-alert-success'
          }`}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            {feedback.type === 'error' ? (
              <AlertTriangle className="w-4 h-4 text-[#E08A8A] shrink-0 mt-0.5" />
            ) : (
              <CheckCircle2 className="w-4 h-4 text-[#6FA67E] shrink-0 mt-0.5" />
            )}
            <span className="break-words">{feedback.text}</span>
          </div>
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

      {/* 1. Экспорт в Excel (.xlsx) */}
      <section className="cc-card p-5 sm:p-6 space-y-5">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-lg bg-[#222225] border border-[#2E2E33] flex items-center justify-center shrink-0">
            <FileSpreadsheet className="w-5 h-5 text-[#6FA67E]" />
          </div>
          <div className="space-y-1">
            <h3 className="text-base font-semibold text-[#F2F0EB]">Экспорт в Excel (.xlsx)</h3>
            <p className="text-xs sm:text-sm text-[#929292]">
              Книга Excel включает русскоязычные заголовки, форматирование чисел и валют, 4 цены за
              единицу товара и распределение сумм по методу наибольшего остатка (LRM).
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Выгрузка всего списка поставок */}
          <div className="border border-[#27272B] rounded-xl p-4 space-y-4 bg-[#121214] flex flex-col justify-between">
            <div className="space-y-1">
              <div className="text-sm font-semibold text-[#F2F0EB]">Список всех поставок</div>
              <p className="text-xs text-[#929292]">
                Лист «Список поставок» с итоговой строкой + лист «Все позиции поставок» с ценами за
                единицу. Доступно поставок:{' '}
                <span className="font-mono tabular-nums text-[#F2F0EB]">{counts.shipments}</span>.
              </p>
            </div>
            <button
              type="button"
              disabled={isExportingList || counts.shipments === 0}
              onClick={() => void handleExportListXlsx()}
              className="cc-btn-primary w-full sm:w-auto"
            >
              <Download className="w-4 h-4" />
              <span>
                {isExportingList ? 'Формирование файла...' : 'Скачать список поставок (.xlsx)'}
              </span>
            </button>
          </div>

          {/* Выгрузка выбранной поставки */}
          <div className="border border-[#27272B] rounded-xl p-4 space-y-4 bg-[#121214] flex flex-col justify-between">
            <div className="space-y-2.5">
              <div className="text-sm font-semibold text-[#F2F0EB]">
                Подробный отчёт по выбранной поставке
              </div>
              <p className="text-xs text-[#929292]">
                3 листа: «Сводка поставки», «Позиции товаров» (все 4 цены за 1 шт + итоги) и «Доп.
                расходы».
              </p>
              <select
                aria-label="Выбор поставки для экспорта в Excel"
                value={selectedShipmentId}
                disabled={activeShipments.length === 0}
                onChange={(e) => setSelectedShipmentId(e.target.value)}
                className="cc-input"
              >
                {activeShipments.length === 0 ? (
                  <option value="">Нет доступных поставок</option>
                ) : (
                  activeShipments.map((s) => (
                    <option key={s.id} value={s.id}>
                      {(s.title || 'Без названия') +
                        ` · ${s.shipment_date || 'без даты'} · ` +
                        (s.status === 'saved' ? `v${s.version}` : 'Черновик')}
                    </option>
                  ))
                )}
              </select>
            </div>

            <button
              type="button"
              disabled={isExportingSingle || !selectedShipmentId}
              onClick={() => void handleExportSingleXlsx()}
              className="cc-btn-secondary w-full sm:w-auto"
            >
              <FileSpreadsheet className="w-4 h-4 text-[#6FA67E]" />
              <span>
                {isExportingSingle ? 'Формирование файла...' : 'Скачать выбранную поставку (.xlsx)'}
              </span>
            </button>
          </div>
        </div>
      </section>

      {/* 2. Резервное копирование и восстановление JSON */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Создание резервной копии */}
        <div className="cc-card p-5 sm:p-6 space-y-5 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-lg bg-[#222225] border border-[#2E2E33] flex items-center justify-center shrink-0">
                <ShieldCheck className="w-5 h-5 text-[#B89A62]" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-semibold text-[#F2F0EB]">
                  Резервная копия данных (JSON)
                </h3>
                <p className="text-xs sm:text-sm text-[#929292]">
                  Сохраняет справочники, поставки, позиции, расходы, неизменяемые исторические
                  ревизии, черновик CBM и курсы валют.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
              <div className="rounded-lg bg-[#121214] border border-[#27272B] p-3">
                <div className="text-[11px] text-[#929292]">Поставки</div>
                <div className="text-base font-mono tabular-nums font-semibold text-[#F2F0EB]">
                  {counts.shipments}
                </div>
              </div>
              <div className="rounded-lg bg-[#121214] border border-[#27272B] p-3">
                <div className="text-[11px] text-[#929292]">Ревизии</div>
                <div className="text-base font-mono tabular-nums font-semibold text-[#F2F0EB]">
                  {counts.revisions}
                </div>
              </div>
              <div className="rounded-lg bg-[#121214] border border-[#27272B] p-3">
                <div className="text-[11px] text-[#929292]">Товары</div>
                <div className="text-base font-mono tabular-nums font-semibold text-[#F2F0EB]">
                  {counts.products}
                </div>
              </div>
              <div className="rounded-lg bg-[#121214] border border-[#27272B] p-3">
                <div className="text-[11px] text-[#929292]">Поставщики</div>
                <div className="text-base font-mono tabular-nums font-semibold text-[#F2F0EB]">
                  {counts.suppliers}
                </div>
              </div>
              <div className="rounded-lg bg-[#121214] border border-[#27272B] p-3">
                <div className="text-[11px] text-[#929292]">Категории</div>
                <div className="text-base font-mono tabular-nums font-semibold text-[#F2F0EB]">
                  {counts.categories}
                </div>
              </div>
              <div className="rounded-lg bg-[#121214] border border-[#27272B] p-3">
                <div className="text-[11px] text-[#929292]">Черновик CBM</div>
                <div className="text-base font-mono tabular-nums font-semibold text-[#F2F0EB]">
                  {counts.cbmDraft}
                </div>
              </div>
            </div>

            <p className="text-xs text-[#737378]">
              Секретные ключи и пароли не хранятся и не включаются в файл. Десятичные значения
              Decimal и снимки прошлых ревизий сохраняются без искажений.
            </p>
          </div>

          <button
            type="button"
            disabled={isExportingBackup}
            onClick={() => void handleDownloadJsonBackup()}
            className="cc-btn-primary w-full sm:w-auto"
          >
            <Download className="w-4 h-4" />
            <span>
              {isExportingBackup ? 'Подготовка копии...' : 'Скачать резервную копию (JSON)'}
            </span>
          </button>
        </div>

        {/* Восстановление из JSON */}
        <div className="cc-card p-5 sm:p-6 space-y-5 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-lg bg-[#222225] border border-[#2E2E33] flex items-center justify-center shrink-0">
                <RotateCcw className="w-5 h-5 text-[#C99D55]" />
              </div>
              <div className="space-y-1">
                <h3 className="text-base font-semibold text-[#F2F0EB]">
                  Восстановление из резервной копии
                </h3>
                <p className="text-xs sm:text-sm text-[#929292]">
                  Загрузите файл <span className="font-mono text-[#D6D3CD]">.json</span>, созданный
                  этим приложением. Перед записью выполняется полная проверка структуры и профиля.
                </p>
              </div>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={(e) => void handleBackupFileChange(e)}
              className="hidden"
              aria-label="Выбрать JSON-файл резервной копии"
            />

            {!preview ? (
              <div className="border border-dashed border-[#34343A] rounded-xl p-6 text-center space-y-3.5 bg-[#121214]">
                <p className="text-xs text-[#929292] leading-relaxed">
                  При повреждении файла, несовместимой версии формата или несовпадении профиля{' '}
                  <span className="font-mono text-[#D6D3CD]">{userId}</span> база данных останется
                  нетронутой.
                </p>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="cc-btn-secondary w-full sm:w-auto"
                >
                  <FileUp className="w-4 h-4 text-[#B89A62]" />
                  <span>Выбрать JSON-файл для восстановления</span>
                </button>
              </div>
            ) : (
              <div className="border border-[#C99D55]/35 bg-[#C99D55]/8 rounded-xl p-4 space-y-4">
                <div className="space-y-1">
                  <div className="text-sm font-semibold text-[#F2F0EB]">
                    Файл проверен{selectedFileName ? `: ${selectedFileName}` : ''}
                  </div>
                  <div className="text-xs text-[#B5B3AE] space-y-0.5">
                    <div>
                      Дата создания:{' '}
                      <span className="font-mono tabular-nums font-medium text-[#F2F0EB]">
                        {formatDateTimeRu(preview.summary.exportedAt)}
                      </span>
                    </div>
                    <div>
                      Версия схемы:{' '}
                      <span className="font-mono text-[#F2F0EB]">
                        v{preview.summary.schemaVersion}
                      </span>{' '}
                      · Профиль:{' '}
                      <span className="font-mono text-[#F2F0EB]">{preview.summary.userId}</span>
                      {preview.summary.profileEmail ? ` (${preview.summary.profileEmail})` : ''}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2 text-xs">
                  <div className="bg-[#171719] rounded-lg border border-[#27272B] p-2.5">
                    <div className="text-[#929292]">Поставки</div>
                    <div className="font-mono tabular-nums font-semibold text-[#F2F0EB]">
                      {preview.summary.shipmentsCount}
                    </div>
                  </div>
                  <div className="bg-[#171719] rounded-lg border border-[#27272B] p-2.5">
                    <div className="text-[#929292]">Ревизии</div>
                    <div className="font-mono tabular-nums font-semibold text-[#F2F0EB]">
                      {preview.summary.revisionsCount}
                    </div>
                  </div>
                  <div className="bg-[#171719] rounded-lg border border-[#27272B] p-2.5">
                    <div className="text-[#929292]">Товары</div>
                    <div className="font-mono tabular-nums font-semibold text-[#F2F0EB]">
                      {preview.summary.productsCount}
                    </div>
                  </div>
                  <div className="bg-[#171719] rounded-lg border border-[#27272B] p-2.5">
                    <div className="text-[#929292]">Поставщики</div>
                    <div className="font-mono tabular-nums font-semibold text-[#F2F0EB]">
                      {preview.summary.suppliersCount}
                    </div>
                  </div>
                  <div className="bg-[#171719] rounded-lg border border-[#27272B] p-2.5">
                    <div className="text-[#929292]">Категории</div>
                    <div className="font-mono tabular-nums font-semibold text-[#F2F0EB]">
                      {preview.summary.categoriesCount}
                    </div>
                  </div>
                  <div className="bg-[#171719] rounded-lg border border-[#27272B] p-2.5">
                    <div className="text-[#929292]">Черновик CBM</div>
                    <div className="font-mono tabular-nums font-semibold text-[#F2F0EB]">
                      {preview.summary.cbmDraftCount}
                    </div>
                  </div>
                </div>

                <div className="cc-alert-warning flex items-start gap-2 text-xs p-3">
                  <AlertTriangle className="w-4 h-4 text-[#C99D55] shrink-0 mt-0.5" />
                  <span>
                    Восстановление полностью заменит текущие данные вашего профиля в локальной базе
                    данными из файла. Операция выполняется атомарно в одной транзакции.
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={isRestoring}
                    onClick={() => void handleConfirmRestore()}
                    className="min-h-[44px] inline-flex items-center justify-center px-4 py-2 rounded-lg bg-[#C99D55] text-[#0B0B0C] text-sm font-semibold hover:bg-[#D6AE69] disabled:opacity-50 transition-colors"
                  >
                    {isRestoring ? 'Восстановление...' : 'Заменить текущие данные'}
                  </button>
                  <button
                    type="button"
                    disabled={isRestoring}
                    onClick={() => {
                      setPreview(null);
                      setSelectedFileName(null);
                    }}
                    className="cc-btn-secondary"
                  >
                    Отмена
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
