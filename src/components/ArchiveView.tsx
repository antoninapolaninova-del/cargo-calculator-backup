import { useMemo, useState } from 'react';
import { Eye, Search, Trash2 } from 'lucide-react';
import type { SavedCalculationRecord, WorkspaceTab } from '../types/cargo';
import { formatCbm, formatCurrencyValue, formatDateTimeRu } from '../utils/format';

export type ArchiveStatusTab = 'saved' | 'draft';

export function resolveArchiveRecordStatus(record: SavedCalculationRecord): ArchiveStatusTab {
  return record.status === 'draft' ? 'draft' : 'saved';
}

export function filterArchiveRecords(
  records: SavedCalculationRecord[],
  statusTab: ArchiveStatusTab,
  query: string
): SavedCalculationRecord[] {
  const normalizedQuery = query.trim().toLowerCase();
  return records.filter((item) => {
    if (resolveArchiveRecordStatus(item) !== statusTab) {
      return false;
    }
    if (!normalizedQuery) {
      return true;
    }
    return item.title.toLowerCase().includes(normalizedQuery);
  });
}

interface ArchiveViewProps {
  records: SavedCalculationRecord[];
  onRemoveRecord: (id: string) => void;
  onOpenShipment?: (id: string) => void;
  onNavigate: (tab: WorkspaceTab) => void;
}

export function ArchiveView({
  records,
  onRemoveRecord,
  onOpenShipment,
  onNavigate,
}: ArchiveViewProps) {
  const [statusTab, setStatusTab] = useState<ArchiveStatusTab>('saved');
  const [query, setQuery] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const savedCount = useMemo(
    () => records.filter((item) => resolveArchiveRecordStatus(item) === 'saved').length,
    [records]
  );
  const draftCount = useMemo(
    () => records.filter((item) => resolveArchiveRecordStatus(item) === 'draft').length,
    [records]
  );

  const filtered = useMemo(
    () => filterArchiveRecords(records, statusTab, query),
    [records, statusTab, query]
  );

  const hasRecordsInActiveTab = statusTab === 'saved' ? savedCount > 0 : draftCount > 0;

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 sm:gap-4">
        <div className="space-y-1">
          <h2 className="text-lg sm:text-2xl font-semibold tracking-tight text-[#F2F0EB]">
            Архив расчётов
          </h2>
          <p className="hidden sm:block text-sm text-[#929292]">
            Сохранённые расчёты себестоимости и незавершённые черновики разделены по статусу.
          </p>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-[#737378] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Поиск по названию"
            aria-label="Поиск по сохранённым расчётам"
            className="cc-input pl-9"
          />
        </div>
      </div>

      {/* Разделение: сохранённые поставки и черновики */}
      <div
        role="tablist"
        aria-label="Фильтр архива по статусу"
        className="grid grid-cols-2 sm:inline-flex items-center gap-1.5 bg-[#171719] border border-[#27272B] rounded-xl p-1 sm:p-1.5 w-full sm:w-auto"
      >
        <button
          type="button"
          role="tab"
          aria-selected={statusTab === 'saved'}
          onClick={() => {
            setStatusTab('saved');
            setConfirmDeleteId(null);
          }}
          className={`min-h-[44px] px-2.5 sm:px-4 py-2 rounded-lg text-xs sm:text-sm font-medium transition-colors border whitespace-nowrap truncate ${
            statusTab === 'saved'
              ? 'bg-[#222225] text-[#F2F0EB] border-[#B89A62]/45'
              : 'border-transparent text-[#929292] hover:bg-[#222225]/60 hover:text-[#F2F0EB]'
          }`}
        >
          <span>Сохранённые</span>{' '}
          <span className="font-mono tabular-nums text-xs text-[#929292]">({savedCount})</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={statusTab === 'draft'}
          onClick={() => {
            setStatusTab('draft');
            setConfirmDeleteId(null);
          }}
          className={`min-h-[44px] px-2.5 sm:px-4 py-2 rounded-lg text-xs sm:text-sm font-medium transition-colors border whitespace-nowrap truncate ${
            statusTab === 'draft'
              ? 'bg-[#222225] text-[#EAD1A3] border-[#C99D55]/45'
              : 'border-transparent text-[#929292] hover:bg-[#222225]/60 hover:text-[#F2F0EB]'
          }`}
        >
          <span>Черновики</span>{' '}
          <span className="font-mono tabular-nums text-xs text-[#929292]">({draftCount})</span>
        </button>
      </div>

      <section className="cc-card overflow-hidden">
        {!hasRecordsInActiveTab ? (
          <div className="px-6 py-14 text-center space-y-4">
            <div className="space-y-1.5">
              <p className="text-base font-semibold text-[#F2F0EB]">
                {statusTab === 'saved'
                  ? 'Сохранённых расчётов пока нет'
                  : 'Незавершённых черновиков нет'}
              </p>
              <p className="text-sm text-[#929292] max-w-md mx-auto">
                {statusTab === 'saved'
                  ? draftCount > 0
                    ? `У вас есть черновики (${draftCount}) — они находятся на отдельной вкладке «Черновики» и не смешиваются с сохранёнными поставками.`
                    : 'Сохраняйте рассчитанные партии на вкладке «Поставки», чтобы просматривать их историю, объём в CBM и итоговую себестоимость.'
                  : 'Все черновики поставок сохраняются отдельно от завершённых расчётов и доступны для продолжения работы.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-center gap-3">
              {statusTab === 'saved' && draftCount > 0 && (
                <button
                  type="button"
                  onClick={() => setStatusTab('draft')}
                  className="min-h-[44px] px-4 py-2 rounded-lg border border-[#C99D55]/40 bg-[#C99D55]/10 text-[#EAD1A3] text-sm font-medium hover:bg-[#C99D55]/18 transition-colors"
                >
                  Открыть черновики ({draftCount})
                </button>
              )}
              <button
                type="button"
                onClick={() => onNavigate('calculator')}
                className="cc-btn-primary"
              >
                Перейти к поставкам
              </button>
              <button
                type="button"
                onClick={() => onNavigate('cbm')}
                className="cc-btn-secondary"
              >
                Открыть черновик CBM
              </button>
            </div>
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-6 py-12 text-center space-y-2">
            <p className="text-sm font-medium text-[#F2F0EB]">По запросу ничего не найдено</p>
            <button
              type="button"
              onClick={() => setQuery('')}
              className="min-h-[44px] px-4 py-2 text-sm font-medium text-[#B89A62] hover:text-[#C8AA72] hover:underline"
            >
              Сбросить фильтр
            </button>
          </div>
        ) : (
          <div className="divide-y divide-[#27272B]">
            {filtered.map((record) => {
              const isConfirming = confirmDeleteId === record.id;
              const recordStatus = resolveArchiveRecordStatus(record);
              const isUnfilledDraft =
                recordStatus === 'draft' &&
                record.totalAmountUsd === null &&
                record.totalAmountUzs === null;
              return (
                <div
                  key={record.id}
                  className="p-4 sm:px-6 space-y-3 hover:bg-[#1E1E21]/60 transition-colors"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <div className="text-sm font-semibold text-[#F2F0EB] truncate">
                          {record.title}
                        </div>
                        <span
                          className={`text-xs font-medium ${
                            recordStatus === 'saved' ? 'text-[#6FA67E]' : 'text-[#C99D55]'
                          }`}
                        >
                          {recordStatus === 'saved' ? 'Сохранена' : 'Черновик'}
                        </span>
                      </div>
                      <div className="text-xs text-[#929292] font-mono tabular-nums">
                        {formatDateTimeRu(record.updatedAt)} · {formatCbm(record.totalCbm)}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between sm:justify-end gap-3 sm:gap-4 shrink-0">
                      <div className="text-left sm:text-right">
                        {isUnfilledDraft ? (
                          <div className="text-xs font-medium text-[#C99D55]">Не рассчитано</div>
                        ) : (
                          <>
                            <div className="text-sm font-mono font-semibold tabular-nums text-[#B89A62]">
                              {formatCurrencyValue(record.totalAmountUsd, 'USD')}
                            </div>
                            <div className="text-xs font-mono tabular-nums text-[#929292]">
                              {formatCurrencyValue(record.totalAmountUzs, 'UZS')}
                            </div>
                          </>
                        )}
                      </div>
                      <div className="flex items-center gap-2">
                        {onOpenShipment && (
                          <button
                            type="button"
                            onClick={() => onOpenShipment(record.id)}
                            aria-label={`Открыть поставку ${record.title}`}
                            className="cc-btn-secondary px-3 text-xs"
                          >
                            <Eye className="w-4 h-4 text-[#B89A62]" />
                            <span>Открыть</span>
                          </button>
                        )}
                        {!isConfirming && (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(record.id)}
                            aria-label={`Удалить расчёт ${record.title}`}
                            className="cc-icon-btn-danger"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {isConfirming && (
                    <div className="cc-alert-error p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs">
                      <span>
                        Удалить {recordStatus === 'draft' ? 'черновик' : 'расчёт'} «{record.title}»?
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteId(null);
                            onRemoveRecord(record.id);
                          }}
                          className="cc-btn-danger px-3 py-1.5 text-xs"
                        >
                          Подтвердить удаление
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(null)}
                          className="cc-btn-secondary px-3 py-1.5 text-xs"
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
