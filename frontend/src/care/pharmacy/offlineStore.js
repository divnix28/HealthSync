/**
 * Zero-dependency IndexedDB persistence layer for the Offline-First Pharmacy PWA.
 *
 * Uses native `window.indexedDB` (`healthsync_pharmacy_offline_v1`, v2) with
 * three object stores designed to coexist cleanly alongside Member 5's
 * `vite-plugin-pwa` Service Worker:
 *  - `inventory`: local generic medicine stock cache (keyPath: `item_key`)
 *  - `sync_queue`: persistent idempotent outbox (keyPath: `idempotency_key`)
 *  - `forecasts`: cached 7-to-14-day restock forecasts (keyPath: `cache_key`)
 *
 * Gracefully falls back to an in-memory Map store when IndexedDB is unavailable.
 */

import { DEFAULT_GENERIC_INVENTORY_SEED } from './constants';

const DB_NAME = 'healthsync_pharmacy_offline_v1';
const DB_VERSION = 2;
const STORE_INVENTORY = 'inventory';
const STORE_QUEUE = 'sync_queue';
const STORE_FORECASTS = 'forecasts';

function isIndexedDbSupported() {
  try {
    return typeof window !== 'undefined' && typeof window.indexedDB !== 'undefined';
  } catch {
    return false;
  }
}

function openDatabase() {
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
      if (!db.objectStoreNames.contains(STORE_FORECASTS)) {
        db.createObjectStore(STORE_FORECASTS, { keyPath: 'cache_key' });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('Failed to open offline IndexedDB store.'));
  });
}

function requestToPromise(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed.'));
  });
}

function txComplete(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed.'));
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted.'));
  });
}

function sortInventory(items) {
  return [...items].sort((a, b) => a.generic_name.localeCompare(b.generic_name));
}

function sortQueue(items) {
  return [...items].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime(),
  );
}

/** Ensure older cached inventory items carry a `surveillance_metric` field. */
function hydrateSeedMapping(item) {
  if (item.surveillance_metric) return item;
  const match = DEFAULT_GENERIC_INVENTORY_SEED.find(
    (s) => s.item_key === item.item_key,
  );
  return {
    ...item,
    surveillance_metric: match?.surveillance_metric ?? 'none',
  };
}

function createMemoryStore() {
  const inventoryMap = new Map();
  const queueMap = new Map();
  const forecastMap = new Map();

  const store = {
    backend: 'memory',
    async listInventory() {
      return sortInventory(Array.from(inventoryMap.values()).map(hydrateSeedMapping));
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
    async getForecastCache(cacheKey) {
      return forecastMap.get(cacheKey) ?? null;
    },
    async putForecastCache(record) {
      forecastMap.set(record.cache_key, { ...record });
    },
    async seedDefaultInventoryIfEmpty(initialSeed = DEFAULT_GENERIC_INVENTORY_SEED) {
      if (inventoryMap.size === 0) {
        const nowIso = new Date().toISOString();
        for (const seed of initialSeed) {
          inventoryMap.set(seed.item_key, {
            ...seed,
            surveillance_metric: seed.surveillance_metric ?? 'none',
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

function createIndexedDbStore(db) {
  const store = {
    backend: 'indexeddb',

    async listInventory() {
      const tx = db.transaction(STORE_INVENTORY, 'readonly');
      const all = await requestToPromise(tx.objectStore(STORE_INVENTORY).getAll());
      return sortInventory((all ?? []).map(hydrateSeedMapping));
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
        const existing = await requestToPromise(objectStore.get(key));
        if (existing) {
          objectStore.put({ ...existing, dirty: false });
        }
      }
      await txComplete(tx);
    },

    async listQueue() {
      const tx = db.transaction(STORE_QUEUE, 'readonly');
      const all = await requestToPromise(tx.objectStore(STORE_QUEUE).getAll());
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

    async getForecastCache(cacheKey) {
      const tx = db.transaction(STORE_FORECASTS, 'readonly');
      const record = await requestToPromise(tx.objectStore(STORE_FORECASTS).get(cacheKey));
      return record ?? null;
    },

    async putForecastCache(record) {
      const tx = db.transaction(STORE_FORECASTS, 'readwrite');
      tx.objectStore(STORE_FORECASTS).put(record);
      await txComplete(tx);
    },

    async seedDefaultInventoryIfEmpty(initialSeed = DEFAULT_GENERIC_INVENTORY_SEED) {
      const existing = await store.listInventory();
      if (existing.length > 0) return existing;

      const nowIso = new Date().toISOString();
      const seeded = initialSeed.map((seed) => ({
        ...seed,
        surveillance_metric: seed.surveillance_metric ?? 'none',
        updated_at: nowIso,
        dirty: false,
      }));
      await store.putInventoryItems(seeded);
      return sortInventory(seeded);
    },
  };

  return store;
}

let cachedStorePromise = null;

/** Singleton accessor for the persistent offline IndexedDB store (with memory fallback). */
export function getPharmacyOfflineStore() {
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
