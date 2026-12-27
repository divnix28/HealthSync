import React from 'react';
import { formatDateTime } from '../patient/utils';
import type {
  NetworkStatus,
  PharmacySyncQueueRecord,
  QueueItemStatus,
  SyncEngineState,
} from './types';

export interface SyncQueueViewerProps {
  queue: PharmacySyncQueueRecord[];
  networkStatus: NetworkStatus;
  syncState: SyncEngineState;
  onSyncNow: () => void;
  onRetryItem: (idempotencyKey: string) => void;
  onRemoveItem: (idempotencyKey: string) => void;
  onClearSynced: () => void;
  onClearFailed: () => void;
}

const STATUS_BADGE: Record<QueueItemStatus, { label: string; className: string }> = {
  pending: { label: 'Pending', className: 'bg-indigo-100 text-indigo-900' },
  syncing: { label: 'Syncing…', className: 'bg-sky-100 text-sky-900' },
  synced: { label: 'Synced', className: 'bg-emerald-100 text-emerald-900' },
  duplicate_skipped: {
    label: 'Duplicate skipped',
    className: 'bg-slate-200 text-slate-800',
  },
  quarantined: {
    label: 'Flagged outlier',
    className: 'bg-amber-100 text-amber-950',
  },
  conflict: { label: 'Conflict', className: 'bg-rose-100 text-rose-900' },
  failed: { label: 'Failed', className: 'bg-rose-100 text-rose-900' },
};

export const SyncQueueViewer: React.FC<SyncQueueViewerProps> = ({
  queue,
  networkStatus,
  syncState,
  onSyncNow,
  onRetryItem,
  onRemoveItem,
  onClearSynced,
  onClearFailed,
}) => {
  const pendingCount = queue.filter((i) => i.status === 'pending').length;
  const syncedCount = queue.filter(
    (i) => i.status === 'synced' || i.status === 'duplicate_skipped',
  ).length;
  const failedCount = queue.filter(
    (i) => i.status === 'failed' || i.status === 'conflict',
  ).length;

  return (
    <section
      aria-label="Pending offline sync queue"
      className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5"
    >
      <div className="flex flex-col gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Offline Sync Queue
          </h2>
          <p className="mt-0.5 text-xs text-slate-600">
            Every update carries a unique idempotency key so retries never double-count inventory or surveillance signals.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onSyncNow}
            disabled={
              syncState === 'syncing' ||
              networkStatus === 'offline' ||
              pendingCount === 0
            }
            className="rounded-xl bg-teal-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-teal-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {syncState === 'syncing' ? 'Syncing…' : `Sync Now (${pendingCount})`}
          </button>
          {syncedCount > 0 && (
            <button
              type="button"
              onClick={onClearSynced}
              className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Clear synced ({syncedCount})
            </button>
          )}
          {failedCount > 0 && (
            <button
              type="button"
              onClick={onClearFailed}
              className="rounded-xl border border-rose-300 bg-white px-3 py-2 text-xs font-medium text-rose-700 hover:bg-rose-50"
            >
              Clear failed ({failedCount})
            </button>
          )}
        </div>
      </div>

      {queue.length === 0 ? (
        <div className="mt-4 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-10 text-center">
          <p className="text-sm font-medium text-slate-700">
            Sync queue is empty.
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Stock changes made offline or online will appear here with their live sync status.
          </p>
        </div>
      ) : (
        <ul className="mt-4 space-y-3">
          {queue.map((item) => {
            const badge = STATUS_BADGE[item.status];
            const canRetry =
              item.status === 'failed' ||
              item.status === 'conflict' ||
              (item.status === 'pending' && networkStatus === 'online');

            return (
              <li
                key={item.idempotency_key}
                className="rounded-xl border border-slate-200 bg-slate-50/70 p-4"
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                      <span className="text-xs text-slate-500">
                        Date: {item.record_date}
                      </span>
                      {item.attempts > 0 && (
                        <span className="text-[11px] text-slate-500">
                          Attempts: {item.attempts}
                        </span>
                      )}
                    </div>

                    <p className="text-sm font-semibold text-slate-900">
                      {item.label}
                    </p>

                    <p className="truncate font-mono text-[10px] text-slate-500">
                      Key: {item.idempotency_key} · Queued {formatDateTime(item.created_at)}
                    </p>

                    {item.last_error && (
                      <p
                        className={`mt-1 text-xs ${
                          item.status === 'duplicate_skipped'
                            ? 'text-slate-600'
                            : item.status === 'quarantined'
                              ? 'text-amber-900'
                              : 'text-rose-800'
                        }`}
                      >
                        {item.last_error}
                      </p>
                    )}

                    {item.quarantined_metrics.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1.5">
                        {item.quarantined_metrics.map((detail) => (
                          <span
                            key={`${detail.metric}-${detail.value}`}
                            className="rounded-md bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-950 ring-1 ring-amber-200"
                          >
                            {detail.metric}: {detail.value}
                            {typeof detail.modified_z_score === 'number'
                              ? ` (z=${detail.modified_z_score.toFixed(1)})`
                              : ''}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {canRetry && (
                      <button
                        type="button"
                        onClick={() => onRetryItem(item.idempotency_key)}
                        disabled={syncState === 'syncing'}
                        className="rounded-lg border border-teal-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-teal-800 hover:bg-teal-50 disabled:opacity-50"
                      >
                        Retry
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onRemoveItem(item.idempotency_key)}
                      disabled={item.status === 'syncing'}
                      className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                    >
                      Clear
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};
