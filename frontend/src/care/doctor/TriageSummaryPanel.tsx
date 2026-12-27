import React, { useEffect, useState } from 'react';
import type {
  TriageClinicalSummary,
  UrgencyTier,
} from '../adapters/types';
import {
  formatCountdown,
  formatDateTime,
  formatUrgencyLabel,
  humanizeCode,
} from '../patient/utils';

export interface TriageSummaryPanelProps {
  patientRef: string;
  consentActive: boolean;
  consentExpiresAt: string | null;
  triageSummary: TriageClinicalSummary | Record<string, unknown> | null;
  consultationStatus: string;
}

function asString(val: unknown): string | null {
  return typeof val === 'string' && val.trim() ? val.trim() : null;
}

function asStringArray(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val.map((item) => String(item).trim()).filter(Boolean);
}

function asUrgencyTier(val: unknown): UrgencyTier | null {
  if (
    val === 'self_care_monitor' ||
    val === 'tele_consult_recommended' ||
    val === 'urgent_er_routing'
  ) {
    return val;
  }
  return null;
}

export const TriageSummaryPanel: React.FC<TriageSummaryPanelProps> = ({
  patientRef,
  consentActive,
  consentExpiresAt,
  triageSummary,
  consultationStatus,
}) => {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!consentActive || !consentExpiresAt) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [consentActive, consentExpiresAt]);

  const countdown = consentExpiresAt
    ? formatCountdown(consentExpiresAt, nowMs)
    : null;
  const isEffectivelyActive =
    consentActive && (!countdown || !countdown.expired);

  if (!isEffectivelyActive) {
    return (
      <section
        aria-label="Pre-filled triage summary"
        className="rounded-2xl border border-slate-200 bg-slate-50 p-4"
      >
        <div className="flex items-start gap-3">
          <span
            className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-200 text-slate-600"
            aria-hidden="true"
          >
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="4" y="11" width="16" height="9" rx="2" />
              <path d="M8 11V7a4 4 0 0 1 8 0v4" />
            </svg>
          </span>
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Patient Triage Summary Locked
            </h3>
            <p className="mt-0.5 text-xs leading-relaxed text-slate-600">
              {consultationStatus === 'completed'
                ? 'This consultation is completed and the patient’s temporary consent window has been closed. Protected triage details are no longer displayed.'
                : 'No active consent token is currently granting access to this patient’s triage summary. Protected details stay hidden until consent is active.'}
            </p>
          </div>
        </div>
      </section>
    );
  }

  if (!triageSummary || typeof triageSummary !== 'object') {
    return (
      <section
        aria-label="Pre-filled triage summary"
        className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900">
            Patient Triage Summary
          </h3>
          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
            Consent active
          </span>
        </div>
        <p className="mt-2 text-xs text-slate-600">
          No pre-visit symptom check summary was attached to this consultation booking for{' '}
          <span className="font-mono font-medium text-slate-800">{patientRef}</span>.
          Please gather history directly during the video consultation.
        </p>
      </section>
    );
  }

  const record = triageSummary as Record<string, unknown>;
  const urgencyTier = asUrgencyTier(record.urgency_tier);
  const riskScore =
    typeof record.risk_score === 'number' && Number.isFinite(record.risk_score)
      ? Math.round(record.risk_score)
      : null;
  const safetyFloor = Boolean(record.safety_floor_triggered);
  const feverSummary = asString(record.fever_summary);
  const ageGroup = asString(record.age_group);
  const hasComorbidities = Boolean(record.has_comorbidities);
  const careWindow = asString(record.recommended_care_window);
  const symptomGroups = asStringArray(record.symptom_groups_present);
  const redFlags = asStringArray(record.red_flags_triggered);
  const clinicianNotes = asStringArray(record.notes_for_clinician);

  const tierStyle =
    urgencyTier === 'urgent_er_routing'
      ? 'bg-rose-600 text-white'
      : urgencyTier === 'tele_consult_recommended'
        ? 'bg-amber-600 text-white'
        : 'bg-emerald-600 text-white';

  return (
    <section
      aria-label="Pre-filled triage summary"
      className="rounded-2xl border border-teal-200 bg-white p-4 shadow-sm"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-900">
              Pre-Filled Triage Summary
            </h3>
            {urgencyTier && (
              <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${tierStyle}`}>
                {formatUrgencyLabel(urgencyTier)}
              </span>
            )}
            {riskScore !== null && (
              <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                Score {riskScore}/100
              </span>
            )}
          </div>
          <p className="mt-1 text-[11px] text-slate-500">
            Patient Ref: <span className="font-mono text-slate-700">{patientRef}</span>
            {consentExpiresAt && (
              <>
                {' '}
                · Consent expires {formatDateTime(consentExpiresAt)}
                {countdown && (
                  <span
                    className={`ml-1 font-medium ${
                      countdown.urgent ? 'text-amber-700' : 'text-teal-700'
                    }`}
                  >
                    ({countdown.label})
                  </span>
                )}
              </>
            )}
          </p>
        </div>

        {safetyFloor && (
          <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-[11px] font-semibold text-rose-900 ring-1 ring-rose-300">
            Safety floor flagged
          </span>
        )}
      </div>

      {/* Key structured intake facts */}
      <dl className="mt-3 grid grid-cols-2 gap-2 rounded-xl bg-slate-50 p-3 text-xs">
        <div>
          <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            Fever
          </dt>
          <dd className="mt-0.5 font-medium text-slate-900">
            {feverSummary ?? 'Not specified'}
          </dd>
        </div>
        <div>
          <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
            Age / Risk
          </dt>
          <dd className="mt-0.5 font-medium text-slate-900">
            {ageGroup ? humanizeCode(ageGroup) : 'Not specified'}
            {hasComorbidities ? ' · Comorbidities' : ''}
          </dd>
        </div>
        {careWindow && (
          <div className="col-span-2">
            <dt className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              Suggested Care Window
            </dt>
            <dd className="mt-0.5 font-medium text-slate-900">{careWindow}</dd>
          </div>
        )}
      </dl>

      {redFlags.length > 0 && (
        <div className="mt-3">
          <span className="block text-[11px] font-semibold uppercase tracking-wide text-rose-700">
            Warning signs reported
          </span>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {redFlags.map((flag) => (
              <span
                key={flag}
                className="rounded-full bg-rose-100 px-2.5 py-0.5 text-[11px] font-semibold text-rose-900"
              >
                {humanizeCode(flag)}
              </span>
            ))}
          </div>
        </div>
      )}

      {symptomGroups.length > 0 && (
        <div className="mt-3">
          <span className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Symptom groups present
          </span>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {symptomGroups.map((group) => (
              <span
                key={group}
                className="rounded-md bg-teal-50 px-2 py-0.5 text-[11px] font-medium text-teal-900 ring-1 ring-teal-200"
              >
                {humanizeCode(group)}
              </span>
            ))}
          </div>
        </div>
      )}

      {clinicianNotes.length > 0 && (
        <div className="mt-3">
          <span className="block text-[11px] font-semibold uppercase tracking-wide text-slate-500">
            Intake notes (non-diagnostic)
          </span>
          <ul className="mt-1.5 list-disc space-y-1 pl-4 text-xs text-slate-700">
            {clinicianNotes.map((note, idx) => (
              <li key={`${idx}-${note.slice(0, 20)}`}>{note}</li>
            ))}
          </ul>
        </div>
      )}

      <p className="mt-3 border-t border-slate-100 pt-2 text-[10px] text-slate-500">
        Automated intake is strictly non-diagnostic. All clinical decisions, diagnoses, and prescriptions must be made by the attending doctor.
      </p>
    </section>
  );
};
