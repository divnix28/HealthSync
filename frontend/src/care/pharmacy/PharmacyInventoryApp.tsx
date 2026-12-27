import React, { useState } from 'react';
import { getCareSession } from '../adapters/authAdapter';
import { InventoryStockPanel } from './InventoryStockPanel';
import { PharmacySyncStatusBar } from './PharmacySyncStatusBar';
import { SyncQueueViewer } from './SyncQueueViewer';
import type { InventoryItemRecord } from './types';
import { usePharmacyOfflineSync } from './usePharmacyOfflineSync';

export interface PharmacyInventoryAppProps {
  /** Optional generic starter inventory items (no city or pharmacy names hardcoded). */
  initialSeed?: Omit<InventoryItemRecord, 'updated_at' | 'dirty'>[];
  /** Optional override for displayed facility label (otherwise read from auth session). */
  facilityLabel?: string | null;
}

type PharmacyTab = 'inventory' | 'queue';

export const PharmacyInventoryApp: React.FC<PharmacyInventoryAppProps> = ({
  initialSeed,
  facilityLabel,
}) => {
  const [tab, setTab] = useState<PharmacyTab>('inventory');
  const session = getCareSession();
  const displayFacility = facilityLabel ?? session?.displayName ?? null;

  const {
    storeBackend,
    isHydrating,
    networkStatus,
    syncState,
    pendingCount,
    conflictCount,
    failedCount,
    lastSyncedAt,
    lastSummary,
    inventory,
    queue,
    adjustStock,
    setStockQuantity,
    submitBatchUpdate,
    addCustomItem,
    syncNow,
    retryItem,
    removeQueueItem,
    clearQueueByStatus,
  } = usePharmacyOfflineSync({ initialSeed });

  const lowStockCount = inventory.filter(
    (item) => item.quantity <= item.low_stock_threshold,
  ).length;
  const attentionCount = pendingCount + conflictCount + failedCount;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <div className="mx-auto max-w-6xl space-y-5 px-4 py-5 sm:px-6 lg:px-8">
        {/* City-neutral & pharmacy-neutral header */}
        <header className="flex flex-col gap-2 border-b border-slate-200 pb-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-teal-700">
              Offline-First Pharmacy PWA
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
              Inventory & Stock Management
            </h1>
            <p className="mt-0.5 text-sm text-slate-600">
              Fast stock adjustments by generic salt or item name — works reliably offline and syncs idempotently when reconnected.
            </p>
          </div>
          {displayFacility && (
            <span className="inline-flex shrink-0 items-center self-start rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 shadow-sm sm:self-auto">
              Facility: <strong className="ml-1 text-slate-900">{displayFacility}</strong>
            </span>
          )}
        </header>

        {/* Live Online / Offline / Syncing / Pending status strip */}
        <PharmacySyncStatusBar
          networkStatus={networkStatus}
          syncState={syncState}
          pendingCount={pendingCount}
          conflictCount={conflictCount}
          failedCount={failedCount}
          storeBackend={storeBackend}
          lastSyncedAt={lastSyncedAt}
          lastSummary={lastSummary}
          onSyncNow={() => void syncNow()}
        />

        {/* Mobile-friendly tab switcher */}
        <div
          className="grid grid-cols-2 gap-2 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-sm sm:inline-grid sm:w-auto"
          role="tablist"
          aria-label="Pharmacy workspace sections"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'inventory'}
            onClick={() => setTab('inventory')}
            className={`rounded-xl px-4 py-2 text-xs font-semibold transition sm:text-sm ${
              tab === 'inventory'
                ? 'bg-teal-600 text-white shadow-sm'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            Stock & Inventory
            {lowStockCount > 0 && (
              <span
                className={`ml-2 rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                  tab === 'inventory'
                    ? 'bg-white/20 text-white'
                    : 'bg-amber-100 text-amber-900'
                }`}
              >
                {lowStockCount} low
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={tab === 'queue'}
            onClick={() => setTab('queue')}
            className={`rounded-xl px-4 py-2 text-xs font-semibold transition sm:text-sm ${
              tab === 'queue'
                ? 'bg-teal-600 text-white shadow-sm'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            Sync Queue
            {attentionCount > 0 && (
              <span
                className={`ml-2 rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                  tab === 'queue'
                    ? 'bg-white/20 text-white'
                    : 'bg-indigo-100 text-indigo-900'
                }`}
              >
                {attentionCount}
              </span>
            )}
          </button>
        </div>

        {/* Tab content */}
        {tab === 'inventory' ? (
          <InventoryStockPanel
            inventory={inventory}
            isHydrating={isHydrating}
            onAdjustStock={adjustStock}
            onSetStockQuantity={setStockQuantity}
            onSubmitBatchUpdate={submitBatchUpdate}
            onAddCustomItem={addCustomItem}
          />
        ) : (
          <SyncQueueViewer
            queue={queue}
            networkStatus={networkStatus}
            syncState={syncState}
            onSyncNow={() => void syncNow()}
            onRetryItem={(key) => void retryItem(key)}
            onRemoveItem={(key) => void removeQueueItem(key)}
            onClearSynced={() =>
              void clearQueueByStatus(['synced', 'duplicate_skipped'])
            }
            onClearFailed={() => void clearQueueByStatus(['failed', 'conflict'])}
          />
        )}
      </div>
    </div>
  );
};
