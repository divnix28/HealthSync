/**
 * Local offline-first data types for the Pharmacy PWA module.
 *
 * Strictly city-agnostic and facility-agnostic: generic medicine salts &
 * essential clinical supply keys only (zero pharmacy or city names hardcoded).
 */

import type {
  PharmacyDailyLogEntry,
  PharmacyLogSyncStatus,
  SignalQuarantineDetail,
} from '../adapters/types';

export type SupplyCategory = 'essential_medicine' | 'respiratory' | 'hydration' | 'critical_supply';

export interface InventoryItemRecord {
  /** Stable key sent inside `inventory_on_hand` (e.g., `paracetamol_500mg`). */
  item_key: string;
  /** Generic salt / non-branded clinical item display name. */
  generic_name: string;
  /** Unit of count (e.g., `strips`, `sachets`, `units`, `bottles`, `cylinders`). */
  unit: string;
  category: SupplyCategory;
  quantity: number;
  low_stock_threshold: number;
  updated_at: string;
  /** True when local edits exist that have not yet been acknowledged by the server. */
  dirty: boolean;
}

export type QueueItemStatus =
  | 'pending'
  | 'syncing'
  | 'synced'
  | 'duplicate_skipped'
  | 'quarantined'
  | 'conflict'
  | 'failed';

export interface PharmacySyncQueueRecord {
  /** Unique idempotency key (primary key in IndexedDB `sync_queue` store). */
  idempotency_key: string;
  record_date: string;
  label: string;
  entry: PharmacyDailyLogEntry;
  status: QueueItemStatus;
  attempts: number;
  last_error: string | null;
  last_server_status: PharmacyLogSyncStatus | null;
  quarantined_metrics: SignalQuarantineDetail[];
  created_at: string;
  updated_at: string;
  synced_at: string | null;
}

export type NetworkStatus = 'online' | 'offline';
export type SyncEngineState = 'idle' | 'syncing' | 'error';

export interface DailySignalCounts {
  otc_paracetamol: number;
  otc_ors: number;
  otc_inhalers: number;
  otc_antibiotics: number;
  lab_tests_total: number;
  lab_positive_dengue: number;
  lab_positive_respiratory: number;
  lab_positive_waterborne: number;
}

export const EMPTY_DAILY_SIGNALS: DailySignalCounts = {
  otc_paracetamol: 0,
  otc_ors: 0,
  otc_inhalers: 0,
  otc_antibiotics: 0,
  lab_tests_total: 0,
  lab_positive_dengue: 0,
  lab_positive_respiratory: 0,
  lab_positive_waterborne: 0,
};

/**
 * Standard non-branded generic starter catalog aligned with backend
 * analytics/rebalancing supply keys. Pharmacists can add any custom item.
 */
export const DEFAULT_GENERIC_INVENTORY_SEED: Omit<
  InventoryItemRecord,
  'updated_at' | 'dirty'
>[] = [
  {
    item_key: 'antipyretics',
    generic_name: 'Paracetamol (Acetaminophen) 500mg',
    unit: 'strips',
    category: 'essential_medicine',
    quantity: 0,
    low_stock_threshold: 40,
  },
  {
    item_key: 'ors',
    generic_name: 'Oral Rehydration Salts (WHO Formula)',
    unit: 'sachets',
    category: 'hydration',
    quantity: 0,
    low_stock_threshold: 60,
  },
  {
    item_key: 'iv_fluids',
    generic_name: 'Isotonic IV Fluid (Ringer Lactate / NS)',
    unit: 'bottles',
    category: 'hydration',
    quantity: 0,
    low_stock_threshold: 30,
  },
  {
    item_key: 'inhalers',
    generic_name: 'Short-Acting Bronchodilator Inhaler',
    unit: 'units',
    category: 'respiratory',
    quantity: 0,
    low_stock_threshold: 15,
  },
  {
    item_key: 'oxygen_cylinders',
    generic_name: 'Medical Oxygen Cylinder',
    unit: 'cylinders',
    category: 'critical_supply',
    quantity: 0,
    low_stock_threshold: 8,
  },
  {
    item_key: 'antibiotics_broad',
    generic_name: 'Broad-Spectrum Oral Antibiotic (Generic)',
    unit: 'strips',
    category: 'essential_medicine',
    quantity: 0,
    low_stock_threshold: 25,
  },
];

/** Generate a normalized snake_case `item_key` from any generic medicine name. */
export function slugifyItemKey(name: string): string {
  const cleaned = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned || `item_${Date.now()}`;
}

/** Generate a collision-resistant idempotency key for offline daily logs. */
export function createIdempotencyKey(prefix = 'phm'): string {
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : `${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
  return `${prefix}_${Date.now()}_${randomPart}`;
}
