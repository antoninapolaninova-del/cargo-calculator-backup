import {
  cargoDb,
  type CargoDatabase,
  type ConflictResolutionChoice,
  type DbSyncConflict,
  type DbSyncOutboxItem,
  type SyncEntityType,
  type SyncOperation,
} from './cargoDb';

function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function assertValidUserId(userId: string): string {
  if (typeof userId !== 'string' || userId.trim() === '') {
    throw new Error('Идентификатор пользователя (userId) обязателен для записи.');
  }
  return userId.trim();
}

export interface EnqueueOutboxParams {
  id?: string;
  userId: string;
  entityType: SyncEntityType;
  entityId: string;
  operation: SyncOperation;
  baseVersion: number;
  payload: unknown;
  now?: Date;
}

export async function enqueueOutboxMutation(
  params: EnqueueOutboxParams,
  db: CargoDatabase = cargoDb
): Promise<DbSyncOutboxItem> {
  const validUserId = assertValidUserId(params.userId);
  const nowIso = (params.now ?? new Date()).toISOString();
  const payloadJson = JSON.stringify(params.payload);

  return db.transaction('rw', db.sync_outbox, async () => {
    const existing = await db.sync_outbox
      .where('[entity_type+entity_id]')
      .equals([params.entityType, params.entityId])
      .filter(
        (item) =>
          item.user_id === validUserId &&
          (item.status === 'pending' || item.status === 'failed')
      )
      .first();

    if (existing && existing.seq !== undefined) {
      const updated: DbSyncOutboxItem = {
        ...existing,
        operation: params.operation,
        payload_json: payloadJson,
        status: 'pending',
        next_retry_at: nowIso,
        last_error: null,
        updated_at: nowIso,
      };
      await db.sync_outbox.put(updated);
      return updated;
    }

    const record: DbSyncOutboxItem = {
      id: params.id ?? createId(),
      user_id: validUserId,
      entity_type: params.entityType,
      entity_id: params.entityId,
      operation: params.operation,
      base_version: params.baseVersion,
      payload_json: payloadJson,
      status: 'pending',
      retry_count: 0,
      next_retry_at: nowIso,
      last_error: null,
      created_at: nowIso,
      updated_at: nowIso,
    };

    const seq = await db.sync_outbox.add(record);
    return { ...record, seq };
  });
}

export async function getPendingOutboxItems(
  now: Date = new Date(),
  db: CargoDatabase = cargoDb,
  userId?: string
): Promise<DbSyncOutboxItem[]> {
  const nowIso = now.toISOString();
  const items = await db.sync_outbox
    .where('status')
    .anyOf(['pending', 'failed'])
    .toArray();

  return items
    .filter((item) => item.next_retry_at <= nowIso && (!userId || item.user_id === userId))
    .sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
}

export async function markOutboxInFlight(
  seq: number,
  db: CargoDatabase = cargoDb
): Promise<void> {
  await db.sync_outbox.update(seq, {
    status: 'in_flight',
    updated_at: new Date().toISOString(),
  });
}

export function calculateExponentialBackoffMs(
  retryCount: number,
  baseDelayMs = 2000,
  maxDelayMs = 300_000
): number {
  const exponent = Math.max(0, retryCount - 1);
  return Math.min(maxDelayMs, baseDelayMs * 2 ** exponent);
}

export async function markOutboxRetry(
  seq: number,
  errorMessage: string,
  options: { now?: Date; baseDelayMs?: number; maxDelayMs?: number } = {},
  db: CargoDatabase = cargoDb
): Promise<DbSyncOutboxItem | null> {
  const current = await db.sync_outbox.get(seq);
  if (!current) {
    return null;
  }

  const now = options.now ?? new Date();
  const nextRetryCount = current.retry_count + 1;
  const delayMs = calculateExponentialBackoffMs(
    nextRetryCount,
    options.baseDelayMs,
    options.maxDelayMs
  );
  const nextRetryAt = new Date(now.getTime() + delayMs).toISOString();

  const updated: DbSyncOutboxItem = {
    ...current,
    status: 'failed',
    retry_count: nextRetryCount,
    next_retry_at: nextRetryAt,
    last_error: errorMessage,
    updated_at: now.toISOString(),
  };

  await db.sync_outbox.put(updated);
  return updated;
}

export async function removeOutboxItem(
  seq: number,
  db: CargoDatabase = cargoDb
): Promise<void> {
  await db.sync_outbox.delete(seq);
}

export async function getUnsyncedOutboxCount(
  db: CargoDatabase = cargoDb,
  userId?: string
): Promise<number> {
  if (!userId) {
    return db.sync_outbox.count();
  }
  return db.sync_outbox.filter((item) => item.user_id === userId).count();
}

export interface RecordSyncConflictParams {
  id?: string;
  userId: string;
  entityType: SyncEntityType;
  entityId: string;
  localVersion: number;
  serverVersion: number;
  localPayload: unknown;
  serverPayload: unknown;
  outboxSeq?: number;
  now?: Date;
}

export async function recordSyncConflict(
  params: RecordSyncConflictParams,
  db: CargoDatabase = cargoDb
): Promise<DbSyncConflict> {
  const validUserId = assertValidUserId(params.userId);
  const nowIso = (params.now ?? new Date()).toISOString();
  const conflict: DbSyncConflict = {
    id: params.id ?? createId(),
    user_id: validUserId,
    entity_type: params.entityType,
    entity_id: params.entityId,
    local_version: params.localVersion,
    server_version: params.serverVersion,
    local_payload_json: JSON.stringify(params.localPayload),
    server_payload_json: JSON.stringify(params.serverPayload),
    status: 'unresolved',
    resolution_choice: null,
    created_at: nowIso,
    resolved_at: null,
  };

  await db.transaction('rw', db.sync_conflicts, db.sync_outbox, async () => {
    await db.sync_conflicts.put(conflict);
    if (params.outboxSeq !== undefined) {
      await db.sync_outbox.update(params.outboxSeq, {
        status: 'conflict',
        updated_at: nowIso,
      });
    }
  });

  return conflict;
}

export async function getUnresolvedConflicts(
  db: CargoDatabase = cargoDb,
  userId?: string
): Promise<DbSyncConflict[]> {
  const rows = await db.sync_conflicts.where('status').equals('unresolved').sortBy('created_at');
  return userId ? rows.filter((row) => row.user_id === userId) : rows;
}

export async function getUnresolvedConflictCount(
  db: CargoDatabase = cargoDb,
  userId?: string
): Promise<number> {
  if (!userId) {
    return db.sync_conflicts.where('status').equals('unresolved').count();
  }
  return db.sync_conflicts
    .where('status')
    .equals('unresolved')
    .filter((row) => row.user_id === userId)
    .count();
}

export async function resolveConflictRecord(
  conflictId: string,
  choice: ConflictResolutionChoice,
  db: CargoDatabase = cargoDb,
  userId?: string
): Promise<DbSyncConflict | null> {
  const nowIso = new Date().toISOString();

  return db.transaction('rw', db.sync_conflicts, db.sync_outbox, async () => {
    const existing = await db.sync_conflicts.get(conflictId);
    if (!existing || (userId && existing.user_id !== userId)) {
      return null;
    }

    const resolved: DbSyncConflict = {
      ...existing,
      status: 'resolved',
      resolution_choice: choice,
      resolved_at: nowIso,
    };
    await db.sync_conflicts.put(resolved);

    const conflictingOutboxItems = await db.sync_outbox
      .where('[entity_type+entity_id]')
      .equals([existing.entity_type, existing.entity_id])
      .filter((item) => item.user_id === existing.user_id && item.status === 'conflict')
      .toArray();

    if (conflictingOutboxItems.length > 0) {
      if (choice === 'take_server' || choice === 'save_copy') {
        const seqs = conflictingOutboxItems
          .map((item) => item.seq)
          .filter((seq): seq is number => seq !== undefined);
        if (seqs.length > 0) {
          await db.sync_outbox.bulkDelete(seqs);
        }
      } else if (choice === 'take_local' || choice === 'keep_local') {
        const updatedItems: DbSyncOutboxItem[] = conflictingOutboxItems.map((item) => ({
          ...item,
          status: 'pending',
          retry_count: 0,
          next_retry_at: nowIso,
          last_error: null,
          updated_at: nowIso,
        }));
        await db.sync_outbox.bulkPut(updatedItems);
      }
    }

    return resolved;
  });
}
