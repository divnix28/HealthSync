/**
 * Thin Auth Adapter for `/frontend/src/care/`.
 *
 * Member 5 owns `/frontend/src/shared/AuthContext.jsx`.
 * This module defines a minimal pluggable interface wired once from the host
 * app via `configureCareAuthAdapter(...)` without duplicating login/session logic.
 *
 * @typedef {Object} CareAuthSession
 * @property {string|null} [token]
 * @property {string|null} [patientId]
 * @property {string|null} [patient_id]
 * @property {string|null} [userId]
 * @property {string|null} [user_id]
 * @property {string|null} [doctor_id]
 * @property {string|null} [facility_id]
 * @property {string|null} [hospital_id]
 * @property {string|null} [ward_id]
 * @property {string|null} [displayName]
 * @property {string|null} [name]
 * @property {string|null} [role]
 */

const defaultAdapter = {
  getAccessToken: () => null,
  getCurrentSession: () => null,
};

let activeAdapter = defaultAdapter;

/**
 * Connect `/frontend/src/care/` to the host app's `/frontend/src/shared/`
 * auth provider without changing any Care UI component.
 *
 * @param {{ getAccessToken: () => string|null, getCurrentSession: () => CareAuthSession|null, onUnauthorized?: () => void }} adapter
 */
export function configureCareAuthAdapter(adapter) {
  activeAdapter = adapter;
}

export function getCareAccessToken() {
  return activeAdapter.getAccessToken();
}

export function getCareSession() {
  return activeAdapter.getCurrentSession();
}

export function getCarePatientId() {
  const session = activeAdapter.getCurrentSession();
  return session?.patientId ?? session?.patient_id ?? session?.userId ?? session?.user_id ?? null;
}

export function getCareWardId() {
  const session = activeAdapter.getCurrentSession();
  return session?.ward_id ?? null;
}

export function getCareFacilityId() {
  const session = activeAdapter.getCurrentSession();
  return session?.facility_id ?? session?.hospital_id ?? session?.userId ?? session?.user_id ?? null;
}

export function notifyCareUnauthorized() {
  activeAdapter.onUnauthorized?.();
}
