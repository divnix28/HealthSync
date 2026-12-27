import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getCareWardId } from '../adapters/authAdapter';
import { todayIsoDate } from '../patient/utils';
import {
  CANONICAL_OTC_METRICS,
  CANONICAL_SURVEILLANCE_KEYS,
  createIdempotencyKey,
  slugifyItemKey,
} from './constants';
import { getPharmacyOfflineStore } from './offlineStore';
import { flushPharmacySyncQueue } from './syncEngine';

export function usePharmacyOfflineSync(options = {}) {
  const { initialSeed, autoSyncIntervalMs = 20_000 } = options;

  const [storeBackend, setStoreBackend] = useState('indexeddb');
  const [isHydrating, setIsHydrating] = useState(true);
  const [networkStatus, setNetworkStatus] = useState(() =>
    typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'online',
  );
  const [syncState, setSyncState] = useState('idle');
  const [inventory, setInventory] = useState([]);
  const [queue, setQueue] = useState([]);
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const [lastSummary, setLastSummary] = useState(null);

  const storeRef = useRef(null);
  const isFlushingRef = useRef(false);
  const networkRef = useRef(networkStatus);

  useEffect(() => {
    networkRef.current = networkStatus;
  }, [networkStatus]);

  const reloadFromStore = useCallback(async (store) => {
    const [nextInv, nextQueue] = await Promise.all([
      store.listInventory(),
      store.listQueue(),
    ]);
    setInventory(nextInv);
    setQueue(nextQueue);
    return { nextInv, nextQueue };
  }, []);

  const syncNow = useCallback(
    async (onlyKeys) => {
      const store = storeRef.current ?? (await getPharmacyOfflineStore());
      storeRef.current = store;

      if (isFlushingRef.current) return null;
      if (networkRef.current === 'offline') {
        const offlineMsg = {
          attempted: 0,
          synced: 0,
          duplicates: 0,
          quarantined: 0,
          conflicts: 0,
          failed: 0,
          offlineOrDeferred: true,
          message:
            'Currently offline. Pending changes will auto-sync when connectivity returns.',
        };
        setLastSummary(offlineMsg);
        return offlineMsg;
      }

      isFlushingRef.current = true;
      setSyncState('syncing');
      try {
        const summary = await flushPharmacySyncQueue(store, {
          onlyKeys,
          wardId: getCareWardId(),
        });
        setLastSummary(summary);
        if (summary.synced > 0 || summary.duplicates > 0) {
          setLastSyncedAt(new Date().toISOString());
        }
        setSyncState(
          summary.failed > 0 || summary.conflicts > 0 ? 'error' : 'idle',
        );
        await reloadFromStore(store);
        return summary;
      } finally {
        isFlushingRef.current = false;
      }
    },
    [reloadFromStore],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const store = await getPharmacyOfflineStore();
      if (cancelled) return;
      storeRef.current = store;
      setStoreBackend(store.backend);
      await store.seedDefaultInventoryIfEmpty(initialSeed);
      const { nextQueue } = await reloadFromStore(store);
      if (cancelled) return;
      setIsHydrating(false);

      if (
        networkRef.current === 'online' &&
        nextQueue.some((item) => item.status === 'pending')
      ) {
        void syncNow();
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [initialSeed, reloadFromStore, syncNow]);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const handleOnline = () => {
      setNetworkStatus('online');
      networkRef.current = 'online';
      void syncNow();
    };
    const handleOffline = () => {
      setNetworkStatus('offline');
      networkRef.current = 'offline';
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [syncNow]);

  const pendingCount = useMemo(
    () => queue.filter((item) => item.status === 'pending').length,
    [queue],
  );
  const syncingCount = useMemo(
    () => queue.filter((item) => item.status === 'syncing').length,
    [queue],
  );
  const conflictCount = useMemo(
    () =>
      queue.filter(
        (item) => item.status === 'conflict' || item.status === 'quarantined',
      ).length,
    [queue],
  );
  const failedCount = useMemo(
    () => queue.filter((item) => item.status === 'failed').length,
    [queue],
  );

  useEffect(() => {
    if (networkStatus !== 'online' || pendingCount === 0 || autoSyncIntervalMs <= 0) {
      return;
    }
    const timer = window.setInterval(() => {
      void syncNow();
    }, autoSyncIntervalMs);
    return () => window.clearInterval(timer);
  }, [autoSyncIntervalMs, networkStatus, pendingCount, syncNow]);

  const enqueueAndPersist = useCallback(
    async (updatedItems, inventoryOnHand, label, signals, recordDate) => {
      const store = storeRef.current ?? (await getPharmacyOfflineStore());
      storeRef.current = store;

      const nowIso = new Date().toISOString();
      const dateStr = recordDate || todayIsoDate();
      const wardId = getCareWardId();

      const canonicalSignals = {};
      for (const k of CANONICAL_SURVEILLANCE_KEYS) {
        canonicalSignals[k] = Math.max(0, Math.floor(Number(signals?.[k] ?? 0)));
      }

      const entry = {
        record_date: dateStr,
        ...(wardId ? { ward_id: wardId } : {}),
        ...canonicalSignals,
        inventory_on_hand: inventoryOnHand,
      };

      // Deterministic idempotency key derived from ward, date, signals, stock, and timestamp bucket
      const signature = JSON.stringify({
        wardId: wardId || 'unscoped',
        dateStr,
        canonicalSignals,
        inventoryOnHand,
        ts: nowIso,
      });
      const key = createIdempotencyKey('phm', signature);
      entry.idempotency_key = key;

      const record = {
        idempotency_key: key,
        record_date: dateStr,
        label,
        entry,
        status: 'pending',
        attempts: 0,
        is_outlier: false,
        cold_start: false,
        last_error: null,
        last_server_status: null,
        quarantined_metrics: [],
        created_at: nowIso,
        updated_at: nowIso,
        synced_at: null,
      };

      if (updatedItems.length > 0) {
        await store.putInventoryItems(updatedItems);
      }
      await store.putQueueItem(record);
      await reloadFromStore(store);

      if (networkRef.current === 'online') {
        void syncNow();
      }
    },
    [reloadFromStore, syncNow],
  );

  const setStockQuantity = useCallback(
    async (itemKey, nextQuantity) => {
      const clamped = Math.max(0, Math.floor(Number.isFinite(nextQuantity) ? nextQuantity : 0));
      const target = inventory.find((i) => i.item_key === itemKey);
      if (!target || target.quantity === clamped) return;

      const delta = clamped - target.quantity;
      const updated = {
        ...target,
        quantity: clamped,
        updated_at: new Date().toISOString(),
        dirty: true,
      };

      // Decrements represent dispensed OTC sales mapped to canonical surveillance column
      const signals = {};
      if (
        delta < 0 &&
        target.surveillance_metric &&
        CANONICAL_OTC_METRICS.includes(target.surveillance_metric)
      ) {
        signals[target.surveillance_metric] = Math.abs(delta);
      }

      const sign = delta > 0 ? `+${delta}` : `${delta}`;
      const mappedNote =
        delta < 0 && target.surveillance_metric && target.surveillance_metric !== 'none'
          ? ` → logged ${Math.abs(delta)} to ${target.surveillance_metric}`
          : '';

      await enqueueAndPersist(
        [updated],
        { [target.item_key]: clamped },
        `${target.generic_name}: ${target.quantity} → ${clamped} (${sign} ${target.unit})${mappedNote}`,
        signals,
      );
    },
    [enqueueAndPersist, inventory],
  );

  const adjustStock = useCallback(
    async (itemKey, delta) => {
      const target = inventory.find((i) => i.item_key === itemKey);
      if (!target) return;
      await setStockQuantity(itemKey, target.quantity + delta);
    },
    [inventory, setStockQuantity],
  );

  const submitBatchUpdate = useCallback(
    async (input) => {
      const nowIso = new Date().toISOString();
      const updatedItems = [];
      const inventoryOnHand = {};

      // Start from explicitly supplied canonical daily signals
      const mergedSignals = {};
      for (const k of CANONICAL_SURVEILLANCE_KEYS) {
        mergedSignals[k] = Math.max(0, Math.floor(Number(input.signals?.[k] ?? 0)));
      }

      for (const [key, rawQty] of Object.entries(input.stockUpdates ?? {})) {
        const target = inventory.find((i) => i.item_key === key);
        if (!target) continue;
        const clamped = Math.max(0, Math.floor(Number.isFinite(rawQty) ? rawQty : 0));
        inventoryOnHand[key] = clamped;
        if (clamped !== target.quantity) {
          updatedItems.push({
            ...target,
            quantity: clamped,
            updated_at: nowIso,
            dirty: true,
          });
          // Only auto-increment OTC metric when pharmacist did not pass explicit OTC counts
          if (
            !input.signals &&
            clamped < target.quantity &&
            target.surveillance_metric &&
            CANONICAL_OTC_METRICS.includes(target.surveillance_metric)
          ) {
            mergedSignals[target.surveillance_metric] += target.quantity - clamped;
          }
        }
      }

      const itemCount = Object.keys(inventoryOnHand).length;
      const hasSignals = CANONICAL_SURVEILLANCE_KEYS.some((k) => mergedSignals[k] > 0);
      const label =
        input.label?.trim() ||
        `Batch log: ${itemCount} stock item${itemCount === 1 ? '' : 's'}${hasSignals ? ' + canonical OTC/lab counts' : ''}`;

      await enqueueAndPersist(
        updatedItems,
        inventoryOnHand,
        label,
        mergedSignals,
        input.recordDate,
      );
    },
    [enqueueAndPersist, inventory],
  );

  const addCustomItem = useCallback(
    async (input) => {
      const store = storeRef.current ?? (await getPharmacyOfflineStore());
      storeRef.current = store;

      const baseKey = slugifyItemKey(input.generic_name);
      let finalKey = baseKey;
      let suffix = 2;
      while (inventory.some((item) => item.item_key === finalKey)) {
        finalKey = `${baseKey}_${suffix}`;
        suffix += 1;
      }

      const mapping =
        input.surveillance_metric &&
        CANONICAL_OTC_METRICS.includes(input.surveillance_metric)
          ? input.surveillance_metric
          : 'none';

      const record = {
        item_key: finalKey,
        generic_name: input.generic_name.trim(),
        unit: input.unit.trim() || 'units',
        category: input.category,
        surveillance_metric: mapping,
        quantity: Math.max(0, Math.floor(input.quantity)),
        low_stock_threshold: Math.max(1, Math.floor(input.low_stock_threshold)),
        updated_at: new Date().toISOString(),
        dirty: true,
      };

      await enqueueAndPersist(
        [record],
        { [record.item_key]: record.quantity },
        `Added ${record.generic_name}: ${record.quantity} ${record.unit} (mapping: ${mapping})`,
      );
      return record;
    },
    [enqueueAndPersist, inventory],
  );

  /**
   * Edit a quarantined/failed entry's canonical OTC/lab counts and resubmit as
   * a fresh idempotent log entry (never loops infinitely on the old outlier key).
   */
  const editAndResubmitItem = useCallback(
    async (oldIdempotencyKey, correctedSignals, correctedRecordDate) => {
      const store = storeRef.current ?? (await getPharmacyOfflineStore());
      storeRef.current = store;

      const existing = queue.find((item) => item.idempotency_key === oldIdempotencyKey);
      if (!existing) return;

      await store.deleteQueueItem(oldIdempotencyKey);
      await enqueueAndPersist(
        [],
        existing.entry.inventory_on_hand ?? {},
        `Corrected & resubmitted: ${existing.label}`,
        correctedSignals,
        correctedRecordDate || existing.record_date,
      );
    },
    [enqueueAndPersist, queue],
  );

  const retryItem = useCallback(
    async (idempotencyKey) => {
      const store = storeRef.current ?? (await getPharmacyOfflineStore());
      storeRef.current = store;

      const existing = queue.find((item) => item.idempotency_key === idempotencyKey);
      if (!existing) return;
      await store.putQueueItem({
        ...existing,
        status: 'pending',
        last_error: null,
        updated_at: new Date().toISOString(),
      });
      await reloadFromStore(store);
      if (networkRef.current === 'online') {
        await syncNow([idempotencyKey]);
      }
    },
    [queue, reloadFromStore, syncNow],
  );

  const removeQueueItem = useCallback(
    async (idempotencyKey) => {
      const store = storeRef.current ?? (await getPharmacyOfflineStore());
      storeRef.current = store;
      await store.deleteQueueItem(idempotencyKey);
      await reloadFromStore(store);
    },
    [reloadFromStore],
  );

  const clearQueueByStatus = useCallback(
    async (statuses) => {
      const store = storeRef.current ?? (await getPharmacyOfflineStore());
      storeRef.current = store;
      const toDelete = queue
        .filter((item) => statuses.includes(item.status))
        .map((item) => item.idempotency_key);
      await store.deleteQueueItems(toDelete);
      await reloadFromStore(store);
    },
    [queue, reloadFromStore],
  );

  return {
    storeBackend,
    isHydrating,
    networkStatus,
    syncState,
    pendingCount,
    syncingCount,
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
  };
}
