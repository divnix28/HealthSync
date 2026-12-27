import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { todayIsoDate } from '../patient/utils';
import { getPharmacyOfflineStore, type PharmacyOfflineStore } from './offlineStore';
import { flushPharmacySyncQueue, type SyncFlushSummary } from './syncEngine';
import {
  createIdempotencyKey,
  slugifyItemKey,
  type DailySignalCounts,
  type InventoryItemRecord,
  type NetworkStatus,
  type PharmacySyncQueueRecord,
  type SupplyCategory,
  type SyncEngineState,
} from './types';

export interface AddCustomInventoryInput {
  generic_name: string;
  unit: string;
  category: SupplyCategory;
  quantity: number;
  low_stock_threshold: number;
}

export interface BatchUpdateInput {
  stockUpdates: Record<string, number>;
  signals?: Partial<DailySignalCounts>;
  recordDate?: string;
  label?: string;
}

export interface UsePharmacyOfflineSyncOptions {
  /** Optional custom starter inventory seed (zero hardcoded city/pharmacy names). */
  initialSeed?: Omit<InventoryItemRecord, 'updated_at' | 'dirty'>[];
  /** Auto-sync retry interval while online with pending items (ms). */
  autoSyncIntervalMs?: number;
}

export function usePharmacyOfflineSync(options: UsePharmacyOfflineSyncOptions = {}) {
  const { initialSeed, autoSyncIntervalMs = 20_000 } = options;

  const [storeBackend, setStoreBackend] = useState<'indexeddb' | 'memory'>('indexeddb');
  const [isHydrating, setIsHydrating] = useState(true);
  const [networkStatus, setNetworkStatus] = useState<NetworkStatus>(() =>
    typeof navigator !== 'undefined' && navigator.onLine === false ? 'offline' : 'online',
  );
  const [syncState, setSyncState] = useState<SyncEngineState>('idle');
  const [inventory, setInventory] = useState<InventoryItemRecord[]>([]);
  const [queue, setQueue] = useState<PharmacySyncQueueRecord[]>([]);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [lastSummary, setLastSummary] = useState<SyncFlushSummary | null>(null);

  const storeRef = useRef<PharmacyOfflineStore | null>(null);
  const isFlushingRef = useRef(false);
  const networkRef = useRef<NetworkStatus>(networkStatus);

  useEffect(() => {
    networkRef.current = networkStatus;
  }, [networkStatus]);

  const reloadFromStore = useCallback(async (store: PharmacyOfflineStore) => {
    const [nextInv, nextQueue] = await Promise.all([
      store.listInventory(),
      store.listQueue(),
    ]);
    setInventory(nextInv);
    setQueue(nextQueue);
    return { nextInv, nextQueue };
  }, []);

  const syncNow = useCallback(
    async (onlyKeys?: string[]): Promise<SyncFlushSummary | null> => {
      const store = storeRef.current ?? (await getPharmacyOfflineStore());
      storeRef.current = store;

      if (isFlushingRef.current) return null;
      if (networkRef.current === 'offline') {
        const offlineMsg: SyncFlushSummary = {
          attempted: 0,
          synced: 0,
          duplicates: 0,
          quarantined: 0,
          conflicts: 0,
          failed: 0,
          offlineOrDeferred: true,
          message: 'Currently offline. Pending changes will auto-sync when connectivity returns.',
        };
        setLastSummary(offlineMsg);
        return offlineMsg;
      }

      isFlushingRef.current = true;
      setSyncState('syncing');
      try {
        const summary = await flushPharmacySyncQueue(store, { onlyKeys });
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

  // Hydrate IndexedDB on mount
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

      // Trigger opportunistic auto-sync if already online with queued changes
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

  // Listen to browser online / offline events and auto-flush queue on reconnect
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

  // Periodic background retry while online with pending entries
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
    async (
      updatedItems: InventoryItemRecord[],
      inventoryOnHand: Record<string, number>,
      label: string,
      signals?: Partial<DailySignalCounts>,
      recordDate?: string,
    ) => {
      const store = storeRef.current ?? (await getPharmacyOfflineStore());
      storeRef.current = store;

      const nowIso = new Date().toISOString();
      const dateStr = recordDate || todayIsoDate();
      const key = createIdempotencyKey('phm');

      const record: PharmacySyncQueueRecord = {
        idempotency_key: key,
        record_date: dateStr,
        label,
        entry: {
          idempotency_key: key,
          record_date: dateStr,
          otc_paracetamol: Math.max(0, Math.floor(signals?.otc_paracetamol ?? 0)),
          otc_ors: Math.max(0, Math.floor(signals?.otc_ors ?? 0)),
          otc_inhalers: Math.max(0, Math.floor(signals?.otc_inhalers ?? 0)),
          otc_antibiotics: Math.max(0, Math.floor(signals?.otc_antibiotics ?? 0)),
          lab_tests_total: Math.max(0, Math.floor(signals?.lab_tests_total ?? 0)),
          lab_positive_dengue: Math.max(0, Math.floor(signals?.lab_positive_dengue ?? 0)),
          lab_positive_respiratory: Math.max(
            0,
            Math.floor(signals?.lab_positive_respiratory ?? 0),
          ),
          lab_positive_waterborne: Math.max(
            0,
            Math.floor(signals?.lab_positive_waterborne ?? 0),
          ),
          inventory_on_hand: inventoryOnHand,
        },
        status: 'pending',
        attempts: 0,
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

      // Flush immediately when online; stay safely queued when offline
      if (networkRef.current === 'online') {
        void syncNow();
      }
    },
    [reloadFromStore, syncNow],
  );

  const setStockQuantity = useCallback(
    async (itemKey: string, nextQuantity: number) => {
      const clamped = Math.max(0, Math.floor(Number.isFinite(nextQuantity) ? nextQuantity : 0));
      const target = inventory.find((i) => i.item_key === itemKey);
      if (!target || target.quantity === clamped) return;

      const updated: InventoryItemRecord = {
        ...target,
        quantity: clamped,
        updated_at: new Date().toISOString(),
        dirty: true,
      };
      const delta = clamped - target.quantity;
      const sign = delta > 0 ? `+${delta}` : `${delta}`;
      await enqueueAndPersist(
        [updated],
        { [target.item_key]: clamped },
        `${target.generic_name}: ${target.quantity} → ${clamped} (${sign} ${target.unit})`,
      );
    },
    [enqueueAndPersist, inventory],
  );

  const adjustStock = useCallback(
    async (itemKey: string, delta: number) => {
      const target = inventory.find((i) => i.item_key === itemKey);
      if (!target) return;
      await setStockQuantity(itemKey, target.quantity + delta);
    },
    [inventory, setStockQuantity],
  );

  const submitBatchUpdate = useCallback(
    async (input: BatchUpdateInput) => {
      const nowIso = new Date().toISOString();
      const updatedItems: InventoryItemRecord[] = [];
      const inventoryOnHand: Record<string, number> = {};

      for (const [key, rawQty] of Object.entries(input.stockUpdates)) {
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
        }
      }

      const itemCount = Object.keys(inventoryOnHand).length;
      const hasSignals = Boolean(
        input.signals &&
          Object.values(input.signals).some((v) => typeof v === 'number' && v > 0),
      );
      const label =
        input.label?.trim() ||
        `Batch log: ${itemCount} stock item${itemCount === 1 ? '' : 's'}${hasSignals ? ' + daily OTC/lab counts' : ''}`;

      await enqueueAndPersist(
        updatedItems,
        inventoryOnHand,
        label,
        input.signals,
        input.recordDate,
      );
    },
    [enqueueAndPersist, inventory],
  );

  const addCustomItem = useCallback(
    async (input: AddCustomInventoryInput) => {
      const store = storeRef.current ?? (await getPharmacyOfflineStore());
      storeRef.current = store;

      const baseKey = slugifyItemKey(input.generic_name);
      let finalKey = baseKey;
      let suffix = 2;
      while (inventory.some((item) => item.item_key === finalKey)) {
        finalKey = `${baseKey}_${suffix}`;
        suffix += 1;
      }

      const record: InventoryItemRecord = {
        item_key: finalKey,
        generic_name: input.generic_name.trim(),
        unit: input.unit.trim() || 'units',
        category: input.category,
        quantity: Math.max(0, Math.floor(input.quantity)),
        low_stock_threshold: Math.max(1, Math.floor(input.low_stock_threshold)),
        updated_at: new Date().toISOString(),
        dirty: true,
      };

      await enqueueAndPersist(
        [record],
        { [record.item_key]: record.quantity },
        `Added ${record.generic_name}: ${record.quantity} ${record.unit}`,
      );
      return record;
    },
    [enqueueAndPersist, inventory],
  );

  const retryItem = useCallback(
    async (idempotencyKey: string) => {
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
    async (idempotencyKey: string) => {
      const store = storeRef.current ?? (await getPharmacyOfflineStore());
      storeRef.current = store;
      await store.deleteQueueItem(idempotencyKey);
      await reloadFromStore(store);
    },
    [reloadFromStore],
  );

  const clearQueueByStatus = useCallback(
    async (statuses: PharmacySyncQueueRecord['status'][]) => {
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
    syncNow,
    retryItem,
    removeQueueItem,
    clearQueueByStatus,
  };
}
