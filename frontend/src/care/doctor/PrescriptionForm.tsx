import React, { useState } from 'react';
import { ApiError } from '../adapters/apiClient';
import { completeConsultation } from '../adapters/careApi';
import type {
  CompleteConsultationRequest,
  CompleteConsultationResponse,
  PrescriptionItem,
} from '../adapters/types';

export interface PrescriptionFormProps {
  consultationId: string;
  isCompleted: boolean;
  onCompleted: (result: CompleteConsultationResponse) => void;
}

interface DraftPrescription {
  id: string;
  medication: string;
  dosage: string;
  frequency: string;
  duration_days: string;
  instructions: string;
}

const FREQUENCY_PRESETS = [
  'Once daily',
  'Twice daily',
  'Three times daily',
  'Every 6 hours',
  'As needed',
];

function createEmptyMedication(index: number): DraftPrescription {
  return {
    id: `rx_${Date.now()}_${index}`,
    medication: '',
    dosage: '',
    frequency: 'Twice daily',
    duration_days: '5',
    instructions: '',
  };
}

export const PrescriptionForm: React.FC<PrescriptionFormProps> = ({
  consultationId,
  isCompleted,
  onCompleted,
}) => {
  const [assessmentSummary, setAssessmentSummary] = useState('');
  const [clinicalNotes, setClinicalNotes] = useState('');
  const [prescriptions, setPrescriptions] = useState<DraftPrescription[]>([]);
  const [followUpDays, setFollowUpDays] = useState('');
  const [referralNeeded, setReferralNeeded] = useState(false);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const addPrescription = () => {
    setPrescriptions((prev) => [...prev, createEmptyMedication(prev.length)]);
  };

  const removePrescription = (id: string) => {
    setPrescriptions((prev) => prev.filter((item) => item.id !== id));
  };

  const updatePrescription = (
    id: string,
    field: keyof Omit<DraftPrescription, 'id'>,
    value: string,
  ) => {
    setPrescriptions((prev) =>
      prev.map((item) => (item.id === id ? { ...item, [field]: value } : item)),
    );
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (isCompleted || isSubmitting) return;
    setErrorMessage(null);

    const trimmedAssessment = assessmentSummary.trim();
    const trimmedNotes = clinicalNotes.trim();

    if (!trimmedAssessment) {
      setErrorMessage('Please enter a brief clinical assessment summary before completing.');
      return;
    }
    if (!trimmedNotes) {
      setErrorMessage('Please enter clinical notes before completing the consultation.');
      return;
    }

    const formattedRx: PrescriptionItem[] = [];
    for (let i = 0; i < prescriptions.length; i += 1) {
      const row = prescriptions[i];
      const medication = row.medication.trim();
      const dosage = row.dosage.trim();
      const frequency = row.frequency.trim();
      const duration = Number.parseInt(row.duration_days, 10);
      const instructions = row.instructions.trim();

      if (!medication || !dosage || !frequency) {
        setErrorMessage(
          `Prescription #${i + 1}: medication, dosage, and frequency are required (or remove the row).`,
        );
        return;
      }
      if (Number.isNaN(duration) || duration < 1 || duration > 365) {
        setErrorMessage(
          `Prescription #${i + 1}: duration must be between 1 and 365 days.`,
        );
        return;
      }

      formattedRx.push({
        medication,
        dosage,
        frequency,
        duration_days: duration,
        ...(instructions ? { instructions } : {}),
      });
    }

    let parsedFollowUp: number | null = null;
    if (followUpDays.trim()) {
      const n = Number.parseInt(followUpDays, 10);
      if (Number.isNaN(n) || n < 1 || n > 180) {
        setErrorMessage('Follow-up days must be between 1 and 180 (or left blank).');
        return;
      }
      parsedFollowUp = n;
    }

    // Strict payload matching backend CompleteConsultationRequest (extra="forbid")
    const payload: CompleteConsultationRequest = {
      assessment_summary: trimmedAssessment,
      clinical_notes: trimmedNotes,
      prescriptions: formattedRx,
      follow_up_days: parsedFollowUp,
      referral_needed: referralNeeded,
    };

    setIsSubmitting(true);
    try {
      const result = await completeConsultation(consultationId, payload);
      onCompleted(result);
    } catch (err) {
      if (err instanceof ApiError && err.isConflict) {
        setErrorMessage(
          'This consultation has already been completed. Refresh the queue to view its updated status.',
        );
      } else {
        setErrorMessage(
          err instanceof ApiError
            ? err.detail
            : 'Unable to save consultation notes right now. Please try again.',
        );
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isCompleted) {
    return (
      <section className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-4">
        <div className="flex items-center gap-2 text-emerald-900">
          <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-emerald-600 text-xs font-bold text-white">
            ✓
          </span>
          <h3 className="text-sm font-semibold">Consultation Completed</h3>
        </div>
        <p className="mt-1.5 text-xs text-emerald-800">
          The prescription and clinical notes have been saved, and the patient’s temporary consent window has been closed.
        </p>
      </section>
    );
  }

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      aria-label="Structured prescription and clinical notes form"
      className="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"
    >
      <div>
        <h3 className="text-sm font-semibold text-slate-900">
          Clinical Notes & Prescription
        </h3>
        <p className="mt-0.5 text-xs text-slate-600">
          Completing this form saves the prescription record and closes the patient’s temporary consent token.
        </p>
      </div>

      {/* Assessment summary */}
      <div>
        <div className="flex items-center justify-between">
          <label
            htmlFor={`assessment-${consultationId}`}
            className="text-xs font-semibold text-slate-800"
          >
            Assessment summary <span className="text-rose-600">*</span>
          </label>
          <span className="text-[11px] text-slate-400">
            {assessmentSummary.length}/1000
          </span>
        </div>
        <textarea
          id={`assessment-${consultationId}`}
          required
          maxLength={1000}
          rows={2}
          value={assessmentSummary}
          onChange={(e) => setAssessmentSummary(e.target.value)}
          placeholder="Concise clinician assessment and impression…"
          className="mt-1 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500/20"
        />
      </div>

      {/* Clinical notes */}
      <div>
        <div className="flex items-center justify-between">
          <label
            htmlFor={`notes-${consultationId}`}
            className="text-xs font-semibold text-slate-800"
          >
            Clinical notes & care advice <span className="text-rose-600">*</span>
          </label>
          <span className="text-[11px] text-slate-400">
            {clinicalNotes.length}/4000
          </span>
        </div>
        <textarea
          id={`notes-${consultationId}`}
          required
          maxLength={4000}
          rows={4}
          value={clinicalNotes}
          onChange={(e) => setClinicalNotes(e.target.value)}
          placeholder="History reviewed, advice given, hydration/rest instructions, return precautions…"
          className="mt-1 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500/20"
        />
      </div>

      {/* Dynamic Prescriptions list */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-800">
            Prescriptions ({prescriptions.length})
          </span>
          <button
            type="button"
            onClick={addPrescription}
            className="inline-flex items-center gap-1 rounded-lg border border-teal-300 bg-teal-50 px-2.5 py-1 text-xs font-semibold text-teal-800 transition hover:bg-teal-100"
          >
            + Add medication
          </button>
        </div>

        {prescriptions.length === 0 ? (
          <p className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3 py-3 text-center text-xs text-slate-500">
            No medications added. Click “+ Add medication” if prescribing treatment.
          </p>
        ) : (
          <div className="space-y-3">
            {prescriptions.map((item, idx) => (
              <div
                key={item.id}
                className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2.5"
              >
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                    Medication #{idx + 1}
                  </span>
                  <button
                    type="button"
                    onClick={() => removePrescription(item.id)}
                    className="text-[11px] font-medium text-rose-700 hover:text-rose-900"
                  >
                    Remove
                  </button>
                </div>

                <div className="grid gap-2 sm:grid-cols-2">
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600">
                      Medication name *
                    </label>
                    <input
                      type="text"
                      maxLength={200}
                      value={item.medication}
                      onChange={(e) =>
                        updatePrescription(item.id, 'medication', e.target.value)
                      }
                      placeholder="e.g., Paracetamol"
                      className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600">
                      Dosage *
                    </label>
                    <input
                      type="text"
                      maxLength={120}
                      value={item.dosage}
                      onChange={(e) =>
                        updatePrescription(item.id, 'dosage', e.target.value)
                      }
                      placeholder="e.g., 500 mg tablet"
                      className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </div>
                </div>

                <div className="grid gap-2 sm:grid-cols-3">
                  <div className="sm:col-span-2">
                    <label className="block text-[11px] font-medium text-slate-600">
                      Frequency *
                    </label>
                    <input
                      type="text"
                      list={`freq-presets-${consultationId}`}
                      maxLength={120}
                      value={item.frequency}
                      onChange={(e) =>
                        updatePrescription(item.id, 'frequency', e.target.value)
                      }
                      placeholder="e.g., Twice daily"
                      className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-medium text-slate-600">
                      Days *
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={item.duration_days}
                      onChange={(e) =>
                        updatePrescription(item.id, 'duration_days', e.target.value)
                      }
                      className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-600">
                    Instructions (optional)
                  </label>
                  <input
                    type="text"
                    maxLength={400}
                    value={item.instructions}
                    onChange={(e) =>
                      updatePrescription(item.id, 'instructions', e.target.value)
                    }
                    placeholder="e.g., Take after meals with plenty of fluids"
                    className="mt-0.5 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                  />
                </div>
              </div>
            ))}
          </div>
        )}

        <datalist id={`freq-presets-${consultationId}`}>
          {FREQUENCY_PRESETS.map((preset) => (
            <option key={preset} value={preset} />
          ))}
        </datalist>
      </div>

      {/* Follow-up & referral */}
      <div className="grid gap-3 border-t border-slate-100 pt-3 sm:grid-cols-2">
        <div>
          <label
            htmlFor={`followup-${consultationId}`}
            className="block text-xs font-medium text-slate-700"
          >
            Follow-up in (days, optional)
          </label>
          <input
            id={`followup-${consultationId}`}
            type="number"
            min={1}
            max={180}
            value={followUpDays}
            onChange={(e) => setFollowUpDays(e.target.value)}
            placeholder="e.g., 3"
            className="mt-1 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs text-slate-900 focus:border-teal-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500/20"
          />
        </div>

        <label className="flex cursor-pointer items-center gap-2.5 self-end rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-medium text-slate-800 hover:bg-slate-100">
          <input
            type="checkbox"
            checked={referralNeeded}
            onChange={(e) => setReferralNeeded(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
          />
          In-person referral recommended
        </label>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-900"
        >
          {errorMessage}
        </div>
      )}

      <div className="space-y-2 border-t border-slate-100 pt-3">
        <button
          type="submit"
          disabled={isSubmitting}
          className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-teal-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isSubmitting ? (
            <>
              <span
                className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white"
                aria-hidden="true"
              />
              Saving prescription & closing consent…
            </>
          ) : (
            'Complete Consultation'
          )}
        </button>
        <p className="text-center text-[11px] text-slate-500">
          Saves prescription securely and automatically revokes the temporary patient consent token.
        </p>
      </div>
    </form>
  );
};
