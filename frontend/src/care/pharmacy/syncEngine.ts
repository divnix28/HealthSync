/**
 * Offline Queue Sync Engine for Pharmacy PWA.
 *
 * Flushes pending IndexedDB entries in an idempotent batch to
 * `POST /api/v1/pharmacy/daily-log`, reconciling:
 *  - `accepted` -> synced cleanly, clears `dirty` flag on acknowledged items
 *  - `duplicate_skipped` -> safely reconciled idempotent replay (marked duplicate_skipped)
 *  - `quarantined` / `partial_quarantine` -> surfaced clearly with anomaly reason
 *  - HTTP 409 / 403 / 422 -> marked `conflict` or `failed` for pharmacist review (no infinite retry)
 *  - Offline / network / 504 -> stays `pending` and auto-retries when back online
 */

import { ApiError } from '../adapters/apiClient';
import { submitPharmacyDailyLog } from '../adapters/careApi';
import type {
  PharmacyDailyLogEntry,
  PharmacyDailyLogResultItem,
} from '../adapters/types';
import type { PharmacyOfflineStore } from './offlineStore';
import type { PharmacySyncQueueRecord } from './types';

export interface SyncFlushSummary {
  attempted: number;
  synced: number;
  duplicates: number;
  quarantined: number;
  conflicts: number;
  failed: number;
  offlineOrDeferred: boolean;
  message: string;
}

function buildCleanEntry(entry: PharmacyDailyLogEntry): PharmacyDailyLogEntry {
  const payload: PharmacyDailyLogEntry = {
    idempotency_key: entry.idempotency_key,
    record_date: entry.record_date,
    otc_paracetamol: entry.otc_paracetamol ?? 0,
    otc_ors: entry.otc_ors ?? 0,
    otc_inhalers: entry.otc_inhalers ?? 0,
    otc_antibiotics: entry.otc_antibiotics ?? 0,
    lab_tests_total: entry.lab_tests_total ?? 0,
    lab_positive_dengue: entry.lab_positive_dengue ?? 0,
    lab_positive_respiratory: entry.lab_positive_respiratory ?? 0,
    lab_positive_waterborne: entry.lab_positive_waterborne ?? 0,
    inventory_on_hand: entry.inventory_on_hand ?? {},
  };
  if (entry.ward_id && entry.ward_id.trim()) {
    payload.ward_id = entry.ward_id.trim();
  }
  return payload;
}

function mapResultToQueueStatus(
  result: PharmacyDailyLogResultItem,
): PharmacySyncQueueRecord['status'] {
  switch (result.status) {
    case 'accepted':
      return 'synced';
    case 'duplicate_skipped':
      return 'duplicate_skipped';
    case 'quarantined':
    case 'partial_quarantine':
      return 'quarantined';
  }
}

export interface FlushQueueOptions {
  /** Optional subset of idempotency keys (used for single-item Retry). */
  onlyKeys?: string[];
  signal?: AbortSignal;
}

export async function flushPharmacySyncQueue(
  store: PharmacyOfflineStore,
  options: FlushQueueOptions = {},
): Promise<SyncFlushSummary> {
  const allItems = await store.listQueue();
  const candidates = allItems.filter((item) => {
    if (options.onlyKeys && !options.onlyKeys.includes(item.idempotency_key)) {
      return false;
    }
    return item.status === 'pending' || (Boolean(options.onlyKeys) && (item.status === 'failed' || item.status === 'conflict'));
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

  // Oldest-first ordering so sequential snapshots replay deterministically
  const ordered = [...candidates].sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime(),
  );

  // Mark batch as syncing in IndexedDB so UI reflects active progress
  const startIso = new Date().toISOString();
  const syncingRecords: PharmacySyncQueueRecord[] = ordered.map((item) => ({
    ...item,
    status: 'syncing',
    attempts: item.attempts + 1,
    updated_at: startIso,
  }));
  await store.putQueueItems(syncingRecords);

  const batchEntries = ordered.map((item) => buildCleanEntry(item.entry));

  try {
    const response = await submitPharmacyDailyLog(
      { entries: batchEntries },
      options.signal,
    );

    const resultsByKey = new Map<string, PharmacyDailyLogResultItem>();
    for (const res of response.results) {
      resultsByKey.set(res.idempotency_key, res);
    }

    const doneIso = new Date().toISOString();
    const updatedRecords: PharmacySyncQueueRecord[] = [];
    const cleanItemKeys = new Set<string>();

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

      updatedRecords.push({
        ...item,
        status: nextStatus,
        last_server_status: serverRes.status,
        last_error:
          nextStatus === 'quarantined'
            ? serverRes.reason ?? 'One or more counts were quarantined as statistical outliers.'
            : nextStatus === 'duplicate_skipped'
              ? serverRes.reason ?? 'Already synced earlier; skipped safely.'
              : null,
        quarantined_metrics: serverRes.quarantined_metrics ?? [],
        updated_at: doneIso,
        synced_at: doneIso,
      });
    }

    await store.putQueueItems(updatedRecords);

    // Clear dirty flags only for keys without newer pending mutations
    const remainingQueue = await store.listQueue();
    const stillDirtyKeys = new Set<string>();
    for (const qItem of remainingQueue) {
      if (qItem.status === 'pending' || qItem.status === 'syncing') {
        for (const key of Object.keys(qItem.entry.inventory_on_hand ?? {})) {
          stillDirtyKeys.add(key);
        }
      }
    }
    const keysToClean = Array.from(cleanItemKeys).filter((k) => !stillDirtyKeys.has(k));
    await store.markInventoryItemsClean(keysToClean);

    const parts: string[] = [];
    if (synced > 0) parts.push(`${synced} synced`);
    if (duplicates > 0) parts.push(`${duplicates} duplicate${duplicates === 1 ? '' : 's'} skipped`);
    if (quarantined > 0) parts.push(`${quarantined} flagged for review`);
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

    // Network loss / server unreachable / gateway timeout -> keep queued safely as pending
    const isTransientNetworkError =
      !(err instanceof ApiError) ||
      err.status === 0 ||
      err.status === 502 ||
      err.status === 503 ||
      err.status === 504;

    if (isTransientNetworkError) {
      const reverted: PharmacySyncQueueRecord[] = syncingRecords.map((item) => ({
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

    // Conflict (409) or permanent client error (403/422) -> mark for manual review
    const isConflict = err.status === 409;
    const statusValue: PharmacySyncQueueRecord['status'] = isConflict
      ? 'conflict'
      : 'failed';

    const errored: PharmacySyncQueueRecord[] = syncingRecords.map((item) => ({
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
      message: isConflict
        ? `Sync conflict: ${err.detail}`
        : `Sync error: ${err.detail}`,
    };
  }
}
