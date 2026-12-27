import React from 'react';
import { getCareSession } from '../adapters/authAdapter';
import type { ConsultationRole } from './JitsiMeetRoom';
import { JitsiMeetRoom } from './JitsiMeetRoom';

export interface ConsultationRoomPageProps {
  /** Route param `:id` from `/patient/consult/:id` or `/doctor/consult/:id`. */
  consultationId: string;
  role: ConsultationRole;
  /** Unique Jitsi URL returned by `POST /api/v1/consultations/book` or `GET /api/v1/doctor/queue`. */
  jitsiRoomUrl: string | null | undefined;
  partnerLabel?: string | null;
  hospitalLabel?: string | null;
  slotStart?: string | null;
  slotEnd?: string | null;
  consentActive?: boolean;
  consentExpiresAt?: string | null;
  displayName?: string | null;
  allowedHosts?: readonly string[];
  onBack?: () => void;
}

/**
 * Route-ready page component for both `/patient/consult/:id` and `/doctor/consult/:id`.
 * Renders the embedded Jitsi room with role-appropriate privacy & connection guidance.
 */
export const ConsultationRoomPage: React.FC<ConsultationRoomPageProps> = ({
  consultationId,
  role,
  jitsiRoomUrl,
  partnerLabel,
  hospitalLabel,
  slotStart,
  slotEnd,
  consentActive,
  consentExpiresAt,
  displayName,
  allowedHosts,
  onBack,
}) => {
  const session = getCareSession();
  const effectiveDisplayName = displayName ?? session?.displayName ?? null;
  const isDoctor = role === 'doctor';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <div className="mx-auto max-w-6xl space-y-4 px-4 py-6 sm:px-6 lg:px-8">
        <header className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-teal-700">
              {isDoctor ? 'Clinician Tele-Consultation' : 'Patient Tele-Consultation'}
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
              Video Consultation Room
            </h1>
            <p className="mt-0.5 text-sm text-slate-600">
              {isDoctor
                ? 'Private consultation session. Only consented clinical summaries are shared during the active window.'
                : 'Private video visit with your assigned doctor. You can revoke temporary record access anytime from Privacy & Consent Control.'}
            </p>
          </div>
          <span className="inline-flex shrink-0 items-center gap-2 self-start rounded-full border border-slate-200 bg-white px-3 py-1 font-mono text-xs text-slate-700 sm:self-auto">
            Session: {consultationId}
          </span>
        </header>

        <JitsiMeetRoom
          consultationId={consultationId}
          role={role}
          jitsiRoomUrl={jitsiRoomUrl}
          displayName={effectiveDisplayName}
          partnerLabel={partnerLabel}
          hospitalLabel={hospitalLabel}
          slotStart={slotStart}
          slotEnd={slotEnd}
          consentActive={consentActive}
          consentExpiresAt={consentExpiresAt}
          allowedHosts={allowedHosts}
          onBack={onBack}
        />

        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950">
          <strong className="font-semibold">Clinical safety reminder:</strong> If severe
          breathing difficulty, chest pain, heavy bleeding, confusion, or severe
          dehydration develops during the call, end the video visit and seek immediate
          in-person emergency care.
        </div>
      </div>
    </div>
  );
};
