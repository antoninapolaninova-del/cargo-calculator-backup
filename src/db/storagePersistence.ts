export type StoragePersistenceStatus = 'granted' | 'denied' | 'unsupported' | 'error';

export interface StoragePersistenceInfo {
  status: StoragePersistenceStatus;
  persisted: boolean;
  usageBytes: number | null;
  quotaBytes: number | null;
  message: string;
}

export async function requestPersistentStorage(
  storageManager: StorageManager | undefined = typeof navigator !== 'undefined'
    ? navigator.storage
    : undefined
): Promise<StoragePersistenceInfo> {
  const hasPersistedFn = typeof storageManager?.persisted === 'function';
  const hasPersistFn = typeof storageManager?.persist === 'function';

  if (!storageManager || (!hasPersistedFn && !hasPersistFn)) {
    return {
      status: 'unsupported',
      persisted: false,
      usageBytes: null,
      quotaBytes: null,
      message: 'Браузер не поддерживает API постоянного хранилища (StorageManager).',
    };
  }

  try {
    let usageBytes: number | null = null;
    let quotaBytes: number | null = null;
    if (typeof storageManager.estimate === 'function') {
      const estimate = await storageManager.estimate();
      usageBytes = typeof estimate.usage === 'number' ? estimate.usage : null;
      quotaBytes = typeof estimate.quota === 'number' ? estimate.quota : null;
    }

    const alreadyPersisted = hasPersistedFn ? await storageManager.persisted() : false;
    if (alreadyPersisted) {
      return {
        status: 'granted',
        persisted: true,
        usageBytes,
        quotaBytes,
        message: 'Постоянное локальное хранилище IndexedDB защищено от автоматической очистки браузером.',
      };
    }

    if (!hasPersistFn) {
      return {
        status: 'unsupported',
        persisted: false,
        usageBytes,
        quotaBytes,
        message: 'Браузер не поддерживает запрос на постоянное хранение (navigator.storage.persist).',
      };
    }

    const persisted = await storageManager.persist();
    return {
      status: persisted ? 'granted' : 'denied',
      persisted,
      usageBytes,
      quotaBytes,
      message: persisted
        ? 'Постоянное локальное хранилище IndexedDB защищено от автоматической очистки браузером.'
        : 'Браузер не выдал разрешение на постоянное хранение — данные сохранены в обычном IndexedDB.',
    };
  } catch {
    return {
      status: 'error',
      persisted: false,
      usageBytes: null,
      quotaBytes: null,
      message: 'Не удалось запросить статус постоянного хранилища.',
    };
  }
}
