import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError } from '../adapters/apiClient';
import { getCarePatientId } from '../adapters/authAdapter';
import { bookConsultation, fetchAvailableDoctors } from '../adapters/careApi';
import type {
  BookConsultationResponse,
  DoctorAvailabilityItem,
  TriageAssessResponse,
} from '../adapters/types';
import {
  formatDateTime,
  formatUrgencyLabel,
  isSafeHttpUrl,
} from './utils';

export interface DoctorDiscoveryFlowProps {
  triageResult: TriageAssessResponse;
  onConsultationBooked?: (booking: BookConsultationResponse) => void;
  onSwitchToEmergency?: () => void;
  onRetakeCheck?: () => void;
}

type SlotWindowKey = 'any' | '2h' | '6h' | '24h' | '48h';

const SLOT_WINDOW_OPTIONS: { key: SlotWindowKey; label: string; hours: number | null }[] = [
  { key: 'any', label: 'Any earliest slot', hours: null },
  { key: '2h', label: 'Within 2 hours', hours: 2 },
  { key: '6h', label: 'Within 6 hours', hours: 6 },
  { key: '24h', label: 'Next 24 hours', hours: 24 },
  { key: '48h', label: 'Next 48 hours', hours: 48 },
];

const LANGUAGE_OPTIONS = [
  { value: '', label: 'All languages' },
  { value: 'English', label: 'English' },
  { value: 'Hindi', label: 'Hindi' },
];

const BASE_SPECIALTIES = [
  'General Medicine',
  'Internal Medicine',
  'Pulmonology',
  'Pediatrics',
  'Family Medicine',
  'Infectious Disease',
];

export const DoctorDiscoveryFlow: React.FC<DoctorDiscoveryFlowProps> = ({
  triageResult,
  onConsultationBooked,
  onSwitchToEmergency,
  onRetakeCheck,
}) => {
  const [specialty, setSpecialty] = useState('');
  const [language, setLanguage] = useState('');
  const [slotWindow, setSlotWindow] = useState<SlotWindowKey>('any');
  const [visitReason, setVisitReason] = useState('');

  const [doctors, setDoctors] = useState<DoctorAvailabilityItem[]>([]);
  const [discoveredSpecialties, setDiscoveredSpecialties] = useState<string[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [bookingDoctorId, setBookingDoctorId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [conflictNotice, setConflictNotice] = useState<string | null>(null);
  const [confirmedBooking, setConfirmedBooking] =
    useState<BookConsultationResponse | null>(null);
  const [bookedDoctorMeta, setBookedDoctorMeta] =
    useState<DoctorAvailabilityItem | null>(null);

  const fetchAbortRef = useRef<AbortController | null>(null);

  const isSelfCare = triageResult.urgency_tier === 'self_care_monitor';

  const specialtyOptions = useMemo(() => {
    const merged = new Set<string>([...BASE_SPECIALTIES, ...discoveredSpecialties]);
    return Array.from(merged).sort((a, b) => a.localeCompare(b));
  }, [discoveredSpecialties]);

  const loadDoctors = useCallback(async () => {
    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;

    setIsLoading(true);
    setErrorMessage(null);

    const windowDef = SLOT_WINDOW_OPTIONS.find((item) => item.key === slotWindow);
    const earliestBefore =
      windowDef && windowDef.hours !== null
        ? new Date(Date.now() + windowDef.hours * 3600 * 1000).toISOString()
        : undefined;

    try {
      const response = await fetchAvailableDoctors(
        {
          specialty: specialty || undefined,
          language: language || undefined,
          earliestBefore,
        },
        controller.signal,
      );
      setDoctors(response.doctors);

      setDiscoveredSpecialties((prev) => {
        const next = new Set(prev);
        for (const doc of response.doctors) {
          if (doc.specialty?.trim()) next.add(doc.specialty.trim());
        }
        return Array.from(next);
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return;
      setDoctors([]);
      setErrorMessage(
        err instanceof ApiError
          ? err.detail
          : 'Could not load available doctors right now. Please try again.',
      );
    } finally {
      if (!controller.signal.aborted) {
        setIsLoading(false);
      }
    }
  }, [language, slotWindow, specialty]);

  useEffect(() => {
    void loadDoctors();
    return () => {
      fetchAbortRef.current?.abort();
    };
  }, [loadDoctors]);

  const handleBook = async (doctor: DoctorAvailabilityItem) => {
    if (!doctor.earliest_slot_id || bookingDoctorId) return;

    setBookingDoctorId(doctor.doctor_id);
    setErrorMessage(null);
    setConflictNotice(null);

    const patientId = getCarePatientId();
    try {
      const response = await bookConsultation({
        doctor_id: doctor.doctor_id,
        slot_id: doctor.earliest_slot_id,
        triage_session_id: triageResult.triage_session_id,
        ...(patientId ? { patient_id: patientId } : {}),
        ...(visitReason.trim() ? { reason_for_visit: visitReason.trim() } : {}),
      });
      setConfirmedBooking(response);
      setBookedDoctorMeta(doctor);
      onConsultationBooked?.(response);
      void loadDoctors();
    } catch (err) {
      if (err instanceof ApiError && err.isConflict) {
        setConflictNotice(
          `That slot with ${doctor.name} was just booked by another patient. Live doctor availability has been refreshed so you can pick the next open slot.`,
        );
        void loadDoctors();
      } else {
        setErrorMessage(
          err instanceof ApiError
            ? err.detail
            : 'Unable to complete your booking right now. Please try again.',
        );
      }
    } finally {
      setBookingDoctorId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Triage outcome banner */}
      <section
        aria-label="Care guidance result"
        className={`rounded-2xl border p-5 shadow-sm ${
          isSelfCare
            ? 'border-emerald-200 bg-emerald-50/70'
            : 'border-amber-200 bg-amber-50/70'
        }`}
      >
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                  isSelfCare
                    ? 'bg-emerald-600 text-white'
                    : 'bg-amber-600 text-white'
                }`}
              >
                {formatUrgencyLabel(triageResult.urgency_tier)}
              </span>
              <span className="rounded-full bg-white px-2.5 py-0.5 text-xs font-medium text-slate-700 ring-1 ring-slate-200">
                Care window: {triageResult.clinical_summary.recommended_care_window}
              </span>
              <span className="rounded-full bg-white px-2.5 py-0.5 text-xs font-medium text-slate-700 ring-1 ring-slate-200">
                Urgency index: {Math.round(triageResult.risk_score)}/100
              </span>
            </div>

            <h2
              className={`text-lg font-semibold ${
                isSelfCare ? 'text-emerald-950' : 'text-amber-950'
              }`}
            >
              {isSelfCare
                ? 'Routine monitoring suggested — tele-consult available anytime'
                : 'Speak with a qualified doctor soon'}
            </h2>
            <p
              className={`text-sm leading-relaxed ${
                isSelfCare ? 'text-emerald-900' : 'text-amber-900'
              }`}
            >
              {triageResult.patient_guidance}
            </p>
            <p
              className={`text-xs font-medium ${
                isSelfCare ? 'text-emerald-800' : 'text-amber-800'
              }`}
            >
              Next step: {triageResult.recommended_action}
            </p>
          </div>

          <div className="flex shrink-0 flex-wrap gap-2">
            {onRetakeCheck && (
              <button
                type="button"
                onClick={onRetakeCheck}
                className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Re-check symptoms
              </button>
            )}
            {onSwitchToEmergency && (
              <button
                type="button"
                onClick={onSwitchToEmergency}
                className="rounded-xl border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50"
              >
                Symptoms worsening? View ERs
              </button>
            )}
          </div>
        </div>

        <p className="mt-3 border-t border-black/5 pt-2.5 text-[11px] text-slate-700">
          <strong>Non-diagnostic disclaimer:</strong> {triageResult.disclaimer}
        </p>
      </section>

      {/* Booking confirmation card */}
      {confirmedBooking && (
        <section
          role="status"
          aria-live="polite"
          className="rounded-2xl border border-teal-300 bg-teal-50 p-5 shadow-sm"
        >
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-teal-600 text-xs font-bold text-white">
                  ✓
                </span>
                <h3 className="text-base font-semibold text-teal-950">
                  Tele-Consultation Booked
                </h3>
              </div>
              <p className="text-sm text-teal-900">
                Appointment with{' '}
                <strong>
                  {bookedDoctorMeta?.name ?? confirmedBooking.doctor_id}
                </strong>
                {bookedDoctorMeta?.hospital_name
                  ? ` (${bookedDoctorMeta.hospital_name})`
                  : ''}
                .
              </p>
              <dl className="mt-2 grid gap-x-6 gap-y-1 text-xs text-teal-900 sm:grid-cols-2">
                <div>
                  <dt className="inline font-medium text-teal-800">Slot: </dt>
                  <dd className="inline">
                    {formatDateTime(confirmedBooking.slot_start)} –{' '}
                    {formatDateTime(confirmedBooking.slot_end)}
                  </dd>
                </div>
                <div>
                  <dt className="inline font-medium text-teal-800">
                    Consultation ID:{' '}
                  </dt>
                  <dd className="inline font-mono">
                    {confirmedBooking.consultation_id}
                  </dd>
                </div>
                <div>
                  <dt className="inline font-medium text-teal-800">
                    Triage summary attached:{' '}
                  </dt>
                  <dd className="inline">
                    {confirmedBooking.triage_summary_attached ? 'Yes' : 'No'}
                  </dd>
                </div>
                <div>
                  <dt className="inline font-medium text-teal-800">
                    Doctor consent expires:{' '}
                  </dt>
                  <dd className="inline">
                    {formatDateTime(confirmedBooking.consent_expires_at)}
                  </dd>
                </div>
              </dl>
              <p className="text-xs text-teal-800/90">
                A temporary, revocable consent token has been added to your Privacy &
                Consent Control panel below.
              </p>
            </div>

            {isSafeHttpUrl(confirmedBooking.jitsi_room_url) && (
              <a
                href={confirmedBooking.jitsi_room_url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex shrink-0 items-center justify-center rounded-xl bg-teal-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-700"
              >
                Open Video Room
              </a>
            )}
          </div>
        </section>
      )}

      {/* Cross-Hospital Doctor Discovery */}
      <section
        aria-label="Cross-Hospital Doctor Discovery"
        className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
      >
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              Available Doctors Across Partner Hospitals
            </h3>
            <p className="text-sm text-slate-600">
              Ordered automatically by earliest open tele-consultation slot.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void loadDoctors()}
            disabled={isLoading}
            className="inline-flex items-center justify-center rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {isLoading ? 'Refreshing…' : 'Refresh slots'}
          </button>
        </div>

        {/* Filters */}
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div>
            <label
              htmlFor="doctor-filter-specialty"
              className="block text-xs font-medium text-slate-600"
            >
              Specialty
            </label>
            <select
              id="doctor-filter-specialty"
              value={specialty}
              onChange={(e) => setSpecialty(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500/20"
            >
              <option value="">All specialties</option>
              {specialtyOptions.map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="doctor-filter-language"
              className="block text-xs font-medium text-slate-600"
            >
              Language
            </label>
            <select
              id="doctor-filter-language"
              value={language}
              onChange={(e) => setLanguage(e.target.value)}
              className="mt-1 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500/20"
            >
              {LANGUAGE_OPTIONS.map((opt) => (
                <option key={opt.value || 'all'} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label
              htmlFor="doctor-filter-slot"
              className="block text-xs font-medium text-slate-600"
            >
              Earliest slot
            </label>
            <select
              id="doctor-filter-slot"
              value={slotWindow}
              onChange={(e) => setSlotWindow(e.target.value as SlotWindowKey)}
              className="mt-1 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-900 focus:border-teal-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500/20"
            >
              {SLOT_WINDOW_OPTIONS.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="mt-3">
          <label
            htmlFor="visit-reason-input"
            className="block text-xs font-medium text-slate-600"
          >
            Optional note for the doctor (shared only with your active consent)
          </label>
          <input
            id="visit-reason-input"
            type="text"
            maxLength={500}
            value={visitReason}
            onChange={(e) => setVisitReason(e.target.value)}
            placeholder="e.g., Fever for 2 days, prefer Hindi conversation"
            className="mt-1 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500/20"
          />
        </div>

        {conflictNotice && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
          >
            {conflictNotice}
          </div>
        )}

        {errorMessage && (
          <div
            role="alert"
            className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900"
          >
            {errorMessage}
          </div>
        )}

        {/* Doctor results */}
        <div className="mt-5">
          {isLoading ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {[0, 1].map((idx) => (
                <div
                  key={idx}
                  className="h-32 animate-pulse rounded-xl border border-slate-200 bg-slate-100"
                />
              ))}
            </div>
          ) : doctors.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center">
              <p className="text-sm font-medium text-slate-700">
                No doctors match the selected filters right now.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSpecialty('');
                  setLanguage('');
                  setSlotWindow('any');
                }}
                className="mt-3 rounded-xl bg-teal-600 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-700"
              >
                Clear filters
              </button>
            </div>
          ) : (
            <ul className="grid gap-3 md:grid-cols-2">
              {doctors.map((doctor) => {
                const isBooking = bookingDoctorId === doctor.doctor_id;
                const hasSlot = Boolean(doctor.earliest_slot_id);
                return (
                  <li
                    key={doctor.doctor_id}
                    className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-4 transition hover:border-teal-300 hover:shadow-sm"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h4 className="text-sm font-semibold text-slate-900">
                            {doctor.name}
                          </h4>
                          <p className="text-xs font-medium text-teal-700">
                            {doctor.specialty}
                          </p>
                        </div>
                        <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                          {doctor.available_slot_count} open slot
                          {doctor.available_slot_count === 1 ? '' : 's'}
                        </span>
                      </div>

                      <p className="mt-1.5 text-xs text-slate-600">
                        {doctor.hospital_name}
                      </p>

                      {doctor.languages.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {doctor.languages.map((lang) => (
                            <span
                              key={lang}
                              className="rounded-md bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700 ring-1 ring-slate-200"
                            >
                              {lang}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
                      <div className="text-xs text-slate-600">
                        <span className="block text-[11px] uppercase tracking-wide text-slate-400">
                          Earliest slot
                        </span>
                        <span className="font-semibold text-slate-900">
                          {doctor.earliest_slot_start
                            ? formatDateTime(doctor.earliest_slot_start)
                            : 'None available'}
                        </span>
                      </div>

                      <button
                        type="button"
                        disabled={!hasSlot || Boolean(bookingDoctorId)}
                        onClick={() => void handleBook(doctor)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-teal-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:ring-offset-1 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {isBooking ? (
                          <>
                            <span
                              className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-white/40 border-t-white"
                              aria-hidden="true"
                            />
                            Booking…
                          </>
                        ) : hasSlot ? (
                          'Book 1-Click'
                        ) : (
                          'No Open Slot'
                        )}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
};
