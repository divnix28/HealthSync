import React, { useState } from 'react';
import { formatDateTime } from '../patient/utils';
import { CANONICAL_SURVEILLANCE_KEYS } from './constants';

const STATUS_BADGE = {
  pending: { label: 'Pending', className: 'bg-indigo-100 text-indigo-900' },
  syncing: { label: 'Syncing…', className: 'bg-sky-100 text-sky-900' },
  synced: { label: 'Synced', className: 'bg-emerald-100 text-emerald-900' },
  duplicate_skipped: {
    label: 'Duplicate skipped',
    className: 'bg-slate-200 text-slate-800',
  },
  quarantined: {
    label: 'Quarantined outlier',
    className: 'bg-amber-200 text-amber-950',
  },
  conflict: { label: 'Conflict (409)', className: 'bg-rose-100 text-rose-900' },
  failed: { label: 'Failed', className: 'bg-rose-100 text-rose-900' },
};

export function SyncQueueViewer({
  queue,
  networkStatus,
  syncState,
  onSyncNow,
  onRetryItem,
  onEditAndResubmit,
  onRemoveItem,
  onClearSynced,
  onClearFailed,
}) {
  const [editingKey, setEditingKey] = useState(null);
  const [draftSignals, setDraftSignals] = useState({});
  const [draftDate, setDraftDate] = useState('');
  const [editError, setEditError] = useState(null);

  const pendingCount = queue.filter((i) => i.status === 'pending').length;
  const syncedCount = queue.filter(
    (i) => i.status === 'synced' || i.status === 'duplicate_skipped',
  ).length;
  const failedCount = queue.filter(
    (i) => i.status === 'failed' || i.status === 'conflict',
  ).length;

  const startEdit = (item) => {
    const initial = {};
    for (const k of CANONICAL_SURVEILLANCE_KEYS) {
      initial[k] = Number(item.entry?.[k] ?? 0);
    }
    setDraftSignals(initial);
    setDraftDate(item.record_date);
    setEditError(null);
    setEditingKey(item.idempotency_key);
  };

  const handleResubmit = async (event, item) => {
    event.preventDefault();
    setEditError(null);
    const posSum =
      Number(draftSignals.lab_positive_dengue ?? 0) +
      Number(draftSignals.lab_positive_respiratory ?? 0) +
      Number(draftSignals.lab_positive_waterborne ?? 0);
    if (posSum > Number(draftSignals.lab_tests_total ?? 0)) {
      setEditError(
        'Sum of positive rapid-test counts cannot exceed lab_tests_total.',
      );
      return;
    }
    await onEditAndResubmit?.(item.idempotency_key, draftSignals, draftDate);
    setEditingKey(null);
  };

  return (
    <section
      aria-label="Pending offline sync queue"
      className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5"
    >
      <div className="flex flex-col gap-3 border-b border-slate-100 pb-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Offline Sync Queue &amp; Anomaly Quarantine
          </h2>
          <p className="mt-0.5 text-xs text-slate-600">
            Uses deterministic idempotency keys so retries never double-count. Quarantined outliers pause auto-retry until reviewed.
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
          <p className="text-sm font-medium text-slate-700">Sync queue is empty.</p>
          <p className="mt-1 text-xs text-slate-500">
            Stock changes and daily OTC/lab logs appear here with live sync &amp; quarantine status.
          </p>
        </div>
      ) : (
        <ul className="mt-4 space-y-3">
          {queue.map((item) => {
            const badge = STATUS_BADGE[item.status] ?? STATUS_BADGE.pending;
            const isQuarantined = item.status === 'quarantined' || item.is_outlier;
            const isEditing = editingKey === item.idempotency_key;
            const canRetry =
              item.status === 'failed' ||
              item.status === 'conflict' ||
              (item.status === 'pending' && networkStatus === 'online');

            return (
              <li
                key={item.idempotency_key}
                className={`rounded-xl border p-4 ${
                  isQuarantined
                    ? 'border-amber-300 bg-amber-50/70'
                    : 'border-slate-200 bg-slate-50/70'
                }`}
              >
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${badge.className}`}
                      >
                        {badge.label}
                      </span>
                      {item.cold_start && (
                        <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-amber-900 ring-1 ring-amber-300">
                          Cold-start baseline
                        </span>
                      )}
                      <span className="text-xs text-slate-500">
                        Date: {item.record_date}
                      </span>
                      {item.attempts > 0 && (
                        <span className="text-[11px] text-slate-500">
                          Attempts: {item.attempts}
                        </span>
                      )}
                    </div>

                    <p className="text-sm font-semibold text-slate-900">{item.label}</p>

                    <p className="truncate font-mono text-[10px] text-slate-500">
                      Key: {item.idempotency_key} · Queued {formatDateTime(item.created_at)}
                      {item.entry?.ward_id ? ` · Ward: ${item.entry.ward_id}` : ''}
                    </p>

                    {item.last_error && (
                      <p
                        className={`mt-1 text-xs ${
                          item.status === 'duplicate_skipped'
                            ? 'text-slate-600'
                            : isQuarantined
                              ? 'font-medium text-amber-950'
                              : 'text-rose-800'
                        }`}
                      >
                        {item.last_error}
                      </p>
                    )}

                    {Array.isArray(item.quarantined_metrics) &&
                      item.quarantined_metrics.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {item.quarantined_metrics.map((detail, idx) => (
                            <span
                              key={`${detail.metric}-${detail.value}-${idx}`}
                              className="rounded-md bg-white px-2 py-0.5 text-[11px] font-medium text-amber-950 ring-1 ring-amber-300"
                            >
                              <span className="font-mono">{detail.metric}</span>:{' '}
                              {detail.value}
                              {typeof detail.modified_z_score === 'number'
                                ? ` (z=${detail.modified_z_score.toFixed(1)})`
                                : ''}
                              {detail.cold_start ? ' · cold start' : ''}
                            </span>
                          ))}
                        </div>
                      )}
                  </div>

                  <div className="flex shrink-0 flex-wrap items-center gap-2">
                    {isQuarantined && onEditAndResubmit && (
                      <button
                        type="button"
                        onClick={() => (isEditing ? setEditingKey(null) : startEdit(item))}
                        className="rounded-lg border border-amber-400 bg-white px-2.5 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                      >
                        {isEditing ? 'Cancel Edit' : 'Edit & Resubmit'}
                      </button>
                    )}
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

                {isEditing && (
                  <form
                    onSubmit={(e) => void handleResubmit(e, item)}
                    className="mt-3 space-y-3 rounded-xl border border-amber-200 bg-white p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-900">
                        Correct typo spike &amp; resubmit (creates fresh idempotency key)
                      </span>
                      <input
                        type="date"
                        value={draftDate}
                        onChange={(e) => setDraftDate(e.target.value)}
                        className="rounded-lg border border-slate-300 px-2 py-1 text-xs"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                      {CANONICAL_SURVEILLANCE_KEYS.map((metricKey) => (
                        <div key={metricKey}>
                          <label className="block font-mono text-[10px] font-medium text-slate-600">
                            {metricKey}
                          </label>
                          <input
                            type="number"
                            min={0}
                            value={draftSignals[metricKey] ?? 0}
                            onChange={(e) => {
                              const val = Number.parseInt(e.target.value, 10);
                              setDraftSignals((prev) => ({
                                ...prev,
                                [metricKey]: Number.isNaN(val) ? 0 : Math.max(0, val),
                              }));
                            }}
                            className="mt-0.5 w-full rounded-lg border border-slate-300 px-2 py-1 text-xs font-semibold"
                          />
                        </div>
                      ))}
                    </div>
                    {editError && (
                      <p role="alert" className="text-xs font-medium text-rose-700">
                        {editError}
                      </p>
                    )}
                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingKey(null)}
                        className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700"
                      >
                        Cancel
                      </button>
                      <button
                        type="submit"
                        className="rounded-lg bg-amber-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-amber-700"
                      >
                        Resubmit Corrected Log
                      </button>
                    </div>
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
