import React from 'react';
import { formatDateTime } from '../patient/utils';
import type { SyncFlushSummary } from './syncEngine';
import type { NetworkStatus, SyncEngineState } from './types';

export interface PharmacySyncStatusBarProps {
  networkStatus: NetworkStatus;
  syncState: SyncEngineState;
  pendingCount: number;
  conflictCount: number;
  failedCount: number;
  storeBackend: 'indexeddb' | 'memory';
  lastSyncedAt: string | null;
  lastSummary: SyncFlushSummary | null;
  onSyncNow: () => void;
}

export const PharmacySyncStatusBar: React.FC<PharmacySyncStatusBarProps> = ({
  networkStatus,
  syncState,
  pendingCount,
  conflictCount,
  failedCount,
  storeBackend,
  lastSyncedAt,
  lastSummary,
  onSyncNow,
}) => {
  const isOnline = networkStatus === 'online';
  const isSyncing = syncState === 'syncing';
  const attentionCount = conflictCount + failedCount;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`rounded-2xl border p-4 shadow-sm transition ${
        !isOnline
          ? 'border-amber-300 bg-amber-50'
          : attentionCount > 0
            ? 'border-rose-200 bg-rose-50/70'
            : 'border-slate-200 bg-white'
      }`}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          {/* Online / Offline badge */}
          <span
            className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold ${
              isOnline
                ? 'bg-emerald-100 text-emerald-900'
                : 'bg-amber-200 text-amber-950'
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                isOnline ? 'bg-emerald-600' : 'bg-amber-700'
              }`}
              aria-hidden="true"
            />
            {isOnline ? 'Online' : 'Offline Mode'}
          </span>

          {/* Syncing badge */}
          {isSyncing && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-sky-100 px-3 py-1 text-xs font-semibold text-sky-900">
              <span
                className="h-3 w-3 animate-spin rounded-full border-2 border-sky-300 border-t-sky-700"
                aria-hidden="true"
              />
              Syncing…
            </span>
          )}

          {/* Pending count badge */}
          <span
            className={`inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold ${
              pendingCount > 0
                ? 'bg-indigo-100 text-indigo-900'
                : 'bg-slate-100 text-slate-600'
            }`}
          >
            {pendingCount} pending
          </span>

          {/* Conflicts / failures badge */}
          {attentionCount > 0 && (
            <span className="inline-flex items-center rounded-full bg-rose-100 px-3 py-1 text-xs font-semibold text-rose-900">
              {attentionCount} needs review
            </span>
          )}

          <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600">
            Local store: {storeBackend === 'indexeddb' ? 'IndexedDB' : 'Memory fallback'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {lastSyncedAt && (
            <span className="text-[11px] text-slate-600">
              Last synced: {formatDateTime(lastSyncedAt)}
            </span>
          )}
          <button
            type="button"
            onClick={onSyncNow}
            disabled={isSyncing || !isOnline || pendingCount === 0}
            className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-teal-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSyncing ? 'Syncing…' : 'Sync Now'}
          </button>
        </div>
      </div>

      {!isOnline && (
        <p className="mt-2 text-xs text-amber-900">
          You are offline. All stock updates are saved immediately to this device and will sync automatically when connectivity returns.
        </p>
      )}

      {lastSummary && (
        <p
          className={`mt-2 text-xs font-medium ${
            lastSummary.conflicts > 0 || lastSummary.failed > 0
              ? 'text-rose-800'
              : lastSummary.quarantined > 0
                ? 'text-amber-900'
                : 'text-slate-600'
          }`}
        >
          {lastSummary.message}
        </p>
      )}
    </div>
  );
};
