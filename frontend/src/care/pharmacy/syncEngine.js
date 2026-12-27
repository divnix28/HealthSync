/**
 * Offline Queue Sync Engine for the Pharmacy PWA.
 *
 * Flushes pending IndexedDB entries in an idempotent batch to
 * `POST /api/v1/pharmacy/daily-log`, strictly aligned to Member 1's locked
 * `/contracts/analytics_schema.md`:
 *  - Exact 8 canonical surveillance keys:
 *    `otc_paracetamol`, `otc_ors`, `otc_inhalers`, `otc_antibiotics`,
 *    `lab_tests_total`, `lab_positive_dengue`, `lab_positive_respiratory`,
 *    `lab_positive_waterborne`
 *  - `record_date` in ISO `YYYY-MM-DD` format
 *  - `ward_id` from authenticated pharmacy profile (never hardcoded)
 *  - Deterministic client `idempotency_key`
 *
 * Handles Member 1 `sanitizer.py` quarantine responses cleanly:
 *  - Recognizes `is_outlier`, `reason`, `modified_z_score`, and `cold_start`
 *  - Marks quarantined entries distinctly for pharmacist edit & resubmit
 *  - NEVER leaves quarantined entries in an infinite auto-retry loop
 */

import { ApiError } from '../adapters/apiClient';
import { getCareWardId } from '../adapters/authAdapter';
import { submitPharmacyDailyLog } from '../adapters/careApi';
import { todayIsoDate } from '../patient/utils';
import { CANONICAL_SURVEILLANCE_KEYS } from './constants';

function buildCleanEntry(entry, fallbackWardId) {
  const payload = {
    idempotency_key: entry.idempotency_key,
    record_date: entry.record_date || todayIsoDate(),
    inventory_on_hand: entry.inventory_on_hand ?? {},
  };

  for (const key of CANONICAL_SURVEILLANCE_KEYS) {
    payload[key] = Math.max(0, Math.floor(Number(entry[key] ?? 0)));
  }

  const wardId = (entry.ward_id && String(entry.ward_id).trim()) || fallbackWardId;
  if (wardId) {
    payload.ward_id = String(wardId).trim();
  }
  return payload;
}

function normalizeQuarantineDetail(detail) {
  return {
    metric: String(detail.metric ?? ''),
    value: Number(detail.value ?? 0),
    status: detail.status ?? (detail.is_outlier ? 'quarantined' : 'accepted'),
    is_outlier: Boolean(detail.is_outlier || detail.status === 'quarantined'),
    reason: typeof detail.reason === 'string' ? detail.reason : null,
    modified_z_score:
      typeof detail.modified_z_score === 'number' && Number.isFinite(detail.modified_z_score)
        ? detail.modified_z_score
        : null,
    baseline_median:
      typeof detail.baseline_median === 'number' && Number.isFinite(detail.baseline_median)
        ? detail.baseline_median
        : null,
    cold_start: Boolean(detail.cold_start),
  };
}

function extractQuarantinedDetails(result) {
  const rawList = Array.isArray(result.quarantined_metrics) && result.quarantined_metrics.length > 0
    ? result.quarantined_metrics
    : Array.isArray(result.signal_results)
      ? result.signal_results.filter((d) => d?.is_outlier || d?.status === 'quarantined')
      : [];
  return rawList.map(normalizeQuarantineDetail);
}

function mapResultToQueueStatus(result) {
  if (result.is_outlier) return 'quarantined';
  switch (result.status) {
    case 'accepted':
      return 'synced';
    case 'duplicate_skipped':
      return 'duplicate_skipped';
    case 'quarantined':
    case 'partial_quarantine':
      return 'quarantined';
    default:
      return result.quarantined_metrics?.length ? 'quarantined' : 'synced';
  }
}

export async function flushPharmacySyncQueue(store, options = {}) {
  const allItems = await store.listQueue();
  const candidates = allItems.filter((item) => {
    if (options.onlyKeys && !options.onlyKeys.includes(item.idempotency_key)) {
      return false;
    }
    if (item.status === 'pending') return true;
    // Never auto-retry quarantined items; allow explicit single-item retry only
    if (options.onlyKeys && (item.status === 'failed' || item.status === 'conflict')) {
      return true;
    }
    return false;
  });

  if (candidates.length === 0) {
    return {
      attempted: 0,
      synced: 0,
      duplicates: 0,
      quarantined: 0,
      conflicts: 0,
      failed: 0,
      offlineOrDeferred: false,
      message: 'All stock updates are already up to date.',
    };
  }

  const ordered = [...candidates].sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
  );

  const startIso = new Date().toISOString();
  const syncingRecords = ordered.map((item) => ({
    ...item,
    status: 'syncing',
    attempts: item.attempts + 1,
    updated_at: startIso,
  }));
  await store.putQueueItems(syncingRecords);

  const authWardId = options.wardId ?? getCareWardId();
  const batchEntries = ordered.map((item) => buildCleanEntry(item.entry, authWardId));

  try {
    const response = await submitPharmacyDailyLog(
      { entries: batchEntries },
      options.signal,
    );

    const resultsByKey = new Map();
    for (const res of response?.results ?? []) {
      resultsByKey.set(res.idempotency_key, res);
    }

    const doneIso = new Date().toISOString();
    const updatedRecords = [];
    const cleanItemKeys = new Set();

    let synced = 0;
    let duplicates = 0;
    let quarantined = 0;
    let failed = 0;

    for (const item of syncingRecords) {
      const serverRes = resultsByKey.get(item.idempotency_key);
      if (!serverRes) {
        failed += 1;
        updatedRecords.push({
          ...item,
          status: 'failed',
          last_error: 'Server did not return a confirmation for this log entry.',
          updated_at: doneIso,
        });
        continue;
      }

      const nextStatus = mapResultToQueueStatus(serverRes);
      const qMetrics = extractQuarantinedDetails(serverRes);
      const hasColdStart =
        Boolean(serverRes.cold_start) || qMetrics.some((m) => m.cold_start);

      if (nextStatus === 'synced') synced += 1;
      else if (nextStatus === 'duplicate_skipped') duplicates += 1;
      else if (nextStatus === 'quarantined') quarantined += 1;

      if (
        serverRes.inventory_updated ||
        nextStatus === 'synced' ||
        nextStatus === 'duplicate_skipped'
      ) {
        for (const key of Object.keys(item.entry.inventory_on_hand ?? {})) {
          cleanItemKeys.add(key);
        }
      }

      const fallbackReason =
        qMetrics.find((m) => m.reason)?.reason ??
        'One or more counts looked unusual and were quarantined to protect forecasting accuracy. Please review and resubmit if needed.';

      updatedRecords.push({
        ...item,
        status: nextStatus,
        is_outlier: nextStatus === 'quarantined' || Boolean(serverRes.is_outlier),
        cold_start: hasColdStart,
        last_server_status: serverRes.status,
        last_error:
          nextStatus === 'quarantined'
            ? serverRes.reason ?? fallbackReason
            : nextStatus === 'duplicate_skipped'
              ? serverRes.reason ?? 'Already synced earlier; skipped safely.'
              : null,
        quarantined_metrics: qMetrics,
        updated_at: doneIso,
        synced_at: doneIso,
      });
    }

    await store.putQueueItems(updatedRecords);

    const remainingQueue = await store.listQueue();
    const stillDirtyKeys = new Set();
    for (const qItem of remainingQueue) {
      if (qItem.status === 'pending' || qItem.status === 'syncing') {
        for (const key of Object.keys(qItem.entry.inventory_on_hand ?? {})) {
          stillDirtyKeys.add(key);
        }
      }
    }
    const keysToClean = Array.from(cleanItemKeys).filter((k) => !stillDirtyKeys.has(k));
    await store.markInventoryItemsClean(keysToClean);

    const parts = [];
    if (synced > 0) parts.push(`${synced} synced`);
    if (duplicates > 0) parts.push(`${duplicates} duplicate${duplicates === 1 ? '' : 's'} skipped`);
    if (quarantined > 0) parts.push(`${quarantined} quarantined for review`);
    if (failed > 0) parts.push(`${failed} failed`);

    return {
      attempted: ordered.length,
      synced,
      duplicates,
      quarantined,
      conflicts: 0,
      failed,
      offlineOrDeferred: false,
      message: parts.length > 0 ? `Sync complete: ${parts.join(', ')}.` : 'Sync completed.',
    };
  } catch (err) {
    const errIso = new Date().toISOString();
    const isTransientNetworkError =
      !(err instanceof ApiError) ||
      err.status === 0 ||
      err.status === 502 ||
      err.status === 503 ||
      err.status === 504;

    if (isTransientNetworkError) {
      const reverted = syncingRecords.map((item) => ({
        ...item,
        status: 'pending',
        last_error:
          err instanceof ApiError
            ? err.detail
            : 'Network unavailable. Will auto-sync when connectivity returns.',
        updated_at: errIso,
      }));
      await store.putQueueItems(reverted);

      return {
        attempted: ordered.length,
        synced: 0,
        duplicates: 0,
        quarantined: 0,
        conflicts: 0,
        failed: 0,
        offlineOrDeferred: true,
        message: 'Offline or server unreachable. Updates remain safely queued in local storage.',
      };
    }

    const isConflict = err.status === 409;
    const statusValue = isConflict ? 'conflict' : 'failed';

    const errored = syncingRecords.map((item) => ({
      ...item,
      status: statusValue,
      last_error: err.detail,
      updated_at: errIso,
    }));
    await store.putQueueItems(errored);

    return {
      attempted: ordered.length,
      synced: 0,
      duplicates: 0,
      quarantined: 0,
      conflicts: isConflict ? ordered.length : 0,
      failed: isConflict ? 0 : ordered.length,
      offlineOrDeferred: false,
      message: isConflict ? `Sync conflict: ${err.detail}` : `Sync error: ${err.detail}`,
    };
  }
}
