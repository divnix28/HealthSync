/**
 * Thin Auth Adapter for `/frontend/src/care/`.
 *
 * Member 5 owns `/frontend/src/shared/` auth context & token storage.
 * Rather than duplicating login/session logic here, this module defines a
 * minimal pluggable interface that can be wired once to the shared auth layer
 * via `configureCareAuthAdapter(...)`.
 */

export interface CareAuthSession {
  token?: string | null;
  patientId?: string | null;
  userId?: string | null;
  displayName?: string | null;
  role?: string | null;
}

export interface CareAuthAdapter {
  getAccessToken: () => string | null;
  getCurrentSession: () => CareAuthSession | null;
  onUnauthorized?: () => void;
}

const defaultAdapter: CareAuthAdapter = {
  getAccessToken: () => null,
  getCurrentSession: () => null,
};

let activeAdapter: CareAuthAdapter = defaultAdapter;

/**
 * Connect `/frontend/src/care/` to the host app's `/frontend/src/shared/`
 * auth provider without changing any Care UI component.
 */
export function configureCareAuthAdapter(adapter: CareAuthAdapter): void {
  activeAdapter = adapter;
}

export function getCareAccessToken(): string | null {
  return activeAdapter.getAccessToken();
}

export function getCareSession(): CareAuthSession | null {
  return activeAdapter.getCurrentSession();
}

export function getCarePatientId(): string | null {
  const session = activeAdapter.getCurrentSession();
  return session?.patientId ?? session?.userId ?? null;
}

export function notifyCareUnauthorized(): void {
  activeAdapter.onUnauthorized?.();
}
