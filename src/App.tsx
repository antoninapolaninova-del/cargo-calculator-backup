import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';
import { ArchiveView } from './components/ArchiveView';
import { BackupExportView } from './components/BackupExportView';
import { CatalogView } from './components/CatalogView';
import { CbmDraftView } from './components/CbmDraftView';
import { CurrencyRatesView } from './components/CurrencyRatesView';
import { LayoutShell } from './components/LayoutShell';
import { ShipmentsWorkspace } from './components/ShipmentsWorkspace';
import {
  loadWorkspaceFromDexie,
  saveCbmEntriesToDexie,
  saveRatesToDexie,
  softDeleteShipmentFromArchive,
} from './db/dexieWorkspaceRepo';
import { DEFAULT_LOCAL_USER_ID } from './db/cargoDb';
import { defaultExchangeRates } from './db/migration';
import { requestPersistentStorage, type StoragePersistenceInfo } from './db/storagePersistence';
import { fetchUsdUzsFromProxy } from './services/fxService';
import type {
  CatalogProductPrefill,
  CbmPackageEntry,
  ExchangeRates,
  WorkspaceState,
  WorkspaceTab,
} from './types/cargo';
import { sumEntriesCbm } from './utils/cbm';
import { formatCbm } from './utils/format';

function createEntryId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

const initialEmptyWorkspace: WorkspaceState = {
  rates: defaultExchangeRates,
  cbmEntries: [],
  archive: [],
};

export default function App() {
  const [activeTab, setActiveTab] = useState<WorkspaceTab>('calculator');
  const [workspace, setWorkspace] = useState<WorkspaceState>(initialEmptyWorkspace);
  const workspaceRef = useRef<WorkspaceState>(initialEmptyWorkspace);
  const persistChainRef = useRef<Promise<void>>(Promise.resolve());
  const [isHydrated, setIsHydrated] = useState(false);
  const [startupFxError, setStartupFxError] = useState<string | null>(null);
  const [migrationWarning, setMigrationWarning] = useState<string | null>(null);
  const [storageInfo, setStorageInfo] = useState<StoragePersistenceInfo | null>(null);
  const [catalogPrefill, setCatalogPrefill] = useState<CatalogProductPrefill | null>(null);
  const [requestedShipmentId, setRequestedShipmentId] = useState<string | null>(null);

  function enqueuePersist(task: () => Promise<void>) {
    persistChainRef.current = persistChainRef.current.then(task).catch(() => undefined);
  }

  function applyWorkspaceUpdate(updater: (current: WorkspaceState) => WorkspaceState): WorkspaceState {
    const nextState = updater(workspaceRef.current);
    workspaceRef.current = nextState;
    setWorkspace(nextState);
    return nextState;
  }

  useEffect(() => {
    let cancelled = false;

    async function initializeLocalDatabase() {
      const [loaded, persistence] = await Promise.all([
        loadWorkspaceFromDexie(),
        requestPersistentStorage(),
      ]);

      if (cancelled) {
        return;
      }

      workspaceRef.current = loaded;
      setWorkspace(loaded);
      setMigrationWarning(loaded.migrationWarning ?? null);
      setStorageInfo(persistence);
      setIsHydrated(true);

      const source = loaded.rates.usdUzsSource;
      if (source !== 'cbu' && source !== 'market') {
        return;
      }

      const fxResult = await fetchUsdUzsFromProxy(source);
      if (cancelled) {
        return;
      }

      if (!fxResult.ok) {
        setStartupFxError(fxResult.error);
        return;
      }

      setStartupFxError(null);
      if (workspaceRef.current.rates.usdUzsSource !== source) {
        return;
      }

      const nextRates: ExchangeRates = {
        ...workspaceRef.current.rates,
        uzsPerUsd: fxResult.data.rate,
        usdUzsFetchedAt: fxResult.data.fetchedAt,
        usdUzsSourceDate: fxResult.data.sourceDate,
        usdUzsIsStale: fxResult.data.stale,
        updatedAt: new Date().toISOString(),
      };
      const activeUserId = workspaceRef.current.userId ?? DEFAULT_LOCAL_USER_ID;
      applyWorkspaceUpdate((current) => ({
        ...current,
        rates: nextRates,
      }));
      enqueuePersist(() => saveRatesToDexie(nextRates, undefined, activeUserId));
    }

    void initializeLocalDatabase();

    return () => {
      cancelled = true;
    };
  }, []);

  const totalCbm = sumEntriesCbm(workspace.cbmEntries);
  const ratesConfigured = Boolean(workspace.rates.cnyPerUsd && workspace.rates.uzsPerUsd);

  const storagePersistedLabel = !storageInfo
    ? undefined
    : storageInfo.persisted
      ? 'IndexedDB (защищено)'
      : 'IndexedDB (обычное)';

  function handleSaveRates(nextRates: ExchangeRates) {
    setStartupFxError(null);
    const activeUserId = workspaceRef.current.userId ?? DEFAULT_LOCAL_USER_ID;
    applyWorkspaceUpdate((current) => ({
      ...current,
      rates: nextRates,
    }));
    enqueuePersist(() => saveRatesToDexie(nextRates, undefined, activeUserId));
  }

  function handleResetRates() {
    setStartupFxError(null);
    const activeUserId = workspaceRef.current.userId ?? DEFAULT_LOCAL_USER_ID;
    applyWorkspaceUpdate((current) => ({
      ...current,
      rates: defaultExchangeRates,
    }));
    enqueuePersist(() => saveRatesToDexie(defaultExchangeRates, undefined, activeUserId));
  }

  function handleAddCbmEntry(entry: Omit<CbmPackageEntry, 'id' | 'createdAt'>) {
    const activeUserId = workspaceRef.current.userId ?? DEFAULT_LOCAL_USER_ID;
    const newEntry: CbmPackageEntry = {
      ...entry,
      userId: activeUserId,
      id: createEntryId(),
      createdAt: new Date().toISOString(),
    };
    const nextState = applyWorkspaceUpdate((current) => ({
      ...current,
      cbmEntries: [newEntry, ...current.cbmEntries],
    }));
    enqueuePersist(() => saveCbmEntriesToDexie(nextState.cbmEntries, undefined, activeUserId));
  }

  function handleRemoveCbmEntry(id: string) {
    const activeUserId = workspaceRef.current.userId ?? DEFAULT_LOCAL_USER_ID;
    const nextState = applyWorkspaceUpdate((current) => ({
      ...current,
      cbmEntries: current.cbmEntries.filter((entry) => entry.id !== id),
    }));
    enqueuePersist(() => saveCbmEntriesToDexie(nextState.cbmEntries, undefined, activeUserId));
  }

  function handleClearCbmEntries() {
    const activeUserId = workspaceRef.current.userId ?? DEFAULT_LOCAL_USER_ID;
    applyWorkspaceUpdate((current) => ({
      ...current,
      cbmEntries: [],
    }));
    enqueuePersist(() => saveCbmEntriesToDexie([], undefined, activeUserId));
  }

  function handleRemoveArchiveRecord(id: string) {
    const activeUserId = workspaceRef.current.userId ?? DEFAULT_LOCAL_USER_ID;
    applyWorkspaceUpdate((current) => ({
      ...current,
      archive: current.archive.filter((record) => record.id !== id),
    }));
    enqueuePersist(async () => {
      await softDeleteShipmentFromArchive(id, undefined, activeUserId);
    });
  }

  function handleCreateProductFromCbmEntry(entry: CbmPackageEntry) {
    setCatalogPrefill({
      key: `${entry.id}-${Date.now()}`,
      name: entry.name,
      lengthCm: entry.lengthCm,
      widthCm: entry.widthCm,
      heightCm: entry.heightCm,
      unitsPerBox: entry.unitsPerBox,
    });
    setActiveTab('catalog');
  }

  const handleRefreshShipmentsArchive = useCallback(() => {
    void loadWorkspaceFromDexie().then((reloaded) => {
      applyWorkspaceUpdate((current) => ({
        ...current,
        archive: reloaded.archive,
      }));
    });
  }, []);

  const handleOpenShipmentFromArchive = useCallback((shipmentId: string) => {
    setRequestedShipmentId(shipmentId);
    setActiveTab('calculator');
  }, []);

  const handleClearRequestedShipmentId = useCallback(() => {
    setRequestedShipmentId(null);
  }, []);

  const handleDataRestored = useCallback(async () => {
    await persistChainRef.current.catch(() => undefined);
    const reloaded = await loadWorkspaceFromDexie();
    workspaceRef.current = reloaded;
    setWorkspace(reloaded);
    setCatalogPrefill(null);
    setRequestedShipmentId(null);
    setStartupFxError(null);
  }, []);

  const activeUserId = workspace.userId ?? DEFAULT_LOCAL_USER_ID;

  return (
    <LayoutShell
      activeTab={activeTab}
      onTabChange={setActiveTab}
      totalCbmLabel={formatCbm(totalCbm, 3)}
      ratesConfigured={ratesConfigured}
      storagePersistedLabel={storagePersistedLabel}
    >
      {!isHydrated ? (
        <div className="cc-card p-6 space-y-3 animate-pulse">
          <div className="h-5 w-48 bg-[#222225] rounded" />
          <div className="h-4 w-72 bg-[#222225]/70 rounded" />
        </div>
      ) : (
        <>
          {migrationWarning && (
            <div
              role="alert"
              className="mb-5 cc-alert-warning px-4 py-3.5 text-sm flex items-start justify-between gap-3"
            >
              <div className="flex items-start gap-2.5 min-w-0">
                <AlertTriangle className="w-4 h-4 text-[#C99D55] shrink-0 mt-0.5" />
                <div className="space-y-0.5 min-w-0">
                  <div className="font-semibold text-[#F2F0EB]">
                    Внимание: автоматический перенос старых данных из localStorage остановлен
                  </div>
                  <p className="text-xs sm:text-sm text-[#EAD1A3]/90 break-words">
                    {migrationWarning} Исходные записи не удалены и не перезаписаны.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMigrationWarning(null)}
                aria-label="Скрыть предупреждение о миграции"
                className="min-h-[36px] min-w-[36px] inline-flex items-center justify-center rounded-lg hover:bg-white/5 text-[#EAD1A3] shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {activeTab === 'calculator' && (
            <ShipmentsWorkspace
              userId={activeUserId}
              rates={workspace.rates}
              cbmEntries={workspace.cbmEntries}
              requestedShipmentId={requestedShipmentId}
              onClearRequestedShipmentId={handleClearRequestedShipmentId}
              onShipmentsChanged={handleRefreshShipmentsArchive}
              onNavigate={setActiveTab}
            />
          )}

          {activeTab === 'catalog' && (
            <CatalogView
              userId={activeUserId}
              cbmEntries={workspace.cbmEntries}
              productPrefill={catalogPrefill}
              onClearProductPrefill={() => setCatalogPrefill(null)}
              onNavigate={setActiveTab}
            />
          )}

          {activeTab === 'cbm' && (
            <CbmDraftView
              entries={workspace.cbmEntries}
              onAddEntry={handleAddCbmEntry}
              onRemoveEntry={handleRemoveCbmEntry}
              onClearEntries={handleClearCbmEntries}
              onCreateProductFromEntry={handleCreateProductFromCbmEntry}
            />
          )}

          {activeTab === 'rates' && (
            <CurrencyRatesView
              rates={workspace.rates}
              startupError={startupFxError}
              onClearStartupError={() => setStartupFxError(null)}
              onSaveRates={handleSaveRates}
              onResetRates={handleResetRates}
            />
          )}

          {activeTab === 'archive' && (
            <ArchiveView
              records={workspace.archive}
              onRemoveRecord={handleRemoveArchiveRecord}
              onOpenShipment={handleOpenShipmentFromArchive}
              onNavigate={setActiveTab}
            />
          )}

          {activeTab === 'backup' && (
            <BackupExportView userId={activeUserId} onDataRestored={handleDataRestored} />
          )}
        </>
      )}
    </LayoutShell>
  );
}
