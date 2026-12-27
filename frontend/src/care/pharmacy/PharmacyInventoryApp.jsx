import React, { useState } from 'react';
import { getCareSession } from '../adapters/authAdapter';
import { InventoryStockPanel } from './InventoryStockPanel';
import { PharmacySyncStatusBar } from './PharmacySyncStatusBar';
import { PharmacyTransferPanel } from './PharmacyTransferPanel';
import { RestockForecastPanel } from './RestockForecastPanel';
import { SyncQueueViewer } from './SyncQueueViewer';
import { usePharmacyOfflineSync } from './usePharmacyOfflineSync';

export function PharmacyInventoryApp({ initialSeed, facilityLabel }) {
  const [tab, setTab] = useState('stock');
  const session = getCareSession();
  const displayFacility = facilityLabel ?? session?.displayName ?? session?.name ?? null;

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
    editAndResubmitItem,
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
        <header className="flex flex-col gap-2 border-b border-slate-200 pb-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-teal-700">
              Offline-First Pharmacy PWA
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
              Inventory, Forecasts &amp; Stock Sharing
            </h1>
            <p className="mt-0.5 text-sm text-slate-600">
              Manage canonical OTC &amp; lab counts offline, review 7-to-14-day restock buffers, and coordinate nearby surplus transfers.
            </p>
          </div>
          {displayFacility && (
            <span className="inline-flex shrink-0 items-center self-start rounded-full border border-slate-200 bg-white px-3.5 py-1.5 text-xs font-medium text-slate-700 shadow-sm sm:self-auto">
              Facility:{' '}
              <strong className="ml-1 text-slate-900">{displayFacility}</strong>
            </span>
          )}
        </header>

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

        {/* 3 Mobile-friendly navigation tabs */}
        <div
          className="grid grid-cols-3 gap-1.5 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-sm sm:inline-grid sm:w-auto"
          role="tablist"
          aria-label="Pharmacy workspace sections"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'stock'}
            onClick={() => setTab('stock')}
            className={`rounded-xl px-3 py-2 text-xs font-semibold transition sm:px-4 sm:text-sm ${
              tab === 'stock'
                ? 'bg-teal-600 text-white shadow-sm'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            Stock &amp; Daily Log
            {(lowStockCount > 0 || attentionCount > 0) && (
              <span
                className={`ml-1.5 rounded-full px-1.5 py-0.5 text-[10px] font-bold ${
                  tab === 'stock'
                    ? 'bg-white/20 text-white'
                    : attentionCount > 0
                      ? 'bg-indigo-100 text-indigo-900'
                      : 'bg-amber-100 text-amber-900'
                }`}
              >
                {attentionCount > 0 ? attentionCount : `${lowStockCount} low`}
              </span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={tab === 'forecast'}
            onClick={() => setTab('forecast')}
            className={`rounded-xl px-3 py-2 text-xs font-semibold transition sm:px-4 sm:text-sm ${
              tab === 'forecast'
                ? 'bg-teal-600 text-white shadow-sm'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            Restock Forecast
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={tab === 'transfers'}
            onClick={() => setTab('transfers')}
            className={`rounded-xl px-3 py-2 text-xs font-semibold transition sm:px-4 sm:text-sm ${
              tab === 'transfers'
                ? 'bg-teal-600 text-white shadow-sm'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            Stock Sharing
          </button>
        </div>

        {tab === 'stock' && (
          <div className="space-y-5">
            <InventoryStockPanel
              inventory={inventory}
              isHydrating={isHydrating}
              onAdjustStock={adjustStock}
              onSetStockQuantity={setStockQuantity}
              onSubmitBatchUpdate={submitBatchUpdate}
              onAddCustomItem={addCustomItem}
            />

            <SyncQueueViewer
              queue={queue}
              networkStatus={networkStatus}
              syncState={syncState}
              onSyncNow={() => void syncNow()}
              onRetryItem={(key) => void retryItem(key)}
              onEditAndResubmit={(key, signals, date) =>
                void editAndResubmitItem(key, signals, date)
              }
              onRemoveItem={(key) => void removeQueueItem(key)}
              onClearSynced={() =>
                void clearQueueByStatus(['synced', 'duplicate_skipped'])
              }
              onClearFailed={() => void clearQueueByStatus(['failed', 'conflict'])}
            />
          </div>
        )}

        {tab === 'forecast' && (
          <RestockForecastPanel networkStatus={networkStatus} />
        )}

        {tab === 'transfers' && (
          <PharmacyTransferPanel networkStatus={networkStatus} />
        )}
      </div>
    </div>
  );
}

export default PharmacyInventoryApp;
