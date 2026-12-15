import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Clock,
  Copy,
  FileSpreadsheet,
  History,
  Pencil,
  Trash2,
  X,
} from 'lucide-react';
import type { ShipmentDetails } from '../db/shipmentsRepo';
import { parseShipmentRevisionSnapshot } from '../db/shipmentsRepo';
import {
  downloadShipmentDetailsXlsx,
  downloadShipmentRevisionSnapshotXlsx,
} from '../services/excelExport';
import { formatCbm, formatCurrencyValue, formatDateTimeRu, formatRateNumber } from '../utils/format';

interface ShipmentDetailViewProps {
  details: ShipmentDetails;
  onBack: () => void;
  onEdit: () => void;
  onDuplicate: () => void;
  onDelete: () => Promise<void>;
}

function formatUsdUzsSourceLabel(source: 'cbu' | 'market' | 'manual'): string {
  if (source === 'cbu') return 'ЦБ РУз';
  if (source === 'market') return 'Индикативный';
  return 'Ручной';
}

/**
 * Для старых мигрированных снимков (`legacy_archive_v1`) поле `savedAt` может отсутствовать.
 * В этом случае используем фактическую дату создания записи ревизии `row.created_at`.
 */
export function resolveRevisionSavedAt(
  snapshot: { savedAt?: string | null },
  row: { created_at: string }
): string {
  return snapshot.savedAt || row.created_at;
}

export function ShipmentDetailView({
  details,
  onBack,
  onEdit,
  onDuplicate,
  onDelete,
}: ShipmentDetailViewProps) {
  const { shipment, items, expenses, revisions, calculation } = details;
  const [selectedRevisionNumber, setSelectedRevisionNumber] = useState<number | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [exportFeedback, setExportFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const parsedRevisions = useMemo(
    () =>
      revisions.map((rev) => ({
        row: rev,
        snapshot: parseShipmentRevisionSnapshot(rev),
      })),
    [revisions]
  );

  const activeRevision = useMemo(() => {
    if (selectedRevisionNumber === null) {
      return null;
    }
    return parsedRevisions.find((r) => r.row.revision_number === selectedRevisionNumber) ?? null;
  }, [parsedRevisions, selectedRevisionNumber]);

  const isViewingHistorical = activeRevision !== null;
  const displayShipment = activeRevision ? activeRevision.snapshot.shipment : shipment;

  async function handleConfirmDelete() {
    setIsDeleting(true);
    try {
      await onDelete();
    } finally {
      setIsDeleting(false);
    }
  }

  async function handleExportXlsx() {
    setExportFeedback(null);
    setIsExporting(true);
    try {
      const fileName = activeRevision
        ? await downloadShipmentRevisionSnapshotXlsx(
            activeRevision.snapshot,
            activeRevision.row.revision_number
          )
        : await downloadShipmentDetailsXlsx(details);
      setExportFeedback({
        type: 'success',
        text: activeRevision
          ? `Ревизия #${activeRevision.row.revision_number} выгружена в Excel: ${fileName}`
          : `Отчёт поставки выгружен в Excel: ${fileName}`,
      });
    } catch (error) {
      setExportFeedback({
        type: 'error',
        text: error instanceof Error ? error.message : 'Не удалось выгрузить отчёт в Excel.',
      });
    } finally {
      setIsExporting(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Верхняя панель навигации и действий */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <button
            type="button"
            onClick={onBack}
            className="cc-icon-btn text-[#D6D3CD]"
            aria-label="Вернуться к списку поставок"
          >
            <ArrowLeft className="w-4 h-4" />
          </button>
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
              <h2 className="text-xl sm:text-2xl font-semibold tracking-tight text-[#F2F0EB] break-words">
                {displayShipment.title || 'Без названия'}
              </h2>
              <span
                className={`text-xs font-medium ${
                  displayShipment.status === 'saved' ? 'text-[#6FA67E]' : 'text-[#C99D55]'
                }`}
              >
                {displayShipment.status === 'saved' ? 'Сохранена' : 'Черновик'}
              </span>
              {displayShipment.status === 'saved' && (
                <span className="text-xs font-mono text-[#929292]">
                  v{displayShipment.version}
                </span>
              )}
            </div>
            <p className="text-xs sm:text-sm text-[#929292]">
              Дата поставки: {displayShipment.shipment_date || 'Не указана'} · Обновлено:{' '}
              {formatDateTimeRu(displayShipment.updated_at)}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onEdit}
            className="cc-btn-primary"
          >
            <Pencil className="w-4 h-4" />
            <span>Редактировать</span>
          </button>

          <button
            type="button"
            onClick={onDuplicate}
            className="cc-btn-secondary"
          >
            <Copy className="w-4 h-4 text-[#B5B3AE]" />
            <span>Дублировать</span>
          </button>

          <button
            type="button"
            disabled={isExporting}
            onClick={() => void handleExportXlsx()}
            className="cc-btn-secondary"
          >
            <FileSpreadsheet className="w-4 h-4 text-[#6FA67E]" />
            <span>
              {isExporting
                ? 'Экспорт...'
                : activeRevision
                  ? `Экспорт ревизии #${activeRevision.row.revision_number}`
                  : 'Экспорт в Excel'}
            </span>
          </button>

          {confirmDelete ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={isDeleting}
                onClick={() => void handleConfirmDelete()}
                className="cc-btn-danger"
              >
                {isDeleting ? 'Удаление...' : 'Подтвердить удаление'}
              </button>
              <button
                type="button"
                onClick={() => setConfirmDelete(false)}
                className="cc-btn-secondary"
              >
                Отмена
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmDelete(true)}
              className="cc-btn-danger-outline"
            >
              <Trash2 className="w-4 h-4" />
              <span>Удалить</span>
            </button>
          )}
        </div>
      </div>

      {exportFeedback && (
        <div
          role={exportFeedback.type === 'error' ? 'alert' : 'status'}
          className={`${exportFeedback.type === 'error' ? 'cc-alert-error' : 'cc-alert-success'} px-4 py-3 text-sm flex items-center justify-between gap-3`}
        >
          <span>{exportFeedback.text}</span>
          <button
            type="button"
            onClick={() => setExportFeedback(null)}
            aria-label="Скрыть уведомление об экспорте"
            className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg hover:bg-white/5"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Предупреждение о просмотре исторической ревизии */}
      {isViewingHistorical && activeRevision && (
        <div className="cc-alert-warning p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="text-sm">
            <strong className="text-[#F2F0EB]">
              Просмотр исторической ревизии #{activeRevision.row.revision_number}
            </strong>{' '}
            от {formatDateTimeRu(resolveRevisionSavedAt(activeRevision.snapshot, activeRevision.row))}.
            Снимок не изменяется.
          </div>
          <button
            type="button"
            onClick={() => setSelectedRevisionNumber(null)}
            className="cc-btn-secondary min-h-[40px] px-3.5 py-1.5 text-xs"
          >
            Вернуться к текущей версии
          </button>
        </div>
      )}

      {/* История ревизий (неизменяемые снимки) */}
      {parsedRevisions.length > 0 && (
        <section className="cc-card p-4 sm:p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#F2F0EB]">
            <History className="w-4 h-4 text-[#B89A62]" />
            <span>История ревизий ({parsedRevisions.length})</span>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setSelectedRevisionNumber(null)}
              className={`min-h-[40px] px-3.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-nowrap ${
                selectedRevisionNumber === null
                  ? 'bg-[#B89A62] text-[#0B0B0C] border-[#B89A62] font-semibold'
                  : 'bg-[#222225] text-[#D6D3CD] border-[#323238] hover:border-[#4A4A52]'
              }`}
            >
              Актуальная (v{shipment.version})
            </button>
            {parsedRevisions.map(({ row, snapshot }) => {
              const isSelected = selectedRevisionNumber === row.revision_number;
              return (
                <button
                  key={row.id}
                  type="button"
                  onClick={() => setSelectedRevisionNumber(row.revision_number)}
                  className={`max-w-full min-h-[40px] inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border text-xs font-medium transition-colors whitespace-normal text-left sm:whitespace-nowrap ${
                    isSelected
                      ? 'bg-[#C99D55]/20 text-[#EAD1A3] border-[#C99D55]/60 font-semibold'
                      : 'bg-[#222225] text-[#B5B3AE] border-[#2E2E33] hover:text-[#F2F0EB] hover:border-[#42424A]'
                  }`}
                >
                  <Clock className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    Ревизия #{row.revision_number} ·{' '}
                    {formatDateTimeRu(resolveRevisionSavedAt(snapshot, row))}
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Сводные показатели и зафиксированные курсы */}
      <section className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="cc-card p-5 space-y-1.5">
          <div className="text-xs text-[#929292]">Общий объём и тариф</div>
          <div className="text-xl font-mono font-semibold tabular-nums text-[#F2F0EB]">
            {activeRevision?.snapshot.totalsDisplay
              ? formatCbm(Number(activeRevision.snapshot.totalsDisplay.totalCbmDetail))
              : calculation
                ? formatCbm(calculation.totalsDisplay.totalCbmDetail.toNumber())
                : formatCbm(Number(displayShipment.total_cbm))}
          </div>
          <div className="text-xs text-[#929292] font-mono tabular-nums">
            Тариф: ${formatRateNumber(Number(displayShipment.cargo_rate_per_cbm), 2)} / м³
          </div>
        </div>

        <div className="cc-card p-5 space-y-1.5">
          <div className="text-xs text-[#929292]">Закупка товара</div>
          <div className="text-xl font-mono font-semibold tabular-nums text-[#F2F0EB]">
            {activeRevision?.snapshot.totalsDisplay
              ? formatCurrencyValue(
                  Number(activeRevision.snapshot.totalsDisplay.totalPurchaseUsd),
                  'USD'
                )
              : calculation
                ? formatCurrencyValue(calculation.totalsDisplay.totalPurchaseUsd.toNumber(), 'USD')
                : '—'}
          </div>
          <div className="text-xs text-[#929292] font-mono tabular-nums">
            {activeRevision?.snapshot.totalsDisplay
              ? formatCurrencyValue(
                  Number(activeRevision.snapshot.totalsDisplay.totalPurchaseCny),
                  'CNY'
                )
              : calculation
                ? formatCurrencyValue(calculation.totalsDisplay.totalPurchaseCny.toNumber(), 'CNY')
                : '—'}
          </div>
        </div>

        <div className="cc-card p-5 space-y-1.5">
          <div className="text-xs text-[#929292]">Доставка и доп. расходы</div>
          <div className="text-xl font-mono font-semibold tabular-nums text-[#F2F0EB]">
            {activeRevision?.snapshot.totalsDisplay
              ? formatCurrencyValue(
                  Number(activeRevision.snapshot.totalsDisplay.totalBaseDeliveryUsd) +
                    Number(activeRevision.snapshot.totalsDisplay.totalExtraExpensesUsd),
                  'USD'
                )
              : calculation
                ? formatCurrencyValue(
                    calculation.totalsDisplay.totalBaseDeliveryUsd
                      .plus(calculation.totalsDisplay.totalExtraExpensesUsd)
                      .toNumber(),
                    'USD'
                  )
                : '—'}
          </div>
          <div className="text-xs text-[#929292] font-mono tabular-nums">
            Карго:{' '}
            {activeRevision?.snapshot.totalsDisplay
              ? formatCurrencyValue(
                  Number(activeRevision.snapshot.totalsDisplay.totalBaseDeliveryUsd),
                  'USD'
                )
              : calculation
                ? formatCurrencyValue(
                    calculation.totalsDisplay.totalBaseDeliveryUsd.toNumber(),
                    'USD'
                  )
                : '—'}{' '}
            · Доп.:{' '}
            {activeRevision?.snapshot.totalsDisplay
              ? formatCurrencyValue(
                  Number(activeRevision.snapshot.totalsDisplay.totalExtraExpensesUsd),
                  'USD'
                )
              : calculation
                ? formatCurrencyValue(
                    calculation.totalsDisplay.totalExtraExpensesUsd.toNumber(),
                    'USD'
                  )
                : '—'}
          </div>
        </div>

        <div className="cc-card border-[#B89A62]/40 p-5 space-y-1.5">
          <div className="text-xs text-[#D9C398]">Полная себестоимость</div>
          <div className="text-2xl font-mono font-semibold tabular-nums text-[#B89A62]">
            {activeRevision?.snapshot.totalsDisplay
              ? formatCurrencyValue(
                  Number(activeRevision.snapshot.totalsDisplay.totalCostUsd),
                  'USD'
                )
              : calculation
                ? formatCurrencyValue(calculation.totalsDisplay.totalCostUsd.toNumber(), 'USD')
                : formatCurrencyValue(Number(displayShipment.total_cost_usd), 'USD')}
          </div>
          <div className="text-xs font-mono font-medium tabular-nums text-[#D6D3CD]">
            {activeRevision?.snapshot.totalsDisplay
              ? formatCurrencyValue(
                  Number(activeRevision.snapshot.totalsDisplay.totalCostUzs),
                  'UZS'
                )
              : calculation
                ? formatCurrencyValue(calculation.totalsDisplay.totalCostUzs.toNumber(), 'UZS')
                : formatCurrencyValue(Number(displayShipment.total_cost_uzs), 'UZS')}
          </div>
        </div>
      </section>

      {/* Зафиксированные курсы */}
      <section className="cc-card px-5 py-3.5 text-xs text-[#929292] flex flex-wrap items-center gap-x-6 gap-y-2">
        <span>
          Курс CNY/USD:{' '}
          <strong className="font-mono text-[#F2F0EB]">
            {displayShipment.cny_usd_rate
              ? `${formatRateNumber(Number(displayShipment.cny_usd_rate))} CNY за 1 USD`
              : 'Не задан'}
          </strong>
        </span>
        <span>
          Курс USD/UZS ({formatUsdUzsSourceLabel(displayShipment.usd_uzs_source)}):{' '}
          <strong className="font-mono text-[#F2F0EB]">
            {displayShipment.usd_uzs_rate
              ? `${formatRateNumber(Number(displayShipment.usd_uzs_rate), 2)} сум за 1 USD`
              : 'Не задан'}
          </strong>
        </span>
        {displayShipment.notes && (
          <span className="text-[#D6D3CD]">Примечание: {displayShipment.notes}</span>
        )}
      </section>

      {/* Позиции товаров и 4 цены за единицу */}
      <section className="cc-card overflow-hidden">
        <div className="px-4 sm:px-6 py-4 border-b border-[#27272B]">
          <h3 className="text-sm font-semibold text-[#F2F0EB]">
            Товарные позиции и 4 цены за единицу (
            {activeRevision ? activeRevision.snapshot.items.length : items.length})
          </h3>
        </div>

        {/* Desktop таблица */}
        <div className="hidden lg:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#27272B] bg-[#131315] text-xs font-medium text-[#929292]">
                <th className="py-3.5 px-6">Товар / Поставщик</th>
                <th className="py-3.5 px-3 text-right">Партия / CBM</th>
                <th className="py-3.5 px-3 text-right">Закуп 1 шт (CNY)</th>
                <th className="py-3.5 px-3 text-right">Закуп 1 шт (USD)</th>
                <th className="py-3.5 px-3 text-right text-[#D9C398]">Себест. 1 шт (USD)</th>
                <th className="py-3.5 px-3 text-right">Себест. 1 шт (UZS)</th>
                <th className="py-3.5 px-6 text-right">Итого по строке</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#27272B] text-sm">
              {activeRevision
                ? activeRevision.snapshot.items.map((item) => (
                    <tr key={item.id} className="hover:bg-[#1E1E22] transition-colors">
                      <td className="py-3.5 px-6">
                        <div className="font-medium text-[#F2F0EB]">{item.productName}</div>
                        <div className="text-xs text-[#929292] mt-0.5">
                          {item.categoryName || 'Без категории'} ·{' '}
                          {item.supplierName || 'Поставщик не указан'}
                          {item.sku ? ` · SKU: ${item.sku}` : ''}
                          {item.weight_kg ? ` · ${item.weight_kg} кг` : ''}
                        </div>
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono tabular-nums text-xs text-[#B5B3AE]">
                        <div>
                          {item.boxesCount} кор × {item.unitsPerBox} шт ={' '}
                          {item.boxesCount * item.unitsPerBox} шт
                        </div>
                        <div className="text-[#929292] mt-0.5">
                          {formatCbm(Number(item.totalCbm ?? 0))}
                        </div>
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono tabular-nums text-[#D6D3CD]">
                        {item.unitPricesDisplay.purchaseCny
                          ? formatCurrencyValue(Number(item.unitPricesDisplay.purchaseCny), 'CNY')
                          : '—'}
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono tabular-nums text-[#D6D3CD]">
                        {item.unitPricesDisplay.purchaseUsd
                          ? formatCurrencyValue(Number(item.unitPricesDisplay.purchaseUsd), 'USD')
                          : '—'}
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono font-semibold tabular-nums text-[#B89A62]">
                        {item.unitPricesDisplay.landedUsd
                          ? formatCurrencyValue(Number(item.unitPricesDisplay.landedUsd), 'USD')
                          : '—'}
                      </td>
                      <td className="py-3.5 px-3 text-right font-mono font-semibold tabular-nums text-[#F2F0EB]">
                        {item.unitPricesDisplay.landedUzs
                          ? formatCurrencyValue(Number(item.unitPricesDisplay.landedUzs), 'UZS')
                          : '—'}
                      </td>
                      <td className="py-3.5 px-6 text-right font-mono tabular-nums">
                        <div className="font-semibold text-[#F2F0EB]">
                          {item.allocatedDisplay
                            ? formatCurrencyValue(Number(item.allocatedDisplay.totalCostUsd), 'USD')
                            : '—'}
                        </div>
                        <div className="text-xs text-[#929292] mt-0.5">
                          {item.allocatedDisplay
                            ? formatCurrencyValue(Number(item.allocatedDisplay.totalCostUzs), 'UZS')
                            : '—'}
                        </div>
                      </td>
                    </tr>
                  ))
                : items.map((item) => {
                    const calcItem = calculation?.items.find((ci) => ci.exact.id === item.id);
                    const totalUnits = item.boxes_count * item.units_per_box;
                    return (
                      <tr key={item.id} className="hover:bg-[#1E1E22] transition-colors">
                        <td className="py-3.5 px-6">
                          <div className="font-medium text-[#F2F0EB]">
                            {item.product_name || 'Без названия'}
                          </div>
                          <div className="text-xs text-[#929292] mt-0.5">
                            {item.category_name || 'Без категории'} ·{' '}
                            {item.supplier_name || 'Поставщик не указан'}
                            {item.sku ? ` · SKU: ${item.sku}` : ''}
                            {item.weight_kg ? ` · ${item.weight_kg} кг` : ''}
                          </div>
                        </td>
                        <td className="py-3.5 px-3 text-right font-mono tabular-nums text-xs text-[#B5B3AE]">
                          <div>
                            {item.boxes_count} кор × {item.units_per_box} шт = {totalUnits} шт
                          </div>
                          <div className="text-[#929292] mt-0.5">
                            {calcItem
                              ? formatCbm(calcItem.allocated.totalCbmDetail.toNumber())
                              : formatCbm(item.boxes_count * Number(item.box_cbm))}
                          </div>
                        </td>
                        <td className="py-3.5 px-3 text-right font-mono tabular-nums text-[#D6D3CD]">
                          {calcItem?.displayUnitPrices.purchaseCny
                            ? formatCurrencyValue(
                                calcItem.displayUnitPrices.purchaseCny.toNumber(),
                                'CNY'
                              )
                            : formatCurrencyValue(Number(item.unit_price_cny), 'CNY')}
                        </td>
                        <td className="py-3.5 px-3 text-right font-mono tabular-nums text-[#D6D3CD]">
                          {calcItem?.displayUnitPrices.purchaseUsd
                            ? formatCurrencyValue(
                                calcItem.displayUnitPrices.purchaseUsd.toNumber(),
                                'USD'
                              )
                            : '—'}
                        </td>
                        <td className="py-3.5 px-3 text-right font-mono font-semibold tabular-nums text-[#B89A62]">
                          {calcItem?.displayUnitPrices.landedUsd
                            ? formatCurrencyValue(
                                calcItem.displayUnitPrices.landedUsd.toNumber(),
                                'USD'
                              )
                            : '—'}
                        </td>
                        <td className="py-3.5 px-3 text-right font-mono font-semibold tabular-nums text-[#F2F0EB]">
                          {calcItem?.displayUnitPrices.landedUzs
                            ? formatCurrencyValue(
                                calcItem.displayUnitPrices.landedUzs.toNumber(),
                                'UZS'
                              )
                            : '—'}
                        </td>
                        <td className="py-3.5 px-6 text-right font-mono tabular-nums">
                          <div className="font-semibold text-[#F2F0EB]">
                            {calcItem
                              ? formatCurrencyValue(
                                  calcItem.allocated.totalCostUsd.toNumber(),
                                  'USD'
                                )
                              : '—'}
                          </div>
                          <div className="text-xs text-[#929292] mt-0.5">
                            {calcItem
                              ? formatCurrencyValue(
                                  calcItem.allocated.totalCostUzs.toNumber(),
                                  'UZS'
                                )
                              : '—'}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
            </tbody>
          </table>
        </div>

        {/* Мобильные карточки (Android Chrome) */}
        <div className="lg:hidden divide-y divide-[#27272B]">
          {activeRevision
            ? activeRevision.snapshot.items.map((item) => (
                <div key={item.id} className="p-4 space-y-3">
                  <div>
                    <div className="text-sm font-semibold text-[#F2F0EB]">{item.productName}</div>
                    <div className="text-xs text-[#929292] mt-0.5">
                      {item.categoryName || 'Без категории'} ·{' '}
                      {item.supplierName || 'Поставщик не указан'}
                      {item.sku ? ` · SKU: ${item.sku}` : ''}
                      {item.weight_kg ? ` · ${item.weight_kg} кг` : ''}
                    </div>
                  </div>
                  <div className="text-xs font-mono tabular-nums text-[#B5B3AE]">
                    {item.boxesCount} кор × {item.unitsPerBox} шт ={' '}
                    {item.boxesCount * item.unitsPerBox} шт ·{' '}
                    {formatCbm(Number(item.totalCbm ?? 0))}
                  </div>
                  <div className="grid grid-cols-2 gap-2.5 bg-[#121214] border border-[#27272B] rounded-lg p-3 text-xs">
                    <div>
                      <div className="text-[#929292]">Закуп 1 шт (CNY)</div>
                      <div className="mt-0.5 font-mono font-medium tabular-nums text-[#D6D3CD]">
                        {item.unitPricesDisplay.purchaseCny
                          ? formatCurrencyValue(Number(item.unitPricesDisplay.purchaseCny), 'CNY')
                          : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[#929292]">Закуп 1 шт (USD)</div>
                      <div className="mt-0.5 font-mono font-medium tabular-nums text-[#D6D3CD]">
                        {item.unitPricesDisplay.purchaseUsd
                          ? formatCurrencyValue(Number(item.unitPricesDisplay.purchaseUsd), 'USD')
                          : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[#D9C398]">Себест. 1 шт (USD)</div>
                      <div className="mt-0.5 font-mono font-semibold tabular-nums text-[#B89A62]">
                        {item.unitPricesDisplay.landedUsd
                          ? formatCurrencyValue(Number(item.unitPricesDisplay.landedUsd), 'USD')
                          : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[#B5B3AE]">Себест. 1 шт (UZS)</div>
                      <div className="mt-0.5 font-mono font-semibold tabular-nums text-[#F2F0EB]">
                        {item.unitPricesDisplay.landedUzs
                          ? formatCurrencyValue(Number(item.unitPricesDisplay.landedUzs), 'UZS')
                          : '—'}
                      </div>
                    </div>
                  </div>
                </div>
              ))
            : items.map((item) => {
                const calcItem = calculation?.items.find((ci) => ci.exact.id === item.id);
                const totalUnits = item.boxes_count * item.units_per_box;
                return (
                  <div key={item.id} className="p-4 space-y-3">
                    <div>
                      <div className="text-sm font-semibold text-[#F2F0EB]">
                        {item.product_name || 'Без названия'}
                      </div>
                      <div className="text-xs text-[#929292] mt-0.5">
                        {item.category_name || 'Без категории'} ·{' '}
                        {item.supplier_name || 'Поставщик не указан'}
                        {item.sku ? ` · SKU: ${item.sku}` : ''}
                        {item.weight_kg ? ` · ${item.weight_kg} кг` : ''}
                      </div>
                    </div>
                    <div className="text-xs font-mono tabular-nums text-[#B5B3AE]">
                      {item.boxes_count} кор × {item.units_per_box} шт = {totalUnits} шт ·{' '}
                      {calcItem
                        ? formatCbm(calcItem.allocated.totalCbmDetail.toNumber())
                        : formatCbm(item.boxes_count * Number(item.box_cbm))}
                    </div>
                    <div className="grid grid-cols-2 gap-2.5 bg-[#121214] border border-[#27272B] rounded-lg p-3 text-xs">
                      <div>
                        <div className="text-[#929292]">Закуп 1 шт (CNY)</div>
                        <div className="mt-0.5 font-mono font-medium tabular-nums text-[#D6D3CD]">
                          {calcItem?.displayUnitPrices.purchaseCny
                            ? formatCurrencyValue(
                                calcItem.displayUnitPrices.purchaseCny.toNumber(),
                                'CNY'
                              )
                            : formatCurrencyValue(Number(item.unit_price_cny), 'CNY')}
                        </div>
                      </div>
                      <div>
                        <div className="text-[#929292]">Закуп 1 шт (USD)</div>
                        <div className="mt-0.5 font-mono font-medium tabular-nums text-[#D6D3CD]">
                          {calcItem?.displayUnitPrices.purchaseUsd
                            ? formatCurrencyValue(
                                calcItem.displayUnitPrices.purchaseUsd.toNumber(),
                                'USD'
                              )
                            : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[#D9C398]">Себест. 1 шт (USD)</div>
                        <div className="mt-0.5 font-mono font-semibold tabular-nums text-[#B89A62]">
                          {calcItem?.displayUnitPrices.landedUsd
                            ? formatCurrencyValue(
                                calcItem.displayUnitPrices.landedUsd.toNumber(),
                                'USD'
                              )
                            : '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-[#B5B3AE]">Себест. 1 шт (UZS)</div>
                        <div className="mt-0.5 font-mono font-semibold tabular-nums text-[#F2F0EB]">
                          {calcItem?.displayUnitPrices.landedUzs
                            ? formatCurrencyValue(
                                calcItem.displayUnitPrices.landedUzs.toNumber(),
                                'UZS'
                              )
                            : '—'}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
        </div>
      </section>

      {/* Дополнительные расходы */}
      <section className="cc-card overflow-hidden">
        <div className="px-4 sm:px-6 py-4 border-b border-[#27272B]">
          <h3 className="text-sm font-semibold text-[#F2F0EB]">
            Дополнительные расходы (
            {activeRevision ? activeRevision.snapshot.expenses.length : expenses.length})
          </h3>
        </div>
        {(activeRevision ? activeRevision.snapshot.expenses : expenses).length === 0 ? (
          <div className="px-6 py-6 text-xs text-[#929292]">Дополнительные расходы не добавлены.</div>
        ) : (
          <div className="divide-y divide-[#27272B]">
            {(activeRevision ? activeRevision.snapshot.expenses : expenses).map((exp) => (
              <div
                key={exp.id}
                className="px-4 sm:px-6 py-3.5 flex items-center justify-between gap-4 text-sm"
              >
                <div className="font-medium text-[#F2F0EB]">{exp.title}</div>
                <div className="text-right font-mono tabular-nums">
                  <div className="text-[#F2F0EB]">
                    {formatCurrencyValue(Number(exp.amount), exp.currency)}
                  </div>
                  <div className="text-xs text-[#929292]">
                    ≈ {formatCurrencyValue(Number(exp.amount_usd), 'USD')}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
