/**
 * Zero-dependency IndexedDB persistence layer for offline-first Pharmacy PWA.
 *
 * Uses native `window.indexedDB` with two object stores:
 *  - `inventory`: local generic medicine stock cache (keyed by `item_key`)
 *  - `sync_queue`: persistent idempotent outbox (keyed by `idempotency_key`)
 *
 * Gracefully falls back to an in-memory Map store when IndexedDB is unavailable
 * (e.g., restricted private browsing mode or SSR).
 */

import {
  DEFAULT_GENERIC_INVENTORY_SEED,
  type InventoryItemRecord,
  type PharmacySyncQueueRecord,
} from './types';

const DB_NAME = 'healthsync_pharmacy_offline_v1';
const DB_VERSION = 1;
const STORE_INVENTORY = 'inventory';
const STORE_QUEUE = 'sync_queue';

export interface PharmacyOfflineStore {
  readonly backend: 'indexeddb' | 'memory';
  listInventory: () => Promise<InventoryItemRecord[]>;
  putInventoryItem: (item: InventoryItemRecord) => Promise<void>;
  putInventoryItems: (items: InventoryItemRecord[]) => Promise<void>;
  markInventoryItemsClean: (itemKeys: string[]) => Promise<void>;
  listQueue: () => Promise<PharmacySyncQueueRecord[]>;
  putQueueItem: (item: PharmacySyncQueueRecord) => Promise<void>;
  putQueueItems: (items: PharmacySyncQueueRecord[]) => Promise<void>;
  deleteQueueItem: (idempotencyKey: string) => Promise<void>;
  deleteQueueItems: (idempotencyKeys: string[]) => Promise<void>;
  seedDefaultInventoryIfEmpty: (
    initialSeed?: Omit<InventoryItemRecord, 'updated_at' | 'dirty'>[],
  ) => Promise<InventoryItemRecord[]>;
}

function isIndexedDbSupported(): boolean {
  try {
    return typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined';
  } catch {
    return false;
  }
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = window.indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_INVENTORY)) {
        db.createObjectStore(STORE_INVENTORY, { keyPath: 'item_key' });
      }
      if (!db.objectStoreNames.contains(STORE_QUEUE)) {
        const queueStore = db.createObjectStore(STORE_QUEUE, {
          keyPath: 'idempotency_key',
        });
        queueStore.createIndex('by_status', 'status', { unique: false });
        queueStore.createIndex('by_created_at', 'created_at', { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('Failed to open offline IndexedDB store.'));
  });
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed.'));
  });
}

function txComplete(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
  });
}

function sortInventory(items: InventoryItemRecord[]): InventoryItemRecord[] {
  return [...items].sort((a, b) => a.generic_name.localeCompare(b.generic_name));
}

function sortQueue(items: PharmacySyncQueueRecord[]): PharmacySyncQueueRecord[] {
  return [...items].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
  );
}

function createMemoryStore(): PharmacyOfflineStore {
  const inventoryMap = new Map<string, InventoryItemRecord>();
  const queueMap = new Map<string, PharmacySyncQueueRecord>();

  const store: PharmacyOfflineStore = {
    backend: 'memory',
    async listInventory() {
      return sortInventory(Array.from(inventoryMap.values()));
    },
    async putInventoryItem(item) {
      inventoryMap.set(item.item_key, { ...item });
    },
    async putInventoryItems(items) {
      for (const item of items) {
        inventoryMap.set(item.item_key, { ...item });
      }
    },
    async markInventoryItemsClean(itemKeys) {
      for (const key of itemKeys) {
        const existing = inventoryMap.get(key);
        if (existing) {
          inventoryMap.set(key, { ...existing, dirty: false });
        }
      }
    },
    async listQueue() {
      return sortQueue(Array.from(queueMap.values()));
    },
    async putQueueItem(item) {
      queueMap.set(item.idempotency_key, { ...item });
    },
    async putQueueItems(items) {
      for (const item of items) {
        queueMap.set(item.idempotency_key, { ...item });
      }
    },
    async deleteQueueItem(key) {
      queueMap.delete(key);
    },
    async deleteQueueItems(keys) {
      for (const key of keys) {
        queueMap.delete(key);
      }
    },
    async seedDefaultInventoryIfEmpty(
      initialSeed = DEFAULT_GENERIC_INVENTORY_SEED,
    ) {
      if (inventoryMap.size === 0) {
        const nowIso = new Date().toISOString();
        for (const seed of initialSeed) {
          inventoryMap.set(seed.item_key, {
            ...seed,
            updated_at: nowIso,
            dirty: false,
          });
        }
      }
      return store.listInventory();
    },
  };

  return store;
}

function createIndexedDbStore(db: IDBDatabase): PharmacyOfflineStore {
  const store: PharmacyOfflineStore = {
    backend: 'indexeddb',

    async listInventory() {
      const tx = db.transaction(STORE_INVENTORY, 'readonly');
      const all = await requestToPromise(
        tx.objectStore(STORE_INVENTORY).getAll() as IDBRequest<InventoryItemRecord[]>,
      );
      return sortInventory(all ?? []);
    },

    async putInventoryItem(item) {
      const tx = db.transaction(STORE_INVENTORY, 'readwrite');
      tx.objectStore(STORE_INVENTORY).put(item);
      await txComplete(tx);
    },

    async putInventoryItems(items) {
      if (items.length === 0) return;
      const tx = db.transaction(STORE_INVENTORY, 'readwrite');
      const objectStore = tx.objectStore(STORE_INVENTORY);
      for (const item of items) {
        objectStore.put(item);
      }
      await txComplete(tx);
    },

    async markInventoryItemsClean(itemKeys) {
      if (itemKeys.length === 0) return;
      const tx = db.transaction(STORE_INVENTORY, 'readwrite');
      const objectStore = tx.objectStore(STORE_INVENTORY);
      for (const key of itemKeys) {
        const existing = await requestToPromise(
          objectStore.get(key) as IDBRequest<InventoryItemRecord | undefined>,
        );
        if (existing) {
          objectStore.put({ ...existing, dirty: false });
        }
      }
      await txComplete(tx);
    },

    async listQueue() {
      const tx = db.transaction(STORE_QUEUE, 'readonly');
      const all = await requestToPromise(
        tx.objectStore(STORE_QUEUE).getAll() as IDBRequest<PharmacySyncQueueRecord[]>,
      );
      return sortQueue(all ?? []);
    },

    async putQueueItem(item) {
      const tx = db.transaction(STORE_QUEUE, 'readwrite');
      tx.objectStore(STORE_QUEUE).put(item);
      await txComplete(tx);
    },

    async putQueueItems(items) {
      if (items.length === 0) return;
      const tx = db.transaction(STORE_QUEUE, 'readwrite');
      const objectStore = tx.objectStore(STORE_QUEUE);
      for (const item of items) {
        objectStore.put(item);
      }
      await txComplete(tx);
    },

    async deleteQueueItem(key) {
      const tx = db.transaction(STORE_QUEUE, 'readwrite');
      tx.objectStore(STORE_QUEUE).delete(key);
      await txComplete(tx);
    },

    async deleteQueueItems(keys) {
      if (keys.length === 0) return;
      const tx = db.transaction(STORE_QUEUE, 'readwrite');
      const objectStore = tx.objectStore(STORE_QUEUE);
      for (const key of keys) {
        objectStore.delete(key);
      }
      await txComplete(tx);
    },

    async seedDefaultInventoryIfEmpty(
      initialSeed = DEFAULT_GENERIC_INVENTORY_SEED,
    ) {
      const existing = await store.listInventory();
      if (existing.length > 0) return existing;

      const nowIso = new Date().toISOString();
      const seeded: InventoryItemRecord[] = initialSeed.map((seed) => ({
        ...seed,
        updated_at: nowIso,
        dirty: false,
      }));
      await store.putInventoryItems(seeded);
      return sortInventory(seeded);
    },
  };

  return store;
}

let cachedStorePromise: Promise<PharmacyOfflineStore> | null = null;

/** Singleton accessor for the persistent offline IndexedDB store (with memory fallback). */
export function getPharmacyOfflineStore(): Promise<PharmacyOfflineStore> {
  if (!cachedStorePromise) {
    cachedStorePromise = (async () => {
      if (!isIndexedDbSupported()) {
        return createMemoryStore();
      }
      try {
        const db = await openDatabase();
        return createIndexedDbStore(db);
      } catch {
        return createMemoryStore();
      }
    })();
  }
  return cachedStorePromise;
}
