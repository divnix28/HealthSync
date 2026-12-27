import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../adapters/apiClient';
import { getCareSession } from '../adapters/authAdapter';
import { fetchDoctorQueue } from '../adapters/careApi';
import type {
  CompleteConsultationResponse,
  DoctorQueueItem,
} from '../adapters/types';
import { JitsiMeetRoom } from '../consult/JitsiMeetRoom';
import { formatDateTime } from '../patient/utils';
import { DoctorQueueList } from './DoctorQueueList';
import { PrescriptionForm } from './PrescriptionForm';
import { TriageSummaryPanel } from './TriageSummaryPanel';

export interface DoctorWorkspaceProps {
  /** Optional consultation ID from route `/doctor/consult/:id` to auto-select. */
  initialConsultationId?: string | null;
  /** Optional custom Jitsi host allowlist for self-hosted deployments. */
  allowedJitsiHosts?: readonly string[];
  /** Optional callback when doctor selects a consultation (e.g. to sync router URL). */
  onSelectConsultation?: (consultationId: string) => void;
}

export const DoctorWorkspace: React.FC<DoctorWorkspaceProps> = ({
  initialConsultationId = null,
  allowedJitsiHosts,
  onSelectConsultation,
}) => {
  const session = getCareSession();
  const [doctorId, setDoctorId] = useState<string>('');
  const [queue, setQueue] = useState<DoctorQueueItem[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(
    initialConsultationId,
  );
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [completionBanner, setCompletionBanner] =
    useState<CompleteConsultationResponse | null>(null);

  const abortRef = useRef<AbortController | null>(null);

  const loadQueue = useCallback(async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setIsLoading(true);
    setErrorMessage(null);
    try {
      const response = await fetchDoctorQueue(controller.signal);
      setDoctorId(response.doctor_id);
      setQueue(response.queue);

      setSelectedId((prev) => {
        if (prev && response.queue.some((item) => item.consultation_id === prev)) {
          return prev;
        }
        if (
          initialConsultationId &&
          response.queue.some(
            (item) => item.consultation_id === initialConsultationId,
          )
        ) {
          return initialConsultationId;
        }
        const firstActive = response.queue.find(
          (item) => item.status.toLowerCase() !== 'completed',
        );
        return firstActive?.consultation_id ?? response.queue[0]?.consultation_id ?? null;
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setErrorMessage(
        err instanceof ApiError
          ? err.detail
          : 'Unable to load your cross-hospital consultation queue right now.',
      );
    } finally {
      if (!controller.signal.aborted) {
        setIsLoading(false);
      }
    }
  }, [initialConsultationId]);

  useEffect(() => {
    void loadQueue();
    return () => {
      abortRef.current?.abort();
    };
  }, [loadQueue]);

  // Keep selection synced if route param changes
  useEffect(() => {
    if (
      initialConsultationId &&
      queue.some((item) => item.consultation_id === initialConsultationId)
    ) {
      setSelectedId(initialConsultationId);
    }
  }, [initialConsultationId, queue]);

  const activeItem = useMemo(
    () => queue.find((item) => item.consultation_id === selectedId) ?? null,
    [queue, selectedId],
  );

  const activeConsentCount = useMemo(
    () => queue.filter((item) => item.consent_active).length,
    [queue],
  );

  const handleSelectItem = (item: DoctorQueueItem) => {
    setSelectedId(item.consultation_id);
    setCompletionBanner(null);
    onSelectConsultation?.(item.consultation_id);
  };

  const handleCompleted = (result: CompleteConsultationResponse) => {
    setCompletionBanner(result);
    // Immediately reflect closed consent & drop cached triage summary in UI state
    setQueue((prev) =>
      prev.map((item) =>
        item.consultation_id === result.consultation_id
          ? {
              ...item,
              status: result.status || 'completed',
              consent_active: result.consent_closed ? false : item.consent_active,
              triage_summary: result.consent_closed ? null : item.triage_summary,
            }
          : item,
      ),
    );
    void loadQueue();
  };

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <div className="mx-auto max-w-[1440px] space-y-5 px-4 py-5 sm:px-6 lg:px-8">
        {/* Workspace header */}
        <header className="flex flex-col gap-3 border-b border-slate-200 pb-4 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <p className="text-xs font-semibold uppercase tracking-wider text-teal-700">
              Cross-Hospital Tele-Consultation Network
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
              Doctor Consultation Workspace
            </h1>
            <p className="mt-0.5 text-sm text-slate-600">
              Unified queue across participating hospitals with consent-gated triage summaries, live Jitsi calls, and structured prescribing.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {(session?.displayName || doctorId) && (
              <span className="rounded-full border border-slate-200 bg-white px-3 py-1 text-xs font-medium text-slate-700 shadow-sm">
                Clinician:{' '}
                <strong className="text-slate-900">
                  {session?.displayName ?? doctorId}
                </strong>
              </span>
            )}
            <span className="rounded-full border border-emerald-200 bg-emerald-50 px-3 py-1 text-xs font-medium text-emerald-800">
              {activeConsentCount} active consent{activeConsentCount === 1 ? '' : 's'}
            </span>
          </div>
        </header>

        {errorMessage && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900"
          >
            <span>{errorMessage}</span>
            <button
              type="button"
              onClick={() => void loadQueue()}
              className="rounded-lg bg-rose-700 px-3 py-1 text-xs font-semibold text-white hover:bg-rose-800"
            >
              Retry
            </button>
          </div>
        )}

        {completionBanner && (
          <div
            role="status"
            aria-live="polite"
            className="rounded-2xl border border-emerald-300 bg-emerald-50 px-4 py-3.5 text-sm text-emerald-950 shadow-sm"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <strong className="font-semibold">
                  Consultation {completionBanner.consultation_id} completed.
                </strong>{' '}
                Prescription ID:{' '}
                <span className="font-mono font-semibold">
                  {completionBanner.prescription_id}
                </span>{' '}
                · Saved {formatDateTime(completionBanner.completed_at)}.
              </div>
              <span className="rounded-full bg-emerald-600 px-2.5 py-0.5 text-xs font-semibold text-white">
                {completionBanner.consent_closed
                  ? 'Patient consent window closed'
                  : 'Status updated'}
              </span>
            </div>
          </div>
        )}

        {/* Main Workspace Grid: Queue Sidebar + Side-by-Side Active Consultation */}
        <div className="grid gap-5 xl:grid-cols-12">
          <div className="xl:col-span-3">
            <DoctorQueueList
              items={queue}
              selectedConsultationId={selectedId}
              isLoading={isLoading}
              onSelect={handleSelectItem}
              onRefresh={() => void loadQueue()}
            />
          </div>

          <div className="xl:col-span-9">
            {!activeItem ? (
              <div className="flex min-h-[420px] flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white p-8 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-teal-50 text-teal-700">
                  <svg
                    className="h-6 w-6"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    aria-hidden="true"
                  >
                    <rect x="3" y="5" width="14" height="14" rx="2" />
                    <path d="m17 10 4-2v8l-4-2v-4Z" strokeLinejoin="round" />
                  </svg>
                </div>
                <h2 className="mt-3 text-base font-semibold text-slate-900">
                  {isLoading
                    ? 'Loading your consultation queue…'
                    : 'Select a consultation from the queue'}
                </h2>
                <p className="mt-1 max-w-md text-xs text-slate-600">
                  Choose an appointment on the left to open the live Jitsi video call alongside the patient’s consent-gated triage summary and prescription form.
                </p>
              </div>
            ) : (
              <div className="grid gap-5 lg:grid-cols-12">
                {/* Left side: Live Embedded Jitsi Call */}
                <div className="lg:col-span-7">
                  <JitsiMeetRoom
                    consultationId={activeItem.consultation_id}
                    role="doctor"
                    jitsiRoomUrl={activeItem.jitsi_room_url}
                    displayName={session?.displayName || doctorId || 'Doctor'}
                    partnerLabel={`Patient ${activeItem.patient_ref}`}
                    hospitalLabel={activeItem.hospital_id}
                    slotStart={activeItem.slot_start}
                    slotEnd={activeItem.slot_end}
                    consentActive={activeItem.consent_active}
                    consentExpiresAt={activeItem.consent_expires_at}
                    allowedHosts={allowedJitsiHosts}
                    compact
                  />
                </div>

                {/* Right side: Pre-filled Triage Summary + Structured Prescription Form */}
                <div className="space-y-4 lg:col-span-5">
                  <TriageSummaryPanel
                    patientRef={activeItem.patient_ref}
                    consentActive={activeItem.consent_active}
                    consentExpiresAt={activeItem.consent_expires_at}
                    triageSummary={activeItem.triage_summary}
                    consultationStatus={activeItem.status}
                  />

                  <PrescriptionForm
                    key={activeItem.consultation_id}
                    consultationId={activeItem.consultation_id}
                    isCompleted={activeItem.status.toLowerCase() === 'completed'}
                    onCompleted={handleCompleted}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
