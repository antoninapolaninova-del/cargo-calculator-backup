import { useState, type FormEvent } from 'react';
import { PackagePlus, Plus, Trash2 } from 'lucide-react';
import type { CbmPackageEntry } from '../types/cargo';
import {
  calculateEntryTotalCbm,
  calculateEntryTotalUnits,
  calculateUnitBoxCbm,
  sumEntriesBoxes,
  sumEntriesCbm,
} from '../utils/cbm';
import { formatCbm, parseDecimalInput } from '../utils/format';

interface CbmDraftViewProps {
  entries: CbmPackageEntry[];
  onAddEntry: (entry: Omit<CbmPackageEntry, 'id' | 'createdAt'>) => void;
  onRemoveEntry: (id: string) => void;
  onClearEntries: () => void;
  onCreateProductFromEntry?: (entry: CbmPackageEntry) => void;
}

export function CbmDraftView({
  entries,
  onAddEntry,
  onRemoveEntry,
  onClearEntries,
  onCreateProductFromEntry,
}: CbmDraftViewProps) {
  const [name, setName] = useState('');
  const [lengthRaw, setLengthRaw] = useState('');
  const [widthRaw, setWidthRaw] = useState('');
  const [heightRaw, setHeightRaw] = useState('');
  const [boxCountRaw, setBoxCountRaw] = useState('1');
  const [unitsPerBoxRaw, setUnitsPerBoxRaw] = useState('');
  const [error, setError] = useState<string | null>(null);

  const lengthCm = parseDecimalInput(lengthRaw);
  const widthCm = parseDecimalInput(widthRaw);
  const heightCm = parseDecimalInput(heightRaw);
  const boxCount = parseDecimalInput(boxCountRaw);
  const unitsPerBox = parseDecimalInput(unitsPerBoxRaw);

  const previewUnitCbm =
    lengthCm && widthCm && heightCm ? calculateUnitBoxCbm(lengthCm, widthCm, heightCm) : 0;
  const previewTotalCbm =
    previewUnitCbm > 0 && boxCount && boxCount > 0 ? previewUnitCbm * boxCount : 0;

  const totalCbm = sumEntriesCbm(entries);
  const totalBoxes = sumEntriesBoxes(entries);

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (!lengthCm || lengthCm <= 0 || !widthCm || widthCm <= 0 || !heightCm || heightCm <= 0) {
      setError('Укажите положительные габариты коробки: длину, ширину и высоту в сантиметрах.');
      return;
    }

    if (!boxCount || boxCount <= 0 || !Number.isInteger(boxCount)) {
      setError('Количество мест (коробок) должно быть целым положительным числом.');
      return;
    }

    if (unitsPerBoxRaw.trim() !== '' && (!unitsPerBox || unitsPerBox <= 0 || !Number.isInteger(unitsPerBox))) {
      setError('Количество штук в коробке должно быть целым положительным числом.');
      return;
    }

    const trimmedName = name.trim();
    onAddEntry({
      name: trimmedName || `Позиция ${entries.length + 1}`,
      lengthCm,
      widthCm,
      heightCm,
      boxCount,
      unitsPerBox: unitsPerBox && unitsPerBox > 0 ? unitsPerBox : null,
    });

    setName('');
    setLengthRaw('');
    setWidthRaw('');
    setHeightRaw('');
    setBoxCountRaw('1');
    setUnitsPerBoxRaw('');
  }

  return (
    <div className="space-y-4 sm:space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 sm:gap-4">
        <div className="space-y-1 sm:space-y-1.5">
          <h2 className="text-lg sm:text-2xl md:text-[26px] font-semibold tracking-tight text-[#F2F0EB]">
            Геометрический расчёт объёма (CBM)
          </h2>
          <p className="hidden sm:block text-sm text-[#929292]">
            Чистый расчёт объёма по габаритам упаковки: (Д × Ш × В) / 1 000 000 × кол-во мест.
          </p>
        </div>

        <div className="flex items-center gap-6 cc-card border-[#B89A62]/35 px-5 py-3.5 shrink-0">
          <div>
            <div className="text-xs text-[#929292]">Итого CBM</div>
            <div className="text-xl font-mono font-semibold tabular-nums text-[#B89A62]">
              {formatCbm(totalCbm)}
            </div>
          </div>
          <div className="h-9 w-px bg-[#27272B]" aria-hidden="true" />
          <div>
            <div className="text-xs text-[#929292]">Мест</div>
            <div className="text-xl font-mono font-semibold tabular-nums text-[#F2F0EB]">
              {totalBoxes}
            </div>
          </div>
        </div>
      </div>

      {/* Add Entry Form */}
      <form
        onSubmit={handleSubmit}
        className="cc-card p-4 sm:p-6 space-y-5"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-4">
          <div className="sm:col-span-2 lg:col-span-2">
            <label htmlFor="cbm-name" className="block text-xs font-medium text-[#B5B3AE] mb-1.5">
              Наименование / артикул
            </label>
            <input
              id="cbm-name"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Необязательно"
              className="cc-input"
            />
          </div>

          <div>
            <label htmlFor="cbm-length" className="block text-xs font-medium text-[#B5B3AE] mb-1.5">
              Длина (см)
            </label>
            <input
              id="cbm-length"
              type="text"
              inputMode="decimal"
              value={lengthRaw}
              onChange={(e) => setLengthRaw(e.target.value)}
              placeholder="0"
              className="cc-input font-mono tabular-nums"
            />
          </div>

          <div>
            <label htmlFor="cbm-width" className="block text-xs font-medium text-[#B5B3AE] mb-1.5">
              Ширина (см)
            </label>
            <input
              id="cbm-width"
              type="text"
              inputMode="decimal"
              value={widthRaw}
              onChange={(e) => setWidthRaw(e.target.value)}
              placeholder="0"
              className="cc-input font-mono tabular-nums"
            />
          </div>

          <div>
            <label htmlFor="cbm-height" className="block text-xs font-medium text-[#B5B3AE] mb-1.5">
              Высота (см)
            </label>
            <input
              id="cbm-height"
              type="text"
              inputMode="decimal"
              value={heightRaw}
              onChange={(e) => setHeightRaw(e.target.value)}
              placeholder="0"
              className="cc-input font-mono tabular-nums"
            />
          </div>

          <div className="grid grid-cols-2 gap-3 sm:col-span-2 lg:col-span-1">
            <div>
              <label htmlFor="cbm-boxes" className="block text-xs font-medium text-[#B5B3AE] mb-1.5">
                Мест
              </label>
              <input
                id="cbm-boxes"
                type="text"
                inputMode="numeric"
                value={boxCountRaw}
                onChange={(e) => setBoxCountRaw(e.target.value)}
                placeholder="1"
                className="cc-input px-2.5 font-mono tabular-nums"
              />
            </div>

            <div>
              <label htmlFor="cbm-units" className="block text-xs font-medium text-[#B5B3AE] mb-1.5">
                Шт/кор
              </label>
              <input
                id="cbm-units"
                type="text"
                inputMode="numeric"
                value={unitsPerBoxRaw}
                onChange={(e) => setUnitsPerBoxRaw(e.target.value)}
                placeholder="—"
                className="cc-input px-2.5 font-mono tabular-nums"
              />
            </div>
          </div>
        </div>

        {error && (
          <p role="alert" className="text-sm text-[#E08A8A] font-medium">
            {error}
          </p>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-3 border-t border-[#27272B]">
          <div className="flex flex-wrap items-center gap-x-6 gap-y-1 text-xs text-[#929292]">
            <span>
              1 место:{' '}
              <strong className="font-mono tabular-nums text-[#F2F0EB]">
                {previewUnitCbm > 0 ? formatCbm(previewUnitCbm) : '—'}
              </strong>
            </span>
            <span>
              Позиция итого:{' '}
              <strong className="font-mono tabular-nums text-[#B89A62]">
                {previewTotalCbm > 0 ? formatCbm(previewTotalCbm) : '—'}
              </strong>
            </span>
          </div>

          <button
            type="submit"
            className="cc-btn-primary w-full sm:w-auto"
          >
            <Plus className="w-4 h-4" />
            <span>Добавить в список</span>
          </button>
        </div>
      </form>

      {/* Entries List */}
      <section className="cc-card overflow-hidden">
        <div className="px-4 sm:px-6 py-4 border-b border-[#27272B] flex items-center justify-between gap-4">
          <h3 className="text-sm font-semibold text-[#F2F0EB]">
            Позиции черновика ({entries.length})
          </h3>
          {entries.length > 0 && (
            <button
              type="button"
              onClick={onClearEntries}
              className="cc-btn-danger-outline min-h-[40px] px-3 py-1.5 text-xs"
            >
              Очистить список
            </button>
          )}
        </div>

        {entries.length === 0 ? (
          <div className="px-6 py-14 text-center space-y-1.5">
            <p className="text-sm font-medium text-[#F2F0EB]">Список позиций пуст</p>
            <p className="text-xs text-[#929292] max-w-md mx-auto">
              Введите габариты коробки выше, чтобы рассчитать объём в CBM и сохранить позиции в локальном черновике.
            </p>
          </div>
        ) : (
          <>
            {/* Desktop Table */}
            <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[#27272B] bg-[#131315] text-xs font-medium text-[#929292]">
                    <th className="py-3.5 px-6">Позиция</th>
                    <th className="py-3.5 px-4">Габариты (см)</th>
                    <th className="py-3.5 px-4 text-right">Мест</th>
                    <th className="py-3.5 px-4 text-right">Единиц</th>
                    <th className="py-3.5 px-4 text-right">1 место</th>
                    <th className="py-3.5 px-4 text-right">Итого CBM</th>
                    <th className="py-3.5 px-6 text-right">Действие</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#27272B] text-sm">
                  {entries.map((entry) => {
                    const unitCbm = calculateUnitBoxCbm(entry.lengthCm, entry.widthCm, entry.heightCm);
                    const rowCbm = calculateEntryTotalCbm(entry);
                    const totalUnits = calculateEntryTotalUnits(entry);

                    return (
                      <tr key={entry.id} className="hover:bg-[#1E1E22] transition-colors">
                        <td className="py-3.5 px-6 font-medium text-[#F2F0EB]">{entry.name}</td>
                        <td className="py-3.5 px-4 font-mono tabular-nums text-[#B5B3AE]">
                          {entry.lengthCm} × {entry.widthCm} × {entry.heightCm}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono tabular-nums text-[#F2F0EB]">
                          {entry.boxCount}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono tabular-nums text-[#B5B3AE]">
                          {totalUnits !== null ? totalUnits : '—'}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono tabular-nums text-[#B5B3AE]">
                          {formatCbm(unitCbm)}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono font-semibold tabular-nums text-[#B89A62]">
                          {formatCbm(rowCbm)}
                        </td>
                        <td className="py-3.5 px-6 text-right">
                          <div className="inline-flex items-center justify-end gap-1.5">
                            {onCreateProductFromEntry && (
                              <button
                                type="button"
                                onClick={() => onCreateProductFromEntry(entry)}
                                title="Создать товар в справочнике с этими габаритами"
                                aria-label={`Создать товар из ${entry.name}`}
                                className="cc-btn-secondary min-h-[40px] px-3 py-1.5 text-xs"
                              >
                                <PackagePlus className="w-4 h-4 text-[#B89A62] shrink-0" />
                                <span>В товары</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => onRemoveEntry(entry.id)}
                              aria-label={`Удалить ${entry.name}`}
                              className="cc-icon-btn-danger min-h-[40px] min-w-[40px]"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Card Rows (Android-friendly) */}
            <div className="md:hidden divide-y divide-[#27272B]">
              {entries.map((entry) => {
                const rowCbm = calculateEntryTotalCbm(entry);
                const totalUnits = calculateEntryTotalUnits(entry);

                return (
                  <div key={entry.id} className="p-4 flex items-center justify-between gap-3">
                    <div className="min-w-0 space-y-1">
                      <div className="text-sm font-semibold text-[#F2F0EB] truncate">{entry.name}</div>
                      <div className="text-xs text-[#929292] font-mono tabular-nums">
                        {entry.lengthCm}×{entry.widthCm}×{entry.heightCm} см · {entry.boxCount} мест
                        {totalUnits !== null ? ` · ${totalUnits} шт` : ''}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-sm font-mono font-semibold tabular-nums text-[#B89A62] mr-1">
                        {formatCbm(rowCbm)}
                      </span>
                      {onCreateProductFromEntry && (
                        <button
                          type="button"
                          onClick={() => onCreateProductFromEntry(entry)}
                          aria-label={`Создать товар из ${entry.name}`}
                          title="Создать товар с этими габаритами"
                          className="cc-icon-btn text-[#B89A62]"
                        >
                          <PackagePlus className="w-4 h-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onRemoveEntry(entry.id)}
                        aria-label={`Удалить ${entry.name}`}
                        className="cc-icon-btn-danger"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
