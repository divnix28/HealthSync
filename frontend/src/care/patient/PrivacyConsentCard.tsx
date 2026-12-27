import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../adapters/apiClient';
import { fetchPatientConsents, revokePatientConsent } from '../adapters/careApi';
import type {
  ConsentAuditLogEntry,
  PatientConsentToken,
} from '../adapters/types';
import { formatCountdown, formatDateTime, humanizeCode } from './utils';

export interface PrivacyConsentCardProps {
  /** Increment this counter (e.g. after booking a tele-consult) to re-fetch consents. */
  refreshKey?: number;
}

type ConsentTab = 'tokens' | 'audit';

export const PrivacyConsentCard: React.FC<PrivacyConsentCardProps> = ({
  refreshKey = 0,
}) => {
  const [tab, setTab] = useState<ConsentTab>('tokens');
  const [consents, setConsents] = useState<PatientConsentToken[]>([]);
  const [auditLog, setAuditLog] = useState<ConsentAuditLogEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [revokingTokenId, setRevokingTokenId] = useState<string | null>(null);
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const abortRef = useRef<AbortController | null>(null);

  const loadConsents = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsLoading(true);
    setErrorMessage(null);
    try {
      const response = await fetchPatientConsents(controller.signal);
      setConsents(response.consents);
      setAuditLog(response.audit_log);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setErrorMessage(
        err instanceof ApiError
          ? err.detail
          : 'Unable to load your privacy consents and access log right now.',
      );
    } finally {
      if (!controller.signal.aborted) {
        setIsLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadConsents();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadConsents, refreshKey]);

  // Update active expiry countdowns every 30s
  useEffect(() => {
    const hasActive = consents.some((item) => item.status === 'active');
    if (!hasActive) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [consents]);

  const activeCount = useMemo(
    () =>
      consents.filter(
        (item) =>
          item.status === 'active' &&
          !formatCountdown(item.expires_at, nowMs).expired,
      ).length,
    [consents, nowMs],
  );

  const handleRevoke = async (token: PatientConsentToken) => {
    if (revokingTokenId) return;
    setRevokingTokenId(token.token_id);
    setErrorMessage(null);
    setFeedbackMessage(null);

    try {
      const res = await revokePatientConsent(token.token_id);
      setConsents((prev) =>
        prev.map((item) =>
          item.token_id === token.token_id
            ? {
                ...item,
                status: 'revoked',
                revoked_at: res.revoked_at ?? new Date().toISOString(),
              }
            : item,
        ),
      );
      setFeedbackMessage(
        `Access revoked for ${token.doctor_name ?? token.doctor_id}. They can no longer view your symptom summary.`,
      );
      // Reload to pick up the immutable audit log entry for the revocation event
      void loadConsents();
    } catch (err) {
      setErrorMessage(
        err instanceof ApiError
          ? err.detail
          : 'Could not revoke this consent token right now. Please try again.',
      );
    } finally {
      setRevokingTokenId(null);
    }
  };

  return (
    <section
      aria-label="Patient Privacy and Consent Control"
      className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-slate-900">
              Privacy & Consent Control
            </h2>
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-700">
              <svg
                className="h-3 w-3 text-teal-600"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                aria-hidden="true"
              >
                <rect x="4" y="11" width="16" height="9" rx="2" />
                <path d="M8 11V7a4 4 0 0 1 8 0v4" />
              </svg>
              {activeCount} active token{activeCount === 1 ? '' : 's'}
            </span>
          </div>
          <p className="mt-0.5 text-sm text-slate-600">
            See every doctor who currently has temporary access to your health summary, revoke access in 1 click, and review the immutable view log.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadConsents()}
          disabled={isLoading}
          className="shrink-0 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
        >
          {isLoading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {/* Tabs */}
      <div
        className="mt-4 inline-flex rounded-xl border border-slate-200 bg-slate-100 p-1"
        role="tablist"
        aria-label="Privacy sections"
      >
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'tokens'}
          onClick={() => setTab('tokens')}
          className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
            tab === 'tokens'
              ? 'bg-white text-slate-900 shadow-sm'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Active Consents ({consents.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'audit'}
          onClick={() => setTab('audit')}
          className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
            tab === 'audit'
              ? 'bg-white text-slate-900 shadow-sm'
              : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          Immutable Audit Log ({auditLog.length})
        </button>
      </div>

      {feedbackMessage && (
        <div
          role="status"
          className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-900"
        >
          {feedbackMessage}
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900"
        >
          {errorMessage}
        </div>
      )}

      <div className="mt-4">
        {isLoading ? (
          <div className="space-y-2.5">
            {[0, 1].map((idx) => (
              <div
                key={idx}
                className="h-20 animate-pulse rounded-xl border border-slate-200 bg-slate-100"
              />
            ))}
          </div>
        ) : tab === 'tokens' ? (
          consents.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center">
              <p className="text-sm font-medium text-slate-700">
                No doctor consent tokens yet.
              </p>
              <p className="mt-1 text-xs text-slate-500">
                When you book a tele-consultation, a temporary consent token is issued here automatically so you stay in control.
              </p>
            </div>
          ) : (
            <ul className="space-y-3">
              {consents.map((token) => {
                const countdown = formatCountdown(token.expires_at, nowMs);
                const isEffectivelyActive =
                  token.status === 'active' && !countdown.expired;
                const isRevoking = revokingTokenId === token.token_id;

                return (
                  <li
                    key={token.token_id}
                    className={`flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-center sm:justify-between ${
                      isEffectivelyActive
                        ? 'border-teal-200 bg-teal-50/40'
                        : 'border-slate-200 bg-slate-50/70'
                    }`}
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900">
                          {token.doctor_name ?? token.doctor_id}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                            isEffectivelyActive
                              ? countdown.urgent
                                ? 'bg-amber-100 text-amber-900'
                                : 'bg-emerald-100 text-emerald-900'
                              : token.status === 'revoked'
                                ? 'bg-rose-100 text-rose-900'
                                : 'bg-slate-200 text-slate-700'
                          }`}
                        >
                          {isEffectivelyActive
                            ? 'Active'
                            : token.status === 'revoked'
                              ? 'Revoked'
                              : 'Expired'}
                        </span>
                      </div>

                      {token.hospital_name && (
                        <p className="text-xs text-slate-600">
                          {token.hospital_name}
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-600">
                        <span>
                          Expires: <strong>{formatDateTime(token.expires_at)}</strong>
                        </span>
                        {isEffectivelyActive && (
                          <span
                            className={`font-medium ${
                              countdown.urgent ? 'text-amber-800' : 'text-teal-800'
                            }`}
                          >
                            {countdown.label}
                          </span>
                        )}
                        {token.revoked_at && (
                          <span className="text-rose-800">
                            Revoked {formatDateTime(token.revoked_at)}
                          </span>
                        )}
                      </div>

                      {token.scope && token.scope.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {token.scope.map((entry) => (
                            <span
                              key={entry}
                              className="rounded-md bg-white px-2 py-0.5 text-[11px] text-slate-700 ring-1 ring-slate-200"
                            >
                              {humanizeCode(entry)}
                            </span>
                          ))}
                        </div>
                      )}

                      <p className="font-mono text-[10px] text-slate-400">
                        Token: {token.token_id}
                      </p>
                    </div>

                    {isEffectivelyActive && (
                      <button
                        type="button"
                        disabled={Boolean(revokingTokenId)}
                        onClick={() => void handleRevoke(token)}
                        className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl border border-rose-300 bg-white px-3.5 py-2 text-xs font-semibold text-rose-700 shadow-sm transition hover:bg-rose-600 hover:text-white focus:outline-none focus:ring-2 focus:ring-rose-500 focus:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {isRevoking ? (
                          <>
                            <span
                              className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-rose-300 border-t-rose-700"
                              aria-hidden="true"
                            />
                            Revoking…
                          </>
                        ) : (
                          'Revoke Access'
                        )}
                      </button>
                    )}
                  </li>
                );
              })}
            </ul>
          )
        ) : (
          <div className="space-y-3">
            <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-xs text-slate-600">
              <svg
                className="h-4 w-4 shrink-0 text-slate-500"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" />
              </svg>
              <span>
                Append-only, read-only audit trail recording every doctor view of your protected records. Entries cannot be modified or deleted.
              </span>
            </div>

            {auditLog.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center text-sm text-slate-600">
                No doctor views have been recorded yet.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full min-w-[540px] divide-y divide-slate-200 text-left text-xs">
                  <thead className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    <tr>
                      <th className="px-3.5 py-2.5">Timestamp</th>
                      <th className="px-3.5 py-2.5">Clinician</th>
                      <th className="px-3.5 py-2.5">Action</th>
                      <th className="px-3.5 py-2.5">Token</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {auditLog.map((entry) => (
                      <tr key={entry.audit_id} className="hover:bg-slate-50">
                        <td className="whitespace-nowrap px-3.5 py-2.5 font-medium text-slate-800">
                          {formatDateTime(entry.accessed_at)}
                        </td>
                        <td className="px-3.5 py-2.5 text-slate-700">
                          <div className="font-medium text-slate-900">
                            {entry.doctor_name ?? entry.doctor_id}
                          </div>
                          {entry.hospital_name && (
                            <div className="text-[11px] text-slate-500">
                              {entry.hospital_name}
                            </div>
                          )}
                        </td>
                        <td className="px-3.5 py-2.5 text-slate-700">
                          <div className="font-medium">
                            {humanizeCode(entry.action)}
                          </div>
                          {(entry.resource_type || entry.summary) && (
                            <div className="text-[11px] text-slate-500">
                              {entry.summary ?? humanizeCode(entry.resource_type ?? '')}
                            </div>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-3.5 py-2.5 font-mono text-[11px] text-slate-500">
                          {entry.token_id || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
};
