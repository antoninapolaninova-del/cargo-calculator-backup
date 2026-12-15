import type ExcelJS from 'exceljs';
import {
  normalizeFullWidthChars,
  normalizeInvoiceCurrency,
  normalizeInvoiceDecimalString,
  parseDimensionsCmFromText,
  parseRawInvoiceExtraction,
} from '../core/invoiceImportSchema';
import type { CurrencyCode } from '../core/calculator';
import type {
  InvoiceDocumentType,
  InvoiceLanguageHint,
  RawExtractedCargoInfo,
  RawExtractedInvoiceExpense,
  RawExtractedInvoiceItem,
  RawInvoiceExtraction,
} from '../types/invoiceImport';
import { createClientEntityId } from '../utils/shipmentHelpers';

export type InvoiceColumnKey =
  | 'originalName'
  | 'translatedName'
  | 'sku'
  | 'boxesCount'
  | 'unitsPerBox'
  | 'totalQty'
  | 'unitPrice'
  | 'currency'
  | 'lineTotal'
  | 'dimensionsRaw'
  | 'boxLengthCm'
  | 'boxWidthCm'
  | 'boxHeightCm'
  | 'boxCbm'
  | 'totalCbm'
  | 'grossWeightKg'
  | 'netWeightKg'
  | 'supplierName'
  | 'categoryName'
  | 'notes';

export type ColumnMapping = Record<number, InvoiceColumnKey | 'ignore'>;

export const INVOICE_COLUMN_LABELS_RU: Record<InvoiceColumnKey | 'ignore', string> = {
  ignore: '— Пропустить —',
  originalName: 'Название товара',
  translatedName: 'Перевод названия',
  sku: 'Артикул (SKU)',
  boxesCount: 'Кол-во коробок',
  unitsPerBox: 'Штук в коробке',
  totalQty: 'Общее кол-во (шт)',
  unitPrice: 'Цена за ед.',
  currency: 'Валюта',
  lineTotal: 'Сумма строки',
  dimensionsRaw: 'Габариты коробки',
  boxLengthCm: 'Длина (см)',
  boxWidthCm: 'Ширина (см)',
  boxHeightCm: 'Высота (см)',
  boxCbm: 'CBM 1 коробки',
  totalCbm: 'Общий CBM',
  grossWeightKg: 'Вес брутто (кг)',
  netWeightKg: 'Вес нетто (кг)',
  supplierName: 'Поставщик',
  categoryName: 'Категория',
  notes: 'Примечание',
};

export interface ParsedSpreadsheetSheet {
  sheetIndex: number;
  sheetName: string;
  rows: string[][];
  detectedHeaderRowIndex: number;
  headers: string[];
  detectedMapping: ColumnMapping;
  nonEmptyRowsCount: number;
}

export interface LocalSpreadsheetParseResult {
  fileName: string;
  format: 'xlsx' | 'csv';
  sheets: ParsedSpreadsheetSheet[];
  activeSheetIndex: number;
  activeHeaderRowIndex: number;
  activeMapping: ColumnMapping;
  extraction: RawInvoiceExtraction;
}

interface HeaderRule {
  key: InvoiceColumnKey;
  exact: string[];
  contains: string[];
  priority: number;
}

const HEADER_RULES: HeaderRule[] = [
  {
    key: 'sku',
    exact: ['sku', 'code', 'model', 'art', 'артикул', '货号', '型号', '款号', '编码', '编号'],
    contains: [
      '货号',
      '产品编号',
      '商品编号',
      '款号',
      'sku',
      'item no',
      'item code',
      'part no',
      'model no',
      'article',
      'артикул',
      'код товара',
    ],
    priority: 100,
  },
  {
    key: 'translatedName',
    exact: ['перевод', 'название ru', 'english name', 'russian name'],
    contains: ['translated', 'перевод', '英文品名', '俄文品名'],
    priority: 95,
  },
  {
    key: 'originalName',
    exact: [
      '品名',
      '名称',
      '商品名称',
      '产品名称',
      '货物名称',
      '货品名称',
      'description',
      'product',
      'goods',
      'item',
      'name',
      'наименование',
      'название',
      'товар',
      'позиция',
    ],
    contains: [
      '品名',
      '商品名称',
      '产品名称',
      '货物名称',
      '货品名称',
      'description',
      'product name',
      'item name',
      'goods name',
      'commodity',
      'наименование',
      'название товара',
    ],
    priority: 90,
  },
  {
    key: 'unitsPerBox',
    exact: ['装箱数', '装率', '装箱率', '每箱', 'pcs/ctn', 'qty/ctn', 'units/box', 'шт/кор'],
    contains: [
      '装箱数',
      '每箱数量',
      '每箱',
      '装率',
      'pcs/ctn',
      'qty/ctn',
      'pcs/box',
      'units/box',
      'qty per carton',
      'pcs per carton',
      'в коробке',
      'шт/кор',
      'штук в коробке',
      'влож',
    ],
    priority: 96,
  },
  {
    key: 'boxesCount',
    exact: ['箱数', '件数', 'ctns', 'ctn', 'cartons', 'boxes', 'pkgs', 'коробок', 'мест'],
    contains: [
      '箱数',
      '纸箱数',
      '总箱数',
      '件数',
      'carton',
      'ctns',
      'boxes',
      'packages',
      'pkgs',
      'короб',
      'кол-во мест',
      'ящик',
    ],
    priority: 92,
  },
  {
    key: 'totalQty',
    exact: ['数量', '总数', '总数量', 'qty', 'quantity', 'pcs', 'units', 'кол-во', 'количество', 'шт'],
    contains: [
      '总数量',
      '订货数量',
      '采购数量',
      '数量',
      'total qty',
      'total pcs',
      'quantity',
      'qty',
      'всего шт',
      'итого шт',
      'количество',
      'кол-во',
    ],
    priority: 85,
  },
  {
    key: 'unitPrice',
    exact: ['单价', '价格', 'price', 'unit price', 'u/price', 'цена'],
    contains: [
      '单价',
      '采购单价',
      '含税单价',
      'unit price',
      'u/price',
      'u.p',
      'price/pc',
      'цена за',
      'цена ед',
      'закуп',
      'price',
    ],
    priority: 93,
  },
  {
    key: 'currency',
    exact: ['币种', '货币', 'currency', 'curr', 'валюта'],
    contains: ['币种', '货币', 'currency', 'валюта'],
    priority: 94,
  },
  {
    key: 'lineTotal',
    exact: ['金额', '总价', '小计', '总金额', 'amount', 'total', 'subtotal', 'сумма', 'итого'],
    contains: [
      '金额',
      '总价',
      '合计金额',
      '总金额',
      '小计',
      'total amount',
      'total price',
      'line total',
      'amount',
      'subtotal',
      'сумма',
      'стоимость',
    ],
    priority: 88,
  },
  {
    key: 'boxCbm',
    exact: ['单箱体积', '箱体积', '单箱方数', 'cbm/ctn', 'box cbm', 'unit cbm'],
    contains: [
      '单箱体积',
      '单箱方数',
      '单箱cbm',
      '箱体积',
      'cbm/ctn',
      'cbm/box',
      'box cbm',
      'unit cbm',
      'объем кор',
      'объём кор',
      'cbm 1',
    ],
    priority: 98,
  },
  {
    key: 'totalCbm',
    exact: ['体积', '总体积', '方数', '总方数', 'cbm', 'vol', 'volume', 'm3', 'м3', 'объем', 'объём'],
    contains: [
      '总体积',
      '总方数',
      '体积',
      '方数',
      'total cbm',
      'cbm',
      'volume',
      'объем',
      'объём',
      'куб',
      'm³',
      'м³',
    ],
    priority: 91,
  },
  {
    key: 'dimensionsRaw',
    exact: ['外箱尺寸', '箱规', '尺寸', '规格尺寸', 'size', 'dims', 'dimensions', 'meas', 'габариты'],
    contains: [
      '外箱尺寸',
      '箱规',
      '包装尺寸',
      '规格尺寸',
      '尺寸',
      'carton size',
      'ctn size',
      'dimension',
      'measurement',
      'габарит',
      'размер кор',
      'д*ш*в',
      'l*w*h',
      'l×w×h',
    ],
    priority: 95,
  },
  {
    key: 'boxLengthCm',
    exact: ['长', '长度', 'length', 'l', 'длина'],
    contains: ['长度', 'length', 'l(cm)', 'l (cm)', 'длина'],
    priority: 84,
  },
  {
    key: 'boxWidthCm',
    exact: ['宽', '宽度', 'width', 'w', 'ширина'],
    contains: ['宽度', 'width', 'w(cm)', 'w (cm)', 'ширина'],
    priority: 84,
  },
  {
    key: 'boxHeightCm',
    exact: ['高', '高度', 'height', 'h', 'высота'],
    contains: ['高度', 'height', 'h(cm)', 'h (cm)', 'высота'],
    priority: 84,
  },
  {
    key: 'netWeightKg',
    exact: ['净重', '总净重', 'nw', 'n.w', 'n.w.', 'net weight', 'нетто'],
    contains: ['净重', 'net weight', 'n.w', 'нетто'],
    priority: 94,
  },
  {
    key: 'grossWeightKg',
    exact: ['毛重', '总毛重', '重量', '总重', 'gw', 'g.w', 'g.w.', 'weight', 'kg', 'вес', 'брутто'],
    contains: ['毛重', '总重', '重量', 'gross weight', 'g.w', 'total weight', 'weight', 'брутто', 'вес', 'масса'],
    priority: 90,
  },
  {
    key: 'supplierName',
    exact: ['供应商', '厂家', '工厂', 'supplier', 'vendor', 'factory', 'поставщик'],
    contains: ['供应商', '供货商', '厂家', 'supplier', 'vendor', 'factory', 'поставщик', 'фабрика'],
    priority: 86,
  },
  {
    key: 'categoryName',
    exact: ['类别', '分类', '品类', 'category', 'категория'],
    contains: ['类别', '分类', '品类', 'category', 'категория', 'группа'],
    priority: 82,
  },
  {
    key: 'notes',
    exact: ['备注', '说明', 'remark', 'remarks', 'note', 'notes', 'примечание'],
    contains: ['备注', '说明', 'remark', 'note', 'примечан', 'коммент'],
    priority: 75,
  },
];

const EXPENSE_KEYWORD_RE =
  /(运费|物流费|快递费|打木架|木架|木箱|包装费|纸箱费|保险|保费|报关|清关|仓储|装卸|送货费|短途|freight|shipping|delivery|wooden|crate|packing|insurance|customs|handling|warehouse|storage|fee|доставка|фрахт|обреш[её]тк|упаковк|страховк|тамож|склад|погруз)/i;

const SUMMARY_KEYWORD_RE =
  /^(合计|总计|总金额|小计|汇总|total|grand\s*total|sub\s*total|sum|итого|всего|к\s*оплате)(?:\s|$|[:：])/i;

const CARGO_DOC_KEYWORD_RE =
  /(物流|货运|空运|陆运|海运|运费单|托运单|货代|对账单|cargo|freight|waybill|logistics|airway|forwarder|shipping\s+bill|карго|фрахт|транспортная\s+накладная|доставка\s+из\s+китая)/i;

function parsePositiveIntFromCell(raw: string | null | undefined): number | null {
  const dec = normalizeInvoiceDecimalString(raw);
  if (!dec) return null;
  const num = Number(dec);
  if (!Number.isInteger(num) || num <= 0) return null;
  return num;
}

function normalizeHeaderCell(raw: string): string {
  return normalizeFullWidthChars(raw)
    .toLowerCase()
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function matchHeaderColumn(headerText: string): { key: InvoiceColumnKey; score: number } | null {
  const norm = normalizeHeaderCell(headerText);
  if (!norm) {
    return null;
  }
  // Убираем скобки с единицами вроде "(RMB)", "(USD)", "(kg)" для точного сравнения
  const strippedUnits = norm.replace(/\([^)]*\)/g, '').replace(/\[[^\]]*\]/g, '').trim();

  let best: { key: InvoiceColumnKey; score: number } | null = null;
  for (const rule of HEADER_RULES) {
    if (rule.exact.includes(norm) || (strippedUnits && rule.exact.includes(strippedUnits))) {
      const score = rule.priority + 50;
      if (!best || score > best.score) {
        best = { key: rule.key, score };
      }
      continue;
    }
    for (const token of rule.contains) {
      if (norm.includes(token)) {
        const score = rule.priority;
        if (!best || score > best.score) {
          best = { key: rule.key, score };
        }
        break;
      }
    }
  }
  return best;
}

function detectMappingForRow(row: string[]): { mapping: ColumnMapping; matchedCount: number; score: number } {
  const mapping: ColumnMapping = {};
  const usedKeys = new Set<InvoiceColumnKey>();
  let totalScore = 0;

  // Сначала сортируем кандидатов по уверенности, чтобы более специфичные заголовки (например, "单箱体积" vs "体积") не перебивались
  const candidates: Array<{ colIndex: number; key: InvoiceColumnKey; score: number }> = [];
  for (let col = 0; col < row.length; col++) {
    const match = matchHeaderColumn(row[col] ?? '');
    if (match) {
      candidates.push({ colIndex: col, key: match.key, score: match.score });
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.colIndex - b.colIndex);

  for (const cand of candidates) {
    if (usedKeys.has(cand.key)) {
      continue;
    }
    usedKeys.add(cand.key);
    mapping[cand.colIndex] = cand.key;
    totalScore += cand.score;
  }

  for (let col = 0; col < row.length; col++) {
    if (!(col in mapping)) {
      mapping[col] = 'ignore';
    }
  }

  return { mapping, matchedCount: usedKeys.size, score: totalScore };
}

function detectHeaderRowIndex(rows: string[][]): {
  headerRowIndex: number;
  mapping: ColumnMapping;
} {
  const scanLimit = Math.min(rows.length, 25);
  let bestIndex = 0;
  let bestScore = -1;
  let bestMatched = 0;
  let bestMapping: ColumnMapping = {};

  for (let r = 0; r < scanLimit; r++) {
    const row = rows[r];
    if (!row || row.every((cell) => !cell.trim())) {
      continue;
    }
    const res = detectMappingForRow(row);
    // Строка заголовков должна содержать текстовые подписи, а не только числа
    const numericCells = row.filter((c) => /^\s*[\d.,¥$￥€-]+\s*$/.test(c.trim())).length;
    const nonEmptyCells = row.filter((c) => c.trim().length > 0).length;
    if (nonEmptyCells > 0 && numericCells / nonEmptyCells > 0.65) {
      continue;
    }

    if (
      res.matchedCount > bestMatched ||
      (res.matchedCount === bestMatched && res.score > bestScore)
    ) {
      bestMatched = res.matchedCount;
      bestScore = res.score;
      bestIndex = r;
      bestMapping = res.mapping;
    }
  }

  if (bestMatched === 0 && rows.length > 0) {
    const firstNonEmpty = rows.findIndex((r) => r.some((c) => c.trim().length > 0));
    bestIndex = firstNonEmpty >= 0 ? firstNonEmpty : 0;
    bestMapping = detectMappingForRow(rows[bestIndex] ?? []).mapping;
  }

  return { headerRowIndex: bestIndex, mapping: bestMapping };
}

function extractCurrencyFromHeaderOrText(text: string): CurrencyCode | null {
  if (!text) return null;
  const norm = normalizeFullWidthChars(text);
  if (/(人民币|RMB|CNY|¥|￥|元)/i.test(norm)) return 'CNY';
  if (/(美金|美元|USD|US\$|\$)/i.test(norm)) return 'USD';
  if (/(UZS|сум|сўм|so'm|som)/i.test(norm)) return 'UZS';
  return null;
}

function extractIsoDate(text: string): string | null {
  const norm = normalizeFullWidthChars(text);
  const iso = norm.match(/\b(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})\b/);
  if (iso) {
    const y = iso[1];
    const m = iso[2].padStart(2, '0');
    const d = iso[3].padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  const dmy = norm.match(/\b(\d{1,2})[./-](\d{1,2})[./-](20\d{2})\b/);
  if (dmy) {
    const d = dmy[1].padStart(2, '0');
    const m = dmy[2].padStart(2, '0');
    const y = dmy[3];
    return `${y}-${m}-${d}`;
  }
  return null;
}

function detectDocumentLanguage(rows: string[][]): InvoiceLanguageHint {
  let cjk = 0;
  let latin = 0;
  const limit = Math.min(rows.length, 60);
  for (let i = 0; i < limit; i++) {
    const line = rows[i].join(' ');
    const cjkMatches = line.match(/[\u4E00-\u9FFF]/g);
    const latinMatches = line.match(/[A-Za-z]/g);
    cjk += cjkMatches ? cjkMatches.length : 0;
    latin += latinMatches ? latinMatches.length : 0;
  }
  if (cjk >= 4 && latin >= 12) return 'mixed';
  if (cjk >= 4) return 'zh';
  if (latin >= 8) return 'en';
  return 'unknown';
}

function extractLastDecimalFromCells(cells: string[]): { value: string; rawCurrency: string | null } | null {
  for (let i = cells.length - 1; i >= 0; i--) {
    const cell = cells[i]?.trim();
    if (!cell) continue;
    const dec = normalizeInvoiceDecimalString(cell);
    if (dec !== null) {
      return { value: dec, rawCurrency: cell };
    }
  }
  return null;
}

function cellValueToString(val: ExcelJS.CellValue): string {
  if (val === null || val === undefined) {
    return '';
  }
  if (typeof val === 'string') {
    return val.trim();
  }
  if (typeof val === 'number') {
    return Number.isFinite(val) ? String(val) : '';
  }
  if (typeof val === 'boolean') {
    return val ? 'TRUE' : 'FALSE';
  }
  if (val instanceof Date) {
    return Number.isNaN(val.getTime()) ? '' : val.toISOString().slice(0, 10);
  }
  if (typeof val === 'object') {
    if ('result' in val && val.result !== undefined && val.result !== null) {
      return cellValueToString(val.result as ExcelJS.CellValue);
    }
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((part) => part.text ?? '').join('').trim();
    }
    if ('text' in val && typeof val.text === 'string') {
      return val.text.trim();
    }
    if ('hyperlink' in val && typeof val.hyperlink === 'string') {
      return val.hyperlink.trim();
    }
  }
  return String(val).trim();
}

function detectCsvDelimiter(text: string): string {
  const sampleLines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 10);
  if (sampleLines.length === 0) return ',';

  const delimiters = [',', ';', '\t'];
  let bestDelim = ',';
  let bestScore = -1;

  for (const delim of delimiters) {
    let total = 0;
    for (const line of sampleLines) {
      let inQuotes = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          inQuotes = !inQuotes;
        } else if (!inQuotes && ch === delim) {
          total += 1;
        }
      }
    }
    if (total > bestScore) {
      bestScore = total;
      bestDelim = delim;
    }
  }
  return bestScore > 0 ? bestDelim : ',';
}

/**
 * RFC 4180 CSV-парсер с поддержкой UTF-8 BOM, автоопределением разделителя (, ; \t)
 * и многострочных значений в кавычках.
 */
export function parseCsvRows(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, '');
  if (!text.trim()) {
    return [];
  }
  const delimiter = detectCsvDelimiter(text);
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentCell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentCell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentCell.trim());
      currentCell = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') {
        i += 1;
      }
      currentRow.push(currentCell.trim());
      rows.push(currentRow);
      currentRow = [];
      currentCell = '';
    } else if (ch === '\n') {
      currentRow.push(currentCell.trim());
      rows.push(currentRow);
      currentRow = [];
      currentCell = '';
    } else {
      currentCell += ch;
    }
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell.trim());
    rows.push(currentRow);
  }

  return rows.filter((r) => r.some((cell) => cell.length > 0));
}

function buildParsedSheet(sheetIndex: number, sheetName: string, rawRows: string[][]): ParsedSpreadsheetSheet {
  // Нормализуем ширину строк
  const maxCols = rawRows.reduce((max, r) => Math.max(max, r.length), 0);
  const rows = rawRows
    .map((r) => {
      const padded = new Array<string>(maxCols);
      for (let c = 0; c < maxCols; c++) {
        padded[c] = (r[c] ?? '').trim();
      }
      return padded;
    })
    .filter((r) => r.some((c) => c.length > 0));

  const { headerRowIndex, mapping } = detectHeaderRowIndex(rows);
  const headers = (rows[headerRowIndex] ?? []).map((h, idx) => h || `Колонка ${idx + 1}`);

  return {
    sheetIndex,
    sheetName,
    rows,
    detectedHeaderRowIndex: headerRowIndex,
    headers,
    detectedMapping: mapping,
    nonEmptyRowsCount: rows.length,
  };
}

function extractKeyValueFromMetadataLines(rows: string[][], headerRowIndex: number): {
  documentNumber: string | null;
  documentDate: string | null;
  supplierName: string | null;
  carrierName: string | null;
  trackingCode: string | null;
  defaultCurrency: CurrencyCode | null;
  rawDefaultCurrencyText: string | null;
  cargoRatePerCbm: string | null;
  cargoRatePerKg: string | null;
  cargoTotalCbm: string | null;
  cargoTotalWeightKg: string | null;
  cargoTotalBoxes: number | null;
  cargoDeclaredFreightTotal: string | null;
  hasCargoKeywords: boolean;
} {
  let documentNumber: string | null = null;
  let documentDate: string | null = null;
  let supplierName: string | null = null;
  let carrierName: string | null = null;
  let trackingCode: string | null = null;
  let defaultCurrency: CurrencyCode | null = null;
  let rawDefaultCurrencyText: string | null = null;
  let cargoRatePerCbm: string | null = null;
  let cargoRatePerKg: string | null = null;
  let cargoTotalCbm: string | null = null;
  let cargoTotalWeightKg: string | null = null;
  let cargoTotalBoxes: number | null = null;
  let cargoDeclaredFreightTotal: string | null = null;
  let hasCargoKeywords = false;

  const metaRows = rows.slice(0, Math.max(0, headerRowIndex));
  for (const row of metaRows) {
    const nonEmpty = row.filter(Boolean);
    if (nonEmpty.length === 0) continue;
    const joined = nonEmpty.join(' ');
    const normJoined = normalizeFullWidthChars(joined);

    if (CARGO_DOC_KEYWORD_RE.test(normJoined)) {
      hasCargoKeywords = true;
    }

    if (!documentDate) {
      documentDate = extractIsoDate(normJoined);
    }

    if (!defaultCurrency) {
      const curr = extractCurrencyFromHeaderOrText(normJoined);
      if (curr) {
        defaultCurrency = curr;
        rawDefaultCurrencyText = normJoined;
      }
    }

    // Номер инвойса
    if (!documentNumber) {
      const m = normJoined.match(
        /(?:invoice\s*(?:no|#|number)|inv\.?\s*no|发票号|单号|订单号|инвойс\s*№?|номер\s*инвойса)\s*[:：#]?\s*([A-Za-z0-9/_-]{3,40})/i
      );
      if (m?.[1]) {
        documentNumber = m[1].trim();
      }
    }

    // Трек-код карго
    if (!trackingCode) {
      const m = normJoined.match(
        /(?:tracking\s*(?:no|code|#)?|waybill\s*(?:no|#)?|运单号|物流单号|трек(?:-код)?|накладная\s*№?)\s*[:：#]?\s*([A-Za-z0-9/_-]{3,40})/i
      );
      if (m?.[1]) {
        trackingCode = m[1].trim();
      }
    }

    // Поставщик / Карго-перевозчик
    for (let i = 0; i < nonEmpty.length; i++) {
      const cell = normalizeFullWidthChars(nonEmpty[i]);
      const nextVal = nonEmpty[i + 1]?.trim() ?? '';

      if (!supplierName && /^(?:supplier|vendor|seller|from|exporter|供应商|供货商|厂家|卖方|поставщик)\s*[:：]?\s*(.*)$/i.test(cell)) {
        const m = cell.match(/^(?:supplier|vendor|seller|from|exporter|供应商|供货商|厂家|卖方|поставщик)\s*[:：]?\s*(.*)$/i);
        const val = (m?.[1] || nextVal).trim();
        if (val) supplierName = val;
      }

      if (!carrierName && /^(?:carrier|cargo|forwarder|logistics|承运商|物流公司|货代|карго|перевозчик)\s*[:：]?\s*(.*)$/i.test(cell)) {
        const m = cell.match(/^(?:carrier|cargo|forwarder|logistics|承运商|物流公司|货代|карго|перевозчик)\s*[:：]?\s*(.*)$/i);
        const val = (m?.[1] || nextVal).trim();
        if (val) carrierName = val;
      }

      // Явные карго-ставки в шапке (например: "Rate: 140 USD/CBM", "单价: 140$/方", "3.5 USD/kg")
      if (!cargoRatePerCbm && /(?:\/cbm|\/m3|\/м3|\/方|per\s*cbm|usd\/cbm|за\s*куб)/i.test(cell)) {
        const dec = normalizeInvoiceDecimalString(cell) ?? normalizeInvoiceDecimalString(nextVal);
        if (dec) cargoRatePerCbm = dec;
      }
      if (!cargoRatePerKg && /(?:\/kg|\/кг|\/公斤|per\s*kg|usd\/kg|за\s*кг)/i.test(cell)) {
        const dec = normalizeInvoiceDecimalString(cell) ?? normalizeInvoiceDecimalString(nextVal);
        if (dec) cargoRatePerKg = dec;
      }
      if (!cargoTotalCbm && /(?:total\s*cbm|总体积|总方数|общий\s*объ[её]м|объ[её]м\s*cbm)/i.test(cell)) {
        const dec = normalizeInvoiceDecimalString(nextVal) ?? normalizeInvoiceDecimalString(cell);
        if (dec) cargoTotalCbm = dec;
      }
      if (!cargoTotalWeightKg && /(?:total\s*weight|总毛重|总重量|общий\s*вес|вес\s*брутто)/i.test(cell)) {
        const dec = normalizeInvoiceDecimalString(nextVal) ?? normalizeInvoiceDecimalString(cell);
        if (dec) cargoTotalWeightKg = dec;
      }
      if (!cargoTotalBoxes && /(?:total\s*(?:ctns|boxes|pkgs)|总箱数|总件数|всего\s*(?:коробок|мест))/i.test(cell)) {
        const cnt = parsePositiveIntFromCell(nextVal) ?? parsePositiveIntFromCell(cell);
        if (cnt) cargoTotalBoxes = cnt;
      }
      if (!cargoDeclaredFreightTotal && /(?:freight\s*total|shipping\s*total|总运费|运费合计|итого\s*доставка|итого\s*фрахт)/i.test(cell)) {
        const dec = normalizeInvoiceDecimalString(nextVal) ?? normalizeInvoiceDecimalString(cell);
        if (dec) cargoDeclaredFreightTotal = dec;
      }
    }
  }

  // Если поставщик не найден по метке, пробуем первую строку-заголовок компании (Co., Ltd / 有限公司 / ООО)
  if (!supplierName && !carrierName && metaRows.length > 0) {
    for (const row of metaRows.slice(0, 3)) {
      const candidate = row.find((c) => /(co\.?,?\s*ltd|limited|trading|factory|有限公司|商行|贸易|ооо|ип)/i.test(c));
      if (candidate) {
        if (CARGO_DOC_KEYWORD_RE.test(candidate)) {
          carrierName = candidate.trim();
        } else {
          supplierName = candidate.trim();
        }
        break;
      }
    }
  }

  return {
    documentNumber,
    documentDate,
    supplierName,
    carrierName,
    trackingCode,
    defaultCurrency,
    rawDefaultCurrencyText,
    cargoRatePerCbm,
    cargoRatePerKg,
    cargoTotalCbm,
    cargoTotalWeightKg,
    cargoTotalBoxes,
    cargoDeclaredFreightTotal,
    hasCargoKeywords,
  };
}

/**
 * Извлекает RawInvoiceExtraction из уже разобранного листа таблицы с учётом выбранного
 * headerRowIndex и (возможно изменённого вручную) columnMapping.
 */
export function extractInvoiceFromSheet(params: {
  fileName: string;
  format: 'xlsx' | 'csv';
  sheet: ParsedSpreadsheetSheet;
  headerRowIndex?: number;
  columnMapping?: ColumnMapping;
  sessionId?: string;
}): RawInvoiceExtraction {
  const headerRowIndex = params.headerRowIndex ?? params.sheet.detectedHeaderRowIndex;
  const mapping = params.columnMapping ?? params.sheet.detectedMapping;
  const rows = params.sheet.rows;
  const headerRow = rows[headerRowIndex] ?? [];

  const meta = extractKeyValueFromMetadataLines(rows, headerRowIndex);

  // Определяем валюту из заголовков цены/суммы, если в шапке не найдена
  let defaultCurrency: CurrencyCode | null = meta.defaultCurrency;
  let rawDefaultCurrencyText: string | null = meta.rawDefaultCurrencyText;
  for (const [colIdxStr, key] of Object.entries(mapping)) {
    if (key === 'unitPrice' || key === 'lineTotal') {
      const hText = headerRow[Number(colIdxStr)] ?? '';
      const hCurr = extractCurrencyFromHeaderOrText(hText);
      if (hCurr && !defaultCurrency) {
        defaultCurrency = hCurr;
        rawDefaultCurrencyText = hText;
      }
    }
  }

  // Индекс колонок по ключам
  const colByKey = new Map<InvoiceColumnKey, number>();
  for (const [colStr, key] of Object.entries(mapping)) {
    if (key !== 'ignore' && !colByKey.has(key)) {
      colByKey.set(key, Number(colStr));
    }
  }

  const getCell = (row: string[], key: InvoiceColumnKey): string => {
    const col = colByKey.get(key);
    if (col === undefined) return '';
    return (row[col] ?? '').trim();
  };

  const items: RawExtractedInvoiceItem[] = [];
  const expenses: RawExtractedInvoiceExpense[] = [];
  let declaredGrandTotal: string | null = null;
  let footerTotalCbm: string | null = meta.cargoTotalCbm;
  let footerTotalWeightKg: string | null = meta.cargoTotalWeightKg;
  let footerTotalBoxes: number | null = meta.cargoTotalBoxes;
  let detectedCargoRatePerCbm: string | null = meta.cargoRatePerCbm;
  let detectedCargoRatePerKg: string | null = meta.cargoRatePerKg;
  let detectedCargoFreightTotal: string | null = meta.cargoDeclaredFreightTotal;
  let detectedCargoCurrency: CurrencyCode | null = defaultCurrency;

  // Проверяем, является ли колонка цены в заголовке карго-ставкой ($/CBM или $/kg)
  const priceHeader = colByKey.has('unitPrice') ? headerRow[colByKey.get('unitPrice')!] ?? '' : '';
  const priceHeaderIsPerCbm = /(\/cbm|\/m3|\/м3|\/方|per\s*cbm|за\s*куб)/i.test(priceHeader);
  const priceHeaderIsPerKg = /(\/kg|\/кг|\/公斤|per\s*kg|за\s*кг)/i.test(priceHeader);

  const dataRows = rows.slice(headerRowIndex + 1);
  let sawSummaryRow = false;

  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i];
    const nonEmptyCells = row.filter(Boolean);
    if (nonEmptyCells.length === 0) continue;

    const firstNonEmpty = nonEmptyCells[0];
    const rowText = nonEmptyCells.join(' ');
    const nameCell = getCell(row, 'originalName');
    const skuCell = getCell(row, 'sku');
    const candidateLabel = nameCell || firstNonEmpty;

    // 1. Проверка на итоговую строку (Total / 合计 / Итого)
    if (SUMMARY_KEYWORD_RE.test(normalizeFullWidthChars(candidateLabel)) || SUMMARY_KEYWORD_RE.test(normalizeFullWidthChars(firstNonEmpty))) {
      sawSummaryRow = true;
      const totalCell = getCell(row, 'lineTotal');
      const totalFromCol = normalizeInvoiceDecimalString(totalCell);
      if (totalFromCol !== null) {
        declaredGrandTotal = totalFromCol;
        if (!defaultCurrency) {
          const c = extractCurrencyFromHeaderOrText(totalCell);
          if (c) defaultCurrency = c;
        }
      } else {
        const lastNum = extractLastDecimalFromCells(nonEmptyCells);
        if (lastNum) {
          declaredGrandTotal = lastNum.value;
        }
      }

      const sumCbm = normalizeInvoiceDecimalString(getCell(row, 'totalCbm'));
      if (sumCbm) footerTotalCbm = sumCbm;
      const sumWeight = normalizeInvoiceDecimalString(getCell(row, 'grossWeightKg'));
      if (sumWeight) footerTotalWeightKg = sumWeight;
      const sumBoxes = parsePositiveIntFromCell(getCell(row, 'boxesCount'));
      if (sumBoxes) footerTotalBoxes = sumBoxes;
      continue;
    }

    // 2. Проверка на строку доп. расхода (фрахт/обрешётка/упаковка/страховка)
    const boxesRaw = getCell(row, 'boxesCount');
    const unitsPerBoxRaw = getCell(row, 'unitsPerBox');
    const totalQtyRaw = getCell(row, 'totalQty');
    const unitPriceRaw = getCell(row, 'unitPrice');
    const lineTotalRaw = getCell(row, 'lineTotal');
    const totalCbmRaw = getCell(row, 'totalCbm');
    const boxCbmRaw = getCell(row, 'boxCbm');
    const grossWeightRaw = getCell(row, 'grossWeightKg');

    const hasQtyCols = Boolean(
      parsePositiveIntFromCell(boxesRaw) ||
        parsePositiveIntFromCell(unitsPerBoxRaw) ||
        parsePositiveIntFromCell(totalQtyRaw)
    );

    const isExpenseRow =
      EXPENSE_KEYWORD_RE.test(candidateLabel) &&
      (!skuCell && (!hasQtyCols || sawSummaryRow));

    if (isExpenseRow) {
      const amountDec =
        normalizeInvoiceDecimalString(lineTotalRaw) ??
        normalizeInvoiceDecimalString(unitPriceRaw) ??
        extractLastDecimalFromCells(nonEmptyCells)?.value ??
        null;
      const expCurrencyInfo = normalizeInvoiceCurrency(
        null,
        getCell(row, 'currency') || lineTotalRaw || unitPriceRaw || rowText
      );
      if (amountDec !== null) {
        expenses.push({
          id: createClientEntityId(),
          title: candidateLabel,
          amount: amountDec,
          currency: expCurrencyInfo.currency ?? defaultCurrency,
          rawCurrencyText: getCell(row, 'currency') || lineTotalRaw || unitPriceRaw || null,
          sourcePage: params.sheet.sheetIndex + 1,
          confidence: 0.92,
        });
      }
      continue;
    }

    // 3. Проверка на карго-строку (когда это карго-накладная по CBM/весу без товарных позиций)
    const isCargoStyleRow =
      (meta.hasCargoKeywords || priceHeaderIsPerCbm || priceHeaderIsPerKg) &&
      !skuCell &&
      !unitsPerBoxRaw &&
      (Boolean(normalizeInvoiceDecimalString(totalCbmRaw)) ||
        Boolean(normalizeInvoiceDecimalString(grossWeightRaw))) &&
      Boolean(normalizeInvoiceDecimalString(unitPriceRaw) || normalizeInvoiceDecimalString(lineTotalRaw));

    if (isCargoStyleRow && (priceHeaderIsPerCbm || priceHeaderIsPerKg || !nameCell || CARGO_DOC_KEYWORD_RE.test(rowText))) {
      const cbm = normalizeInvoiceDecimalString(totalCbmRaw);
      const wt = normalizeInvoiceDecimalString(grossWeightRaw);
      const rate = normalizeInvoiceDecimalString(unitPriceRaw);
      const total = normalizeInvoiceDecimalString(lineTotalRaw);
      const boxes = parsePositiveIntFromCell(boxesRaw);
      const curr =
        normalizeInvoiceCurrency(null, getCell(row, 'currency') || unitPriceRaw || lineTotalRaw)
          .currency ?? defaultCurrency;

      if (cbm) footerTotalCbm = cbm;
      if (wt) footerTotalWeightKg = wt;
      if (boxes) footerTotalBoxes = boxes;
      if (curr) detectedCargoCurrency = curr;
      if (rate) {
        if (priceHeaderIsPerKg || (!cbm && wt)) {
          detectedCargoRatePerKg = rate;
        } else {
          detectedCargoRatePerCbm = rate;
        }
      }
      if (total) {
        detectedCargoFreightTotal = total;
      }
      continue;
    }

    // 4. Обычная товарная позиция
    const hasMeaningfulItemData = Boolean(
      nameCell ||
        skuCell ||
        normalizeInvoiceDecimalString(unitPriceRaw) ||
        normalizeInvoiceDecimalString(lineTotalRaw)
    );
    if (!hasMeaningfulItemData) {
      continue;
    }

    // Пропускаем подвальные строки реквизитов / подписей после Итого
    if (sawSummaryRow && !normalizeInvoiceDecimalString(unitPriceRaw) && !normalizeInvoiceDecimalString(lineTotalRaw)) {
      continue;
    }

    const currencyCell = getCell(row, 'currency');
    const currencyRawText = currencyCell || unitPriceRaw || lineTotalRaw || null;
    const itemCurrInfo = normalizeInvoiceCurrency(null, currencyRawText);
    const dimsRaw = getCell(row, 'dimensionsRaw') || null;
    const parsedDims = dimsRaw ? parseDimensionsCmFromText(dimsRaw) : null;

    const lenNum = normalizeInvoiceDecimalString(getCell(row, 'boxLengthCm'));
    const widNum = normalizeInvoiceDecimalString(getCell(row, 'boxWidthCm'));
    const heiNum = normalizeInvoiceDecimalString(getCell(row, 'boxHeightCm'));

    const item: RawExtractedInvoiceItem = {
      id: createClientEntityId(),
      sourcePage: params.sheet.sheetIndex + 1,
      originalName: nameCell || skuCell || `Позиция ${items.length + 1}`,
      translatedName: getCell(row, 'translatedName') || null,
      sku: skuCell || null,
      supplierName: getCell(row, 'supplierName') || null,
      categoryName: getCell(row, 'categoryName') || null,
      boxesCount: parsePositiveIntFromCell(boxesRaw),
      unitsPerBox: parsePositiveIntFromCell(unitsPerBoxRaw),
      totalQty: parsePositiveIntFromCell(totalQtyRaw),
      unitPrice: normalizeInvoiceDecimalString(unitPriceRaw),
      currency: itemCurrInfo.currency ?? defaultCurrency,
      rawCurrencyText: itemCurrInfo.currency ? null : currencyRawText,
      lineTotal: normalizeInvoiceDecimalString(lineTotalRaw),
      dimensionsRaw: dimsRaw,
      boxLengthCm: lenNum ? Number(lenNum) : parsedDims?.lengthCm ?? null,
      boxWidthCm: widNum ? Number(widNum) : parsedDims?.widthCm ?? null,
      boxHeightCm: heiNum ? Number(heiNum) : parsedDims?.heightCm ?? null,
      boxCbm: normalizeInvoiceDecimalString(boxCbmRaw),
      totalCbm: normalizeInvoiceDecimalString(totalCbmRaw),
      grossWeightKg: normalizeInvoiceDecimalString(grossWeightRaw),
      netWeightKg: normalizeInvoiceDecimalString(getCell(row, 'netWeightKg')),
      notes: getCell(row, 'notes') || null,
      confidence: 0.98,
    };

    items.push(item);
  }

  // Формируем карго-секцию, если найдены карго-данные
  const hasCargoData = Boolean(
    detectedCargoRatePerCbm ||
      detectedCargoRatePerKg ||
      detectedCargoFreightTotal ||
      (meta.hasCargoKeywords && (footerTotalCbm || footerTotalWeightKg))
  );

  const cargo: RawExtractedCargoInfo | null = hasCargoData
    ? {
        carrierName: meta.carrierName ?? meta.supplierName ?? null,
        trackingCode: meta.trackingCode ?? meta.documentNumber ?? null,
        totalBoxes: footerTotalBoxes,
        totalCbm: footerTotalCbm,
        totalWeightKg: footerTotalWeightKg,
        ratePerCbm: detectedCargoRatePerCbm,
        ratePerKg: detectedCargoRatePerKg,
        rateCurrency: detectedCargoCurrency ?? defaultCurrency ?? 'USD',
        declaredFreightTotal: detectedCargoFreightTotal ?? (items.length === 0 ? declaredGrandTotal : null),
      }
    : null;

  let documentType: InvoiceDocumentType = 'unknown';
  if (items.length > 0 && cargo) {
    documentType = 'mixed';
  } else if (cargo && items.length === 0) {
    documentType = 'cargo_invoice';
  } else if (items.length > 0) {
    documentType = 'supplier_invoice';
  }

  const rawExtraction: RawInvoiceExtraction = {
    id: params.sessionId ?? createClientEntityId(),
    sourceFormat: params.format,
    sourceFiles: [
      {
        pageNumber: params.sheet.sheetIndex + 1,
        fileName: params.fileName,
        sheetName: params.sheet.sheetName,
        format: params.format,
      },
    ],
    detectedLanguage: detectDocumentLanguage(rows),
    documentType,
    documentNumber: meta.documentNumber,
    documentDate: meta.documentDate,
    supplierName: meta.supplierName,
    defaultCurrency,
    rawDefaultCurrencyText,
    declaredGrandTotal: items.length > 0 ? declaredGrandTotal : null,
    items,
    expenses,
    cargo,
    extractedAt: new Date().toISOString(),
  };

  return parseRawInvoiceExtraction(rawExtraction);
}

/**
 * Локальный парсер CSV-строки (работает 100% на устройстве и в Vitest Node).
 */
export function parseCsvTextToInvoice(
  csvText: string,
  fileName = 'invoice.csv'
): LocalSpreadsheetParseResult {
  const rows = parseCsvRows(csvText);
  if (rows.length === 0) {
    throw new Error('CSV-файл пустой или не содержит табличных данных.');
  }

  const sheet = buildParsedSheet(0, 'CSV', rows);
  const extraction = extractInvoiceFromSheet({
    fileName,
    format: 'csv',
    sheet,
  });

  return {
    fileName,
    format: 'csv',
    sheets: [sheet],
    activeSheetIndex: 0,
    activeHeaderRowIndex: sheet.detectedHeaderRowIndex,
    activeMapping: sheet.detectedMapping,
    extraction,
  };
}

/**
 * Локальный парсер .xlsx буфера через ExcelJS (без отправки на сервер).
 */
export async function parseExcelBufferToInvoice(
  buffer: ArrayBuffer | Uint8Array,
  fileName = 'invoice.xlsx',
  preferredSheetIndex?: number
): Promise<LocalSpreadsheetParseResult> {
  const mod = await import('exceljs');
  const ExcelCtor =
    (mod as unknown as { default?: typeof ExcelJS; Workbook?: typeof ExcelJS.Workbook })
      .default?.Workbook ??
    (mod as unknown as { Workbook?: typeof ExcelJS.Workbook }).Workbook;
  if (!ExcelCtor) {
    throw new Error('Не удалось инициализировать локальный парсер ExcelJS.');
  }

  const workbook = new ExcelCtor();
  const arrayBuffer =
    buffer instanceof Uint8Array
      ? buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength)
      : buffer;

  try {
    await workbook.xlsx.load(arrayBuffer as ArrayBuffer);
  } catch {
    throw new Error(
      'Не удалось прочитать Excel-файл. Убедитесь, что файл сохранён в формате .xlsx (не устаревший .xls и не защищён паролем).'
    );
  }

  const sheets: ParsedSpreadsheetSheet[] = [];
  workbook.worksheets.forEach((ws, idx) => {
    const rawRows: string[][] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const cells: string[] = [];
      const colCount = Math.max(row.cellCount, row.actualCellCount);
      for (let c = 1; c <= colCount; c++) {
        cells.push(cellValueToString(row.getCell(c).value));
      }
      if (cells.some((c) => c.length > 0)) {
        rawRows.push(cells);
      }
    });
    if (rawRows.length > 0) {
      sheets.push(buildParsedSheet(idx, ws.name || `Лист ${idx + 1}`, rawRows));
    }
  });

  if (sheets.length === 0) {
    throw new Error('В Excel-файле не найдено листов с данными.');
  }

  // По умолчанию выбираем первый лист, на котором нашлось больше всего распознанных колонок
  let activeIndex = 0;
  if (
    typeof preferredSheetIndex === 'number' &&
    preferredSheetIndex >= 0 &&
    preferredSheetIndex < sheets.length
  ) {
    activeIndex = preferredSheetIndex;
  } else {
    let bestCols = -1;
    sheets.forEach((s, i) => {
      const recognized = Object.values(s.detectedMapping).filter((v) => v !== 'ignore').length;
      if (recognized > bestCols) {
        bestCols = recognized;
        activeIndex = i;
      }
    });
  }

  const activeSheet = sheets[activeIndex];
  const extraction = extractInvoiceFromSheet({
    fileName,
    format: 'xlsx',
    sheet: activeSheet,
  });

  return {
    fileName,
    format: 'xlsx',
    sheets,
    activeSheetIndex: activeIndex,
    activeHeaderRowIndex: activeSheet.detectedHeaderRowIndex,
    activeMapping: activeSheet.detectedMapping,
    extraction,
  };
}

/**
 * Браузерная точка входа для локального импорта .xlsx / .csv файлов.
 */
export async function parseInvoiceFileLocally(file: File): Promise<LocalSpreadsheetParseResult> {
  const lowerName = file.name.toLowerCase();
  if (lowerName.endsWith('.xls')) {
    throw new Error(
      'Устаревший бинарный формат .xls не поддерживается локально. Пересохраните файл в формате .xlsx или .csv.'
    );
  }
  if (lowerName.endsWith('.csv') || file.type === 'text/csv') {
    const text = await file.text();
    return parseCsvTextToInvoice(text, file.name);
  }
  if (
    lowerName.endsWith('.xlsx') ||
    file.type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  ) {
    const buffer = await file.arrayBuffer();
    return parseExcelBufferToInvoice(buffer, file.name);
  }
  throw new Error(
    'На данном этапе поддерживаются локальные таблицы .xlsx и .csv. Импорт фото и PDF будет добавлен на следующем этапе.'
  );
}
