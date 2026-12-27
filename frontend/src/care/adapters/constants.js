/**
 * Locked domain constants for HealthSync Patient Care (Member 6 — Pod C).
 *
 * Strictly city-agnostic and aligned with:
 *  - `/contracts/diseases.json`
 *  - `/contracts/analytics_schema.md`
 *  - backend `SupplyType` (`oxygen_cylinders`, `iv_fluids`, `antipyretics`, `ors`, `inhalers`)
 */

/** Canonical target diseases (matches `/contracts/diseases.json`). */
export const TARGET_DISEASES = Object.freeze([
  'dengue',
  'respiratory',
  'waterborne',
]);

/** Locked pharmacy OTC surveillance columns (matches `/contracts/analytics_schema.md`). */
export const CANONICAL_OTC_METRICS = Object.freeze([
  'otc_paracetamol',
  'otc_ors',
  'otc_inhalers',
  'otc_antibiotics',
]);

/** Locked diagnostic lab surveillance columns (matches `/contracts/analytics_schema.md`). */
export const CANONICAL_LAB_METRICS = Object.freeze([
  'lab_tests_total',
  'lab_positive_dengue',
  'lab_positive_respiratory',
  'lab_positive_waterborne',
]);

/** Combined 8 canonical surveillance keys for `POST /api/v1/pharmacy/daily-log`. */
export const CANONICAL_SURVEILLANCE_KEYS = Object.freeze([
  ...CANONICAL_OTC_METRICS,
  ...CANONICAL_LAB_METRICS,
]);

/** Canonical inter-facility rebalancing supply types (matches backend `SupplyType`). */
export const TRANSFER_SUPPLY_TYPES = Object.freeze([
  'oxygen_cylinders',
  'iv_fluids',
  'antipyretics',
  'ors',
  'inhalers',
]);
