import type {
  CbmPackageEntry,
  ExchangeRates,
  SavedCalculationRecord,
  WorkspaceState,
} from '../types/cargo';
import {
  cargoDb,
  DEFAULT_LOCAL_USER_ID,
  type CargoDatabase,
  type DbCbmDraftItem,
  type DbShipment,
  type DbShipmentRevision,
} from './cargoDb';
import { ensureLocalProfile, getActiveUserId, syncLocalProfileRates } from './localProfile';
import {
  defaultExchangeRates,
  migrateLegacyLocalStorageToDexie,
  type LegacyStorageLike,
} from './migration';
import { softDeleteShipment } from './shipmentsRepo';
import { enqueueOutboxMutation } from './syncQueue';

export interface ArchiveMigrationResult {
  status: 'already_migrated' | 'no_archive_records' | 'migrated';
  migratedCount: number;
}

function toFiniteNumberOrZero(raw: string | null | undefined): number {
  if (!raw) {
    return 0;
  }
  const num = Number(raw);
  return Number.isFinite(num) ? num : 0;
}

function toNullableFiniteNumber(raw: string | null | undefined): number | null {
  if (!raw) {
    return null;
  }
  const num = Number(raw);
  return Number.isFinite(num) ? num : null;
}

function dbShipmentToArchiveRecord(shipment: DbShipment): SavedCalculationRecord {
  const totalCbm = toFiniteNumberOrZero(shipment.total_cbm);
  const rawUsd = toNullableFiniteNumber(shipment.total_cost_usd);
  const rawUzs = toNullableFiniteNumber(shipment.total_cost_uzs);
  const isUnfilledDraft =
    shipment.status === 'draft' &&
    totalCbm <= 0 &&
    (rawUsd === null || rawUsd <= 0) &&
    (rawUzs === null || rawUzs <= 0);

  return {
    id: shipment.id,
    title:
      shipment.title?.trim() ||
      (shipment.status === 'draft' ? 'Черновик без названия' : 'Без названия'),
    status: shipment.status,
    createdAt: shipment.created_at,
    updatedAt: shipment.updated_at,
    totalCbm,
    baseCurrency: 'USD',
    totalAmountUsd: isUnfilledDraft ? null : rawUsd,
    totalAmountUzs: isUnfilledDraft ? null : rawUzs,
  };
}

/**
 * Одноразовый безопасный перенос старого массива archive_records из workspace_settings
 * в полноценную модель поставок (shipments + shipment_revisions) с сохранением user_id.
 * Исходная запись archive_records не удаляется.
 */
export async function migrateLegacyArchiveToShipments(
  userId: string,
  db: CargoDatabase = cargoDb
): Promise<ArchiveMigrationResult> {
  const existingMarker = await db.workspace_settings.get('archive_migrated_v1');
  if (existingMarker) {
    return {
      status: 'already_migrated',
      migratedCount: 0,
    };
  }

  const archiveRow = await db.workspace_settings.get('archive_records');
  const legacyRecords: SavedCalculationRecord[] =
    archiveRow && archiveRow.key === 'archive_records' && Array.isArray(archiveRow.value)
      ? archiveRow.value
      : [];

  const nowIso = new Date().toISOString();

  if (legacyRecords.length === 0) {
    await db.workspace_settings.put({
      key: 'archive_migrated_v1',
      value: { completedAt: nowIso, migratedCount: 0 },
      updated_at: nowIso,
    });
    return {
      status: 'no_archive_records',
      migratedCount: 0,
    };
  }

  let migratedCount = 0;

  await db.transaction(
    'rw',
    [db.shipments, db.shipment_revisions, db.workspace_settings, db.sync_outbox],
    async () => {
      for (const record of legacyRecords) {
        if (!record || typeof record.id !== 'string' || record.id.trim() === '') {
          continue;
        }

        const existingShipment = await db.shipments.get(record.id);
        if (!existingShipment) {
          const createdAt = record.createdAt || nowIso;
          const updatedAt = record.updatedAt || createdAt;
          const totalCbmStr = String(Number.isFinite(record.totalCbm) ? record.totalCbm : 0);
          const totalUsdStr = String(
            record.totalAmountUsd !== null && Number.isFinite(record.totalAmountUsd)
              ? record.totalAmountUsd
              : 0
          );
          const totalUzsStr = String(
            record.totalAmountUzs !== null && Number.isFinite(record.totalAmountUzs)
              ? record.totalAmountUzs
              : 0
          );

          const shipmentRow: DbShipment = {
            id: record.id,
            user_id: userId,
            title: record.title?.trim() || 'Архивный расчёт',
            shipment_date: createdAt.slice(0, 10),
            status: 'saved',
            cargo_rate_per_cbm: '0',
            cny_usd_rate: null,
            cny_usd_updated_at: null,
            usd_uzs_rate: null,
            usd_uzs_source: 'manual',
            usd_uzs_fetched_at: null,
            total_cbm: totalCbmStr,
            total_cost_usd: totalUsdStr,
            total_cost_uzs: totalUzsStr,
            notes: 'Перенесено из локального архива v1',
            version: 1,
            created_at: createdAt,
            updated_at: updatedAt,
            deleted_at: null,
          };

          await db.shipments.put(shipmentRow);

          const revId = `${record.id}:rev:1`;
          const existingRev = await db.shipment_revisions.get(revId);
          if (!existingRev) {
            const revisionRow: DbShipmentRevision = {
              id: revId,
              user_id: userId,
              shipment_id: record.id,
              revision_number: 1,
              snapshot_json: JSON.stringify({
                schemaVersion: 1,
                source: 'legacy_archive_v1',
                shipment: shipmentRow,
                items: [],
                expenses: [],
                legacyRecord: record,
              }),
              created_at: updatedAt,
            };
            await db.shipment_revisions.put(revisionRow);
          }

          await enqueueOutboxMutation(
            {
              userId,
              entityType: 'shipment',
              entityId: shipmentRow.id,
              operation: 'upsert',
              baseVersion: 0,
              payload: shipmentRow,
            },
            db
          );

          migratedCount += 1;
        }
      }

      for (const record of legacyRecords) {
        if (!record || typeof record.id !== 'string' || record.id.trim() === '') {
          continue;
        }
        const verifiedShipment = await db.shipments.get(record.id);
        if (!verifiedShipment) {
          throw new Error(`Ошибка проверки переноса архива: отсутствует поставка ${record.id}`);
        }
      }

      await db.workspace_settings.put({
        key: 'archive_migrated_v1',
        value: { completedAt: nowIso, migratedCount },
        updated_at: nowIso,
      });
    }
  );

  return {
    status: 'migrated',
    migratedCount,
  };
}

export async function loadWorkspaceFromDexie(
  db: CargoDatabase = cargoDb,
  options: { legacyStorage?: LegacyStorageLike | null } = {}
): Promise<WorkspaceState> {
  const migrationResult = await migrateLegacyLocalStorageToDexie({
    db,
    ...(options.legacyStorage !== undefined ? { storage: options.legacyStorage } : {}),
  });
  const migrationWarning =
    migrationResult.status === 'verification_failed'
      ? (migrationResult.error ??
        'Не удалось перенести старые данные из localStorage — исходные данные сохранены без изменений.')
      : null;

  const [ratesRowBefore, ratesByUserRow] = await Promise.all([
    db.workspace_settings.get('exchange_rates'),
    db.workspace_settings.get('exchange_rates_by_user'),
  ]);
  const legacyGlobalRates: ExchangeRates | null =
    ratesRowBefore && ratesRowBefore.key === 'exchange_rates' ? ratesRowBefore.value : null;

  const profile = await ensureLocalProfile(db, legacyGlobalRates ?? undefined);
  const userId = profile.id;

  const perUserRates =
    ratesByUserRow && ratesByUserRow.key === 'exchange_rates_by_user'
      ? ratesByUserRow.value[userId]
      : undefined;

  const rates: ExchangeRates =
    perUserRates ??
    (userId === DEFAULT_LOCAL_USER_ID && legacyGlobalRates
      ? legacyGlobalRates
      : {
          ...defaultExchangeRates,
          cnyPerUsd: profile.last_manual_cny_usd,
          uzsPerUsd:
            profile.default_usd_uzs_source === 'manual' ? profile.last_manual_usd_uzs : null,
          usdUzsSource: profile.default_usd_uzs_source,
          lastManualUsdUzs: profile.last_manual_usd_uzs,
        });

  // На случай записей, созданных до миграции v3 или напрямую
  await db.transaction('rw', db.cbm_draft_items, async () => {
    await db.cbm_draft_items.toCollection().modify((item) => {
      if (typeof item.user_id !== 'string' || item.user_id.trim() === '') {
        item.user_id = userId;
        item.userId = userId;
      }
    });
  });

  await migrateLegacyArchiveToShipments(userId, db);

  const [cbmRows, shipmentRows] = await Promise.all([
    db.cbm_draft_items.where('user_id').equals(userId).toArray(),
    db.shipments
      .where('user_id')
      .equals(userId)
      .filter((item) => item.deleted_at === null)
      .toArray(),
  ]);

  const cbmEntries: CbmPackageEntry[] = cbmRows
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((row) => ({
      id: row.id,
      userId: row.user_id,
      name: row.name,
      lengthCm: row.lengthCm,
      widthCm: row.widthCm,
      heightCm: row.heightCm,
      boxCount: row.boxCount,
      unitsPerBox: row.unitsPerBox,
      createdAt: row.createdAt,
    }));

  const archive: SavedCalculationRecord[] = shipmentRows
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .map(dbShipmentToArchiveRecord);

  return {
    userId,
    rates,
    cbmEntries,
    archive,
    migrationWarning,
  };
}

export async function saveRatesToDexie(
  rates: ExchangeRates,
  db: CargoDatabase = cargoDb,
  userId?: string
): Promise<void> {
  const activeUserId = userId ?? (await getActiveUserId(db));
  const nowIso = new Date().toISOString();

  await db.transaction('rw', db.workspace_settings, async () => {
    const existingByUser = await db.workspace_settings.get('exchange_rates_by_user');
    const nextMap: Record<string, ExchangeRates> =
      existingByUser && existingByUser.key === 'exchange_rates_by_user'
        ? { ...existingByUser.value }
        : {};
    nextMap[activeUserId] = rates;

    await db.workspace_settings.put({
      key: 'exchange_rates_by_user',
      value: nextMap,
      updated_at: nowIso,
    });
    await db.workspace_settings.put({
      key: 'exchange_rates',
      value: rates,
      updated_at: nowIso,
    });
  });

  await syncLocalProfileRates(activeUserId, rates, db);
}

export async function saveCbmEntriesToDexie(
  entries: CbmPackageEntry[],
  db: CargoDatabase = cargoDb,
  userId?: string
): Promise<void> {
  const activeUserId = userId ?? (await getActiveUserId(db));
  const normalizedRows: DbCbmDraftItem[] = entries.map((entry) => ({
    ...entry,
    userId: activeUserId,
    user_id: activeUserId,
  }));

  await db.transaction('rw', db.cbm_draft_items, async () => {
    await db.cbm_draft_items.where('user_id').equals(activeUserId).delete();
    if (normalizedRows.length > 0) {
      await db.cbm_draft_items.bulkPut(normalizedRows);
    }
  });
}

export async function saveArchiveToDexie(
  records: SavedCalculationRecord[],
  db: CargoDatabase = cargoDb
): Promise<void> {
  await db.workspace_settings.put({
    key: 'archive_records',
    value: records,
    updated_at: new Date().toISOString(),
  });
}

export async function softDeleteShipmentFromArchive(
  shipmentId: string,
  db: CargoDatabase = cargoDb,
  userId?: string
): Promise<boolean> {
  const activeUserId = userId ?? (await getActiveUserId(db));
  return softDeleteShipment(activeUserId, shipmentId, db);
}
