import {
  cargoDb,
  type CargoDatabase,
  type InvoiceImportDraftRecord,
} from './cargoDb';
import { parseRawInvoiceExtraction } from '../core/invoiceImportSchema';

const INVOICE_IMPORT_DRAFT_KEY = 'invoice_import_draft' as const;

/**
 * Загружает незавершённый черновик импорта инвойса строго для активного userId
 * из существующей таблицы workspace_settings (без изменения версии Dexie).
 */
export async function loadInvoiceImportDraft(
  userId: string,
  db: CargoDatabase = cargoDb
): Promise<InvoiceImportDraftRecord | null> {
  if (!userId || !userId.trim()) {
    return null;
  }
  const setting = await db.workspace_settings.get(INVOICE_IMPORT_DRAFT_KEY);
  if (!setting || setting.key !== INVOICE_IMPORT_DRAFT_KEY) {
    return null;
  }
  const entry = setting.value[userId];
  if (!entry || entry.userId !== userId) {
    return null;
  }
  try {
    // Гарантируем целостность сохранённого extraction при восстановлении
    const validatedExtraction = parseRawInvoiceExtraction(entry.extraction);
    return {
      ...entry,
      extraction: validatedExtraction,
    };
  } catch {
    return null;
  }
}

/**
 * Сохраняет черновик экрана проверки инвойса в IndexedDB (изолированно по userId).
 */
export async function saveInvoiceImportDraft(
  userId: string,
  draft: InvoiceImportDraftRecord,
  db: CargoDatabase = cargoDb
): Promise<void> {
  if (!userId || !userId.trim()) {
    throw new Error('Не указан идентификатор пользователя для сохранения черновика импорта.');
  }
  const nowIso = new Date().toISOString();
  await db.transaction('rw', db.workspace_settings, async () => {
    const existing = await db.workspace_settings.get(INVOICE_IMPORT_DRAFT_KEY);
    const currentMap: Record<string, InvoiceImportDraftRecord> =
      existing && existing.key === INVOICE_IMPORT_DRAFT_KEY ? { ...existing.value } : {};
    currentMap[userId] = {
      ...draft,
      userId,
      savedAt: nowIso,
    };
    await db.workspace_settings.put({
      key: INVOICE_IMPORT_DRAFT_KEY,
      value: currentMap,
      updated_at: nowIso,
    });
  });
}

/**
 * Удаляет незавершённый черновик импорта инвойса только для указанного userId.
 */
export async function clearInvoiceImportDraft(
  userId: string,
  db: CargoDatabase = cargoDb
): Promise<void> {
  if (!userId || !userId.trim()) {
    return;
  }
  const nowIso = new Date().toISOString();
  await db.transaction('rw', db.workspace_settings, async () => {
    const existing = await db.workspace_settings.get(INVOICE_IMPORT_DRAFT_KEY);
    if (!existing || existing.key !== INVOICE_IMPORT_DRAFT_KEY) {
      return;
    }
    if (!(userId in existing.value)) {
      return;
    }
    const nextMap = { ...existing.value };
    delete nextMap[userId];
    await db.workspace_settings.put({
      key: INVOICE_IMPORT_DRAFT_KEY,
      value: nextMap,
      updated_at: nowIso,
    });
  });
}
