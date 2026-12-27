/**
 * Canonical constants and helpers for the Offline-First Pharmacy PWA.
 *
 * Strictly city-agnostic and aligned with `/contracts/analytics_schema.md`
 * and `/contracts/diseases.json`. Zero pharmacy or city names hardcoded.
 */

import {
  CANONICAL_LAB_METRICS,
  CANONICAL_OTC_METRICS,
  CANONICAL_SURVEILLANCE_KEYS,
} from '../adapters/constants';

export {
  CANONICAL_LAB_METRICS,
  CANONICAL_OTC_METRICS,
  CANONICAL_SURVEILLANCE_KEYS,
};

/** Options for custom medicine "Surveillance Metric Mapping" dropdown. */
export const SURVEILLANCE_METRIC_OPTIONS = Object.freeze([
  { value: 'otc_paracetamol', label: 'Paracetamol / Antipyretics (otc_paracetamol)' },
  { value: 'otc_ors', label: 'Oral Rehydration Salts (otc_ors)' },
  { value: 'otc_inhalers', label: 'Inhalers / Bronchodilators (otc_inhalers)' },
  { value: 'otc_antibiotics', label: 'Oral Antibiotics (otc_antibiotics)' },
  { value: 'none', label: 'None — local inventory only' },
]);

export const EMPTY_DAILY_SIGNALS = Object.freeze({
  otc_paracetamol: 0,
  otc_ors: 0,
  otc_inhalers: 0,
  otc_antibiotics: 0,
  lab_tests_total: 0,
  lab_positive_dengue: 0,
  lab_positive_respiratory: 0,
  lab_positive_waterborne: 0,
});

/**
 * Default starter generic medicine & supply catalog explicitly linked to
 * Member 1's locked wide-table surveillance columns (`otc_*`) and Member 4's
 * rebalancing supply keys.
 */
export const DEFAULT_GENERIC_INVENTORY_SEED = Object.freeze([
  {
    item_key: 'antipyretics',
    generic_name: 'Paracetamol (Acetaminophen) 500mg',
    unit: 'strips',
    category: 'essential_medicine',
    surveillance_metric: 'otc_paracetamol',
    quantity: 0,
    low_stock_threshold: 40,
  },
  {
    item_key: 'ors',
    generic_name: 'Oral Rehydration Salts (WHO Formula)',
    unit: 'sachets',
    category: 'hydration',
    surveillance_metric: 'otc_ors',
    quantity: 0,
    low_stock_threshold: 60,
  },
  {
    item_key: 'inhalers',
    generic_name: 'Short-Acting Bronchodilator Inhaler',
    unit: 'units',
    category: 'respiratory',
    surveillance_metric: 'otc_inhalers',
    quantity: 0,
    low_stock_threshold: 15,
  },
  {
    item_key: 'antibiotics_broad',
    generic_name: 'Broad-Spectrum Oral Antibiotic (Generic)',
    unit: 'strips',
    category: 'essential_medicine',
    surveillance_metric: 'otc_antibiotics',
    quantity: 0,
    low_stock_threshold: 25,
  },
  {
    item_key: 'iv_fluids',
    generic_name: 'Isotonic IV Fluid (Ringer Lactate / NS)',
    unit: 'bottles',
    category: 'hydration',
    surveillance_metric: 'none',
    quantity: 0,
    low_stock_threshold: 30,
  },
  {
    item_key: 'oxygen_cylinders',
    generic_name: 'Medical Oxygen Cylinder',
    unit: 'cylinders',
    category: 'critical_supply',
    surveillance_metric: 'none',
    quantity: 0,
    low_stock_threshold: 8,
  },
]);

/** Generate a normalized snake_case `item_key` from any generic medicine name. */
export function slugifyItemKey(name) {
  const cleaned = String(name ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64);
  return cleaned || `item_${Date.now()}`;
}

/**
 * Generate a deterministic-format idempotency key per batch/edit so retries
 * never double-count sales or lab counts.
 */
export function createIdempotencyKey(prefix = 'phm', signature = '') {
  if (signature) {
    // Simple deterministic FNV-1a 32-bit hash for reproducible batch signatures
    let hash = 2166136261;
    for (let i = 0; i < signature.length; i += 1) {
      hash ^= signature.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    const hex = (hash >>> 0).toString(16).padStart(8, '0');
    const cleanSuffix = `${prefix}_${hex}`;
    return cleanSuffix;
  }
  const randomPart =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 16)
      : `${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
  return `${prefix}_${Date.now()}_${randomPart}`;
}
