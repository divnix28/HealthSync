import React, { useMemo, useState } from 'react';
import { ApiError } from '../adapters/apiClient';
import { getCarePatientId } from '../adapters/authAdapter';
import { assessTriage } from '../adapters/careApi';
import type {
  AgeGroup,
  RedFlagSigns,
  SelectedLocation,
  SeverityLevel,
  TemperatureBand,
  TriageAssessRequest,
  TriageAssessResponse,
} from '../adapters/types';
import { humanizeCode, todayIsoDate } from './utils';

export interface SymptomCheckWizardProps {
  location: SelectedLocation | null;
  onComplete: (result: TriageAssessResponse) => void;
  onRequireLocation?: () => void;
}

const TOTAL_STEPS = 4;

const STEP_LABELS = [
  'About & Fever',
  'Symptoms',
  'Warning Signs',
  'Review & Submit',
] as const;

const AGE_GROUPS: { value: AgeGroup; label: string; hint: string }[] = [
  { value: 'infant', label: 'Infant', hint: 'Under 2 yrs' },
  { value: 'child', label: 'Child', hint: '2–17 yrs' },
  { value: 'adult', label: 'Adult', hint: '18–59 yrs' },
  { value: 'older_adult', label: 'Older adult', hint: '60+ yrs' },
];

const TEMP_BANDS: { value: TemperatureBand; label: string; hint: string }[] = [
  { value: 'none', label: 'No fever', hint: 'Normal' },
  { value: 'low_grade', label: 'Low-grade', hint: 'Mildly warm' },
  { value: 'moderate', label: 'Moderate', hint: 'Clearly warm' },
  { value: 'high', label: 'High', hint: 'Hot / shivering' },
  { value: 'very_high', label: 'Very high', hint: 'Severe heat' },
];

const SEVERITY_OPTIONS: { value: SeverityLevel; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'mild', label: 'Mild' },
  { value: 'moderate', label: 'Moderate' },
  { value: 'severe', label: 'Severe' },
];

const RED_FLAG_FIELDS: {
  key: keyof RedFlagSigns;
  label: string;
  description: string;
}[] = [
  {
    key: 'severe_breathing_distress',
    label: 'Severe trouble breathing',
    description: 'Gasping, unable to finish sentences, or lips turning bluish.',
  },
  {
    key: 'oxygen_saturation_below_92',
    label: 'Low oxygen reading (SpO2 below 92%)',
    description: 'If checked with a pulse oximeter.',
  },
  {
    key: 'chest_pain_or_pressure',
    label: 'Chest pain or heavy pressure',
    description: 'Tightness, squeezing, or persistent pain in the chest.',
  },
  {
    key: 'persistent_high_fever_with_bleeding',
    label: 'Persistent high fever with bleeding',
    description: 'Ongoing high fever together with any unusual bleeding.',
  },
  {
    key: 'bleeding_gums_or_nose',
    label: 'Bleeding gums or nosebleeds',
    description: 'Unexplained bleeding spots, gum bleeding, or nosebleed.',
  },
  {
    key: 'severe_dehydration',
    label: 'Severe dehydration',
    description: 'Unable to keep liquids down, very little urine, extreme thirst.',
  },
  {
    key: 'confusion_or_altered_mental_status',
    label: 'Sudden confusion or extreme drowsiness',
    description: 'Hard to stay awake, disoriented, or behaving unusually.',
  },
  {
    key: 'unresponsive_or_seizure',
    label: 'Unresponsive or seizure / fits',
    description: 'Fainting, shaking episode, or unable to wake up.',
  },
];

interface WizardFormState {
  age_group: AgeGroup;
  has_comorbidities: boolean;
  pregnant: boolean;
  temperature_band: TemperatureBand;
  fever_duration_days: number;
  symptom_onset_date: string;
  // Vector-borne febrile domain (dengue)
  body_ache_or_joint_pain: SeverityLevel;
  retro_orbital_pain: boolean;
  skin_rash: boolean;
  chills: boolean;
  fatigue: SeverityLevel;
  // Respiratory domain (respiratory)
  cough: SeverityLevel;
  shortness_of_breath: SeverityLevel;
  sore_throat: boolean;
  runny_nose_or_congestion: boolean;
  wheezing: boolean;
  chest_tightness: boolean;
  // GI & hydration domain (waterborne)
  diarrhea_episodes_24h: number;
  vomiting_episodes_24h: number;
  abdominal_pain: SeverityLevel;
  unable_to_keep_fluids: boolean;
  dark_or_minimal_urine: boolean;
  dizziness_on_standing: boolean;
  // Safety floor red flags
  red_flag_signs: RedFlagSigns;
}

function createInitialState(): WizardFormState {
  return {
    age_group: 'adult',
    has_comorbidities: false,
    pregnant: false,
    temperature_band: 'none',
    fever_duration_days: 0,
    symptom_onset_date: '',
    body_ache_or_joint_pain: 'none',
    retro_orbital_pain: false,
    skin_rash: false,
    chills: false,
    fatigue: 'none',
    cough: 'none',
    shortness_of_breath: 'none',
    sore_throat: false,
    runny_nose_or_congestion: false,
    wheezing: false,
    chest_tightness: false,
    diarrhea_episodes_24h: 0,
    vomiting_episodes_24h: 0,
    abdominal_pain: 'none',
    unable_to_keep_fluids: false,
    dark_or_minimal_urine: false,
    dizziness_on_standing: false,
    red_flag_signs: {
      severe_breathing_distress: false,
      persistent_high_fever_with_bleeding: false,
      confusion_or_altered_mental_status: false,
      severe_dehydration: false,
      chest_pain_or_pressure: false,
      bleeding_gums_or_nose: false,
      oxygen_saturation_below_92: false,
      unresponsive_or_seizure: false,
    },
  };
}

interface SeveritySelectorProps {
  label: string;
  value: SeverityLevel;
  onChange: (value: SeverityLevel) => void;
}

const SeveritySelector: React.FC<SeveritySelectorProps> = ({
  label,
  value,
  onChange,
}) => (
  <div>
    <span className="block text-sm font-medium text-slate-800">{label}</span>
    <div className="mt-1.5 grid grid-cols-4 gap-1.5" role="group" aria-label={label}>
      {SEVERITY_OPTIONS.map((opt) => {
        const active = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            onClick={() => onChange(opt.value)}
            aria-pressed={active}
            className={`rounded-lg border px-2 py-1.5 text-xs font-medium transition focus:outline-none focus:ring-2 focus:ring-teal-500 ${
              active
                ? 'border-teal-600 bg-teal-600 text-white'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  </div>
);

export const SymptomCheckWizard: React.FC<SymptomCheckWizardProps> = ({
  location,
  onComplete,
  onRequireLocation,
}) => {
  const [step, setStep] = useState(0);
  const [form, setForm] = useState<WizardFormState>(createInitialState);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const activeRedFlags = useMemo(
    () =>
      RED_FLAG_FIELDS.filter((item) => form.red_flag_signs[item.key]).map(
        (item) => item.label,
      ),
    [form.red_flag_signs],
  );

  const symptomSummaryChips = useMemo(() => {
    const chips: string[] = [];
    if (form.temperature_band !== 'none') {
      chips.push(
        `${humanizeCode(form.temperature_band)} fever (${form.fever_duration_days}d)`,
      );
    }
    if (form.body_ache_or_joint_pain !== 'none') {
      chips.push(`Body/joint ache (${form.body_ache_or_joint_pain})`);
    }
    if (form.retro_orbital_pain) chips.push('Pain behind eyes');
    if (form.skin_rash) chips.push('Skin rash');
    if (form.chills) chips.push('Chills');
    if (form.fatigue !== 'none') chips.push(`Fatigue (${form.fatigue})`);
    if (form.cough !== 'none') chips.push(`Cough (${form.cough})`);
    if (form.shortness_of_breath !== 'none') {
      chips.push(`Shortness of breath (${form.shortness_of_breath})`);
    }
    if (form.sore_throat) chips.push('Sore throat');
    if (form.runny_nose_or_congestion) chips.push('Congestion / runny nose');
    if (form.wheezing) chips.push('Wheezing');
    if (form.chest_tightness) chips.push('Chest tightness');
    if (form.diarrhea_episodes_24h > 0) {
      chips.push(`Loose stools (${form.diarrhea_episodes_24h} in 24h)`);
    }
    if (form.vomiting_episodes_24h > 0) {
      chips.push(`Vomiting (${form.vomiting_episodes_24h} in 24h)`);
    }
    if (form.abdominal_pain !== 'none') {
      chips.push(`Stomach pain (${form.abdominal_pain})`);
    }
    if (form.unable_to_keep_fluids) chips.push('Unable to keep fluids');
    if (form.dark_or_minimal_urine) chips.push('Dark or minimal urine');
    if (form.dizziness_on_standing) chips.push('Dizziness on standing');
    return chips;
  }, [form]);

  const updateRedFlag = (key: keyof RedFlagSigns, checked: boolean) => {
    setForm((prev) => ({
      ...prev,
      red_flag_signs: {
        ...prev.red_flag_signs,
        [key]: checked,
      },
    }));
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setErrorMessage(null);

    if (!location) {
      setErrorMessage(
        'Please select your location above (via GPS or locality search) before running the symptom check.',
      );
      onRequireLocation?.();
      return;
    }

    const patientId = getCarePatientId();
    // Exact contract payload matching backend TriageAssessRequest (extra="forbid")
    const payload: TriageAssessRequest = {
      fever_duration_days: Math.max(0, Math.min(60, form.fever_duration_days)),
      temperature_band: form.temperature_band,
      respiratory_symptoms: {
        cough: form.cough,
        sore_throat: form.sore_throat,
        runny_nose_or_congestion: form.runny_nose_or_congestion,
        wheezing: form.wheezing,
        shortness_of_breath: form.shortness_of_breath,
        chest_tightness: form.chest_tightness,
      },
      gi_dehydration_symptoms: {
        diarrhea_episodes_24h: Math.max(0, Math.min(50, form.diarrhea_episodes_24h)),
        vomiting_episodes_24h: Math.max(0, Math.min(50, form.vomiting_episodes_24h)),
        abdominal_pain: form.abdominal_pain,
        unable_to_keep_fluids: form.unable_to_keep_fluids,
        dark_or_minimal_urine: form.dark_or_minimal_urine,
        dizziness_on_standing: form.dizziness_on_standing,
      },
      vector_pain_symptoms: {
        body_ache_or_joint_pain: form.body_ache_or_joint_pain,
        retro_orbital_pain: form.retro_orbital_pain,
        skin_rash: form.skin_rash,
        chills: form.chills,
        fatigue: form.fatigue,
      },
      red_flag_signs: form.red_flag_signs,
      age_group: form.age_group,
      has_comorbidities: form.has_comorbidities,
      pregnant: form.pregnant,
      ward_id: location.ward_id,
      location: {
        lat: location.coordinates.lat,
        lng: location.coordinates.lng,
      },
      ...(patientId ? { patient_id: patientId } : {}),
      ...(form.symptom_onset_date
        ? { symptom_onset_date: form.symptom_onset_date }
        : {}),
    };

    setIsSubmitting(true);
    try {
      const response = await assessTriage(payload);
      onComplete(response);
    } catch (err) {
      setErrorMessage(
        err instanceof ApiError
          ? err.detail
          : 'Could not submit your symptom check right now. Please try again.',
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <section
      aria-label="Quick Symptom Check Wizard"
      className="rounded-2xl border border-slate-200 bg-white shadow-sm"
    >
      {/* Prominent non-diagnostic disclaimer */}
      <div className="rounded-t-2xl border-b border-amber-200 bg-amber-50 px-5 py-3.5">
        <div className="flex items-start gap-2.5">
          <svg
            className="mt-0.5 h-5 w-5 shrink-0 text-amber-700"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path
              d="M12 9v4m0 4h.01M10.3 3.9 2.4 17.5A2 2 0 0 0 4.1 20.5h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          <p className="text-xs leading-relaxed text-amber-950 sm:text-sm">
            <strong className="font-semibold">Important Notice (Non-Diagnostic):</strong>{' '}
            This quick check only helps route you to the right level of care for
            febrile/vector-borne, breathing, or stomach/hydration symptoms. It does{' '}
            <strong>not</strong> provide a medical diagnosis — a qualified human doctor
            makes all clinical decisions.
          </p>
        </div>
      </div>

      <div className="p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Quick Symptom Check
            </h2>
            <p className="text-sm text-slate-600">
              Step {step + 1} of {TOTAL_STEPS}: {STEP_LABELS[step]}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setForm(createInitialState());
              setStep(0);
              setErrorMessage(null);
            }}
            className="text-xs font-medium text-slate-500 hover:text-slate-800"
          >
            Reset form
          </button>
        </div>

        {/* Step progress bar */}
        <ol className="mt-4 grid grid-cols-4 gap-2" aria-label="Wizard progress">
          {STEP_LABELS.map((label, idx) => {
            const completed = idx < step;
            const current = idx === step;
            return (
              <li key={label}>
                <button
                  type="button"
                  onClick={() => setStep(idx)}
                  aria-current={current ? 'step' : undefined}
                  className="group w-full text-left"
                >
                  <div
                    className={`h-1.5 w-full rounded-full transition ${
                      completed || current ? 'bg-teal-600' : 'bg-slate-200'
                    }`}
                  />
                  <span
                    className={`mt-1.5 hidden text-[11px] font-medium sm:block ${
                      current
                        ? 'text-teal-700'
                        : completed
                          ? 'text-slate-700'
                          : 'text-slate-400'
                    }`}
                  >
                    {idx + 1}. {label}
                  </span>
                </button>
              </li>
            );
          })}
        </ol>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-6 space-y-6">
          {/* STEP 1: About You & Fever */}
          {step === 0 && (
            <div className="space-y-5">
              <div>
                <span className="block text-sm font-medium text-slate-900">
                  Age group
                </span>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {AGE_GROUPS.map((item) => {
                    const active = form.age_group === item.value;
                    return (
                      <button
                        key={item.value}
                        type="button"
                        onClick={() =>
                          setForm((prev) => ({ ...prev, age_group: item.value }))
                        }
                        aria-pressed={active}
                        className={`rounded-xl border p-3 text-left transition focus:outline-none focus:ring-2 focus:ring-teal-500 ${
                          active
                            ? 'border-teal-600 bg-teal-50 text-teal-950'
                            : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50'
                        }`}
                      >
                        <div className="text-sm font-semibold">{item.label}</div>
                        <div className="text-xs text-slate-500">{item.hint}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 p-3.5 hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={form.has_comorbidities}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        has_comorbidities: e.target.checked,
                      }))
                    }
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                  />
                  <span>
                    <span className="block text-sm font-medium text-slate-900">
                      Existing health conditions
                    </span>
                    <span className="block text-xs text-slate-500">
                      For example diabetes, heart, lung, or kidney conditions.
                    </span>
                  </span>
                </label>

                <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 p-3.5 hover:bg-slate-50">
                  <input
                    type="checkbox"
                    checked={form.pregnant}
                    onChange={(e) =>
                      setForm((prev) => ({ ...prev, pregnant: e.target.checked }))
                    }
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                  />
                  <span>
                    <span className="block text-sm font-medium text-slate-900">
                      Currently pregnant
                    </span>
                    <span className="block text-xs text-slate-500">
                      Helps clinicians prioritize timely review.
                    </span>
                  </span>
                </label>
              </div>

              <div>
                <span className="block text-sm font-medium text-slate-900">
                  How high does your fever feel?
                </span>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
                  {TEMP_BANDS.map((band) => {
                    const active = form.temperature_band === band.value;
                    return (
                      <button
                        key={band.value}
                        type="button"
                        onClick={() =>
                          setForm((prev) => ({
                            ...prev,
                            temperature_band: band.value,
                            fever_duration_days:
                              band.value === 'none'
                                ? 0
                                : Math.max(1, prev.fever_duration_days),
                          }))
                        }
                        aria-pressed={active}
                        className={`rounded-xl border px-3 py-2.5 text-left transition focus:outline-none focus:ring-2 focus:ring-teal-500 ${
                          active
                            ? 'border-teal-600 bg-teal-50 text-teal-950'
                            : 'border-slate-200 bg-white text-slate-800 hover:bg-slate-50'
                        }`}
                      >
                        <div className="text-xs font-semibold">{band.label}</div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          {band.hint}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label
                    htmlFor="fever-days-input"
                    className="block text-sm font-medium text-slate-900"
                  >
                    Days of fever
                  </label>
                  <input
                    id="fever-days-input"
                    type="number"
                    min={0}
                    max={60}
                    value={form.fever_duration_days}
                    onChange={(e) => {
                      const val = Number.parseInt(e.target.value, 10);
                      setForm((prev) => ({
                        ...prev,
                        fever_duration_days: Number.isNaN(val)
                          ? 0
                          : Math.max(0, Math.min(60, val)),
                      }));
                    }}
                    className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                  />
                </div>

                <div>
                  <label
                    htmlFor="onset-date-input"
                    className="block text-sm font-medium text-slate-900"
                  >
                    When did symptoms start?{' '}
                    <span className="font-normal text-slate-400">(optional)</span>
                  </label>
                  <input
                    id="onset-date-input"
                    type="date"
                    max={todayIsoDate()}
                    value={form.symptom_onset_date}
                    onChange={(e) =>
                      setForm((prev) => ({
                        ...prev,
                        symptom_onset_date: e.target.value,
                      }))
                    }
                    className="mt-1.5 w-full rounded-xl border border-slate-300 px-3.5 py-2 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                  />
                </div>
              </div>
            </div>
          )}

          {/* STEP 2: Structured Symptoms (3 strictly scoped domains: dengue, respiratory, waterborne) */}
          {step === 1 && (
            <div className="space-y-5">
              {/* Group A: Fever, Body Pain & Rash (vector-borne / dengue domain) */}
              <div className="rounded-xl border border-rose-100 bg-rose-50/40 p-4">
                <h3 className="text-sm font-semibold text-rose-950">
                  Body Aches, Eye Pain & Skin
                </h3>
                <p className="mt-0.5 text-xs text-rose-800/80">
                  Vector-borne febrile symptom screening (dengue domain)
                </p>
                <div className="mt-3 grid gap-4 sm:grid-cols-2">
                  <SeveritySelector
                    label="Body ache or joint pain"
                    value={form.body_ache_or_joint_pain}
                    onChange={(v) =>
                      setForm((prev) => ({ ...prev, body_ache_or_joint_pain: v }))
                    }
                  />
                  <SeveritySelector
                    label="Unusual tiredness / fatigue"
                    value={form.fatigue}
                    onChange={(v) =>
                      setForm((prev) => ({ ...prev, fatigue: v }))
                    }
                  />
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-3">
                  {[
                    { key: 'retro_orbital_pain' as const, label: 'Pain behind the eyes' },
                    { key: 'skin_rash' as const, label: 'New skin rash' },
                    { key: 'chills' as const, label: 'Chills or shivering' },
                  ].map((item) => (
                    <label
                      key={item.key}
                      className="flex cursor-pointer items-center gap-2 rounded-lg border border-rose-200/70 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-rose-50"
                    >
                      <input
                        type="checkbox"
                        checked={form[item.key]}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            [item.key]: e.target.checked,
                          }))
                        }
                        className="h-4 w-4 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                      />
                      {item.label}
                    </label>
                  ))}
                </div>
              </div>

              {/* Group B: Breathing & Cough (respiratory domain) */}
              <div className="rounded-xl border border-amber-100 bg-amber-50/40 p-4">
                <h3 className="text-sm font-semibold text-amber-950">
                  Cough, Throat & Breathing
                </h3>
                <p className="mt-0.5 text-xs text-amber-800/80">
                  Airway symptom screening (respiratory domain)
                </p>
                <div className="mt-3 grid gap-4 sm:grid-cols-2">
                  <SeveritySelector
                    label="Cough"
                    value={form.cough}
                    onChange={(v) => setForm((prev) => ({ ...prev, cough: v }))}
                  />
                  <SeveritySelector
                    label="Shortness of breath"
                    value={form.shortness_of_breath}
                    onChange={(v) =>
                      setForm((prev) => ({ ...prev, shortness_of_breath: v }))
                    }
                  />
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  {[
                    { key: 'sore_throat' as const, label: 'Sore throat' },
                    {
                      key: 'runny_nose_or_congestion' as const,
                      label: 'Runny or blocked nose',
                    },
                    { key: 'wheezing' as const, label: 'Whistling sound when breathing (wheezing)' },
                    { key: 'chest_tightness' as const, label: 'Mild chest tightness' },
                  ].map((item) => (
                    <label
                      key={item.key}
                      className="flex cursor-pointer items-center gap-2 rounded-lg border border-amber-200/70 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-amber-50"
                    >
                      <input
                        type="checkbox"
                        checked={form[item.key]}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            [item.key]: e.target.checked,
                          }))
                        }
                        className="h-4 w-4 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                      />
                      {item.label}
                    </label>
                  ))}
                </div>
              </div>

              {/* Group C: Stomach & Hydration (waterborne domain) */}
              <div className="rounded-xl border border-sky-100 bg-sky-50/40 p-4">
                <h3 className="text-sm font-semibold text-sky-950">
                  Stomach & Hydration
                </h3>
                <p className="mt-0.5 text-xs text-sky-800/80">
                  Enteric and hydration screening (waterborne domain)
                </p>
                <div className="mt-3 grid gap-4 sm:grid-cols-3">
                  <div>
                    <label
                      htmlFor="diarrhea-count"
                      className="block text-sm font-medium text-slate-800"
                    >
                      Loose stools (last 24h)
                    </label>
                    <input
                      id="diarrhea-count"
                      type="number"
                      min={0}
                      max={50}
                      value={form.diarrhea_episodes_24h}
                      onChange={(e) => {
                        const val = Number.parseInt(e.target.value, 10);
                        setForm((prev) => ({
                          ...prev,
                          diarrhea_episodes_24h: Number.isNaN(val)
                            ? 0
                            : Math.max(0, Math.min(50, val)),
                        }));
                      }}
                      className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="vomiting-count"
                      className="block text-sm font-medium text-slate-800"
                    >
                      Vomiting (last 24h)
                    </label>
                    <input
                      id="vomiting-count"
                      type="number"
                      min={0}
                      max={50}
                      value={form.vomiting_episodes_24h}
                      onChange={(e) => {
                        const val = Number.parseInt(e.target.value, 10);
                        setForm((prev) => ({
                          ...prev,
                          vomiting_episodes_24h: Number.isNaN(val)
                            ? 0
                            : Math.max(0, Math.min(50, val)),
                        }));
                      }}
                      className="mt-1.5 w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-900 focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                    />
                  </div>
                  <SeveritySelector
                    label="Stomach pain / cramps"
                    value={form.abdominal_pain}
                    onChange={(v) =>
                      setForm((prev) => ({ ...prev, abdominal_pain: v }))
                    }
                  />
                </div>
                <div className="mt-3 grid gap-2 sm:grid-cols-3">
                  {[
                    {
                      key: 'unable_to_keep_fluids' as const,
                      label: 'Unable to keep liquids down',
                    },
                    {
                      key: 'dark_or_minimal_urine' as const,
                      label: 'Dark or very little urine',
                    },
                    {
                      key: 'dizziness_on_standing' as const,
                      label: 'Dizzy when standing up',
                    },
                  ].map((item) => (
                    <label
                      key={item.key}
                      className="flex cursor-pointer items-center gap-2 rounded-lg border border-sky-200/70 bg-white px-3 py-2 text-xs font-medium text-slate-800 hover:bg-sky-50"
                    >
                      <input
                        type="checkbox"
                        checked={form[item.key]}
                        onChange={(e) =>
                          setForm((prev) => ({
                            ...prev,
                            [item.key]: e.target.checked,
                          }))
                        }
                        className="h-4 w-4 rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                      />
                      {item.label}
                    </label>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* STEP 3: Red-Flag Safety Floor */}
          {step === 2 && (
            <div className="space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-slate-900">
                  Are any of these urgent warning signs present right now?
                </h3>
                <p className="mt-0.5 text-xs text-slate-600">
                  If even one warning sign applies, we immediately guide you to nearby emergency hospitals with available beds.
                </p>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-2">
                {RED_FLAG_FIELDS.map((item) => {
                  const checked = form.red_flag_signs[item.key];
                  return (
                    <label
                      key={item.key}
                      className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition ${
                        checked
                          ? 'border-rose-400 bg-rose-50'
                          : 'border-slate-200 bg-white hover:bg-slate-50'
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => updateRedFlag(item.key, e.target.checked)}
                        className="mt-0.5 h-4 w-4 rounded border-slate-300 text-rose-600 focus:ring-rose-500"
                      />
                      <span>
                        <span
                          className={`block text-sm font-medium ${
                            checked ? 'text-rose-950' : 'text-slate-900'
                          }`}
                        >
                          {item.label}
                        </span>
                        <span
                          className={`mt-0.5 block text-xs ${
                            checked ? 'text-rose-800' : 'text-slate-500'
                          }`}
                        >
                          {item.description}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>

              {activeRedFlags.length > 0 && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-950"
                >
                  <strong className="font-semibold">
                    {activeRedFlags.length} urgent warning sign
                    {activeRedFlags.length === 1 ? '' : 's'} selected.
                  </strong>{' '}
                  Continue to review and submit so we can show nearest emergency
                  hospitals with confirmed open beds and driving ETA.
                </div>
              )}
            </div>
          )}

          {/* STEP 4: Review & Submit */}
          {step === 3 && (
            <div className="space-y-4">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
                    Summary to share with routing engine
                  </span>
                  <span className="text-xs text-slate-600">
                    Age group: <strong>{humanizeCode(form.age_group)}</strong>
                    {form.has_comorbidities ? ' • Existing conditions' : ''}
                    {form.pregnant ? ' • Pregnant' : ''}
                  </span>
                </div>

                <div>
                  <span className="text-xs font-medium text-slate-600">Area: </span>
                  {location ? (
                    <span className="text-xs font-semibold text-teal-800">
                      {location.label}
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onRequireLocation?.()}
                      className="text-xs font-semibold text-rose-700 underline"
                    >
                      Missing — please select your location above
                    </button>
                  )}
                </div>

                <div>
                  <span className="block text-xs font-medium text-slate-600">
                    Reported symptoms
                  </span>
                  {symptomSummaryChips.length > 0 ? (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {symptomSummaryChips.map((chip) => (
                        <span
                          key={chip}
                          className="rounded-full bg-white px-2.5 py-1 text-xs font-medium text-slate-700 ring-1 ring-slate-200"
                        >
                          {chip}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-1 text-xs text-slate-500">
                      No moderate or specific symptoms entered.
                    </p>
                  )}
                </div>

                {activeRedFlags.length > 0 && (
                  <div>
                    <span className="block text-xs font-medium text-rose-800">
                      Urgent warning signs ({activeRedFlags.length})
                    </span>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {activeRedFlags.map((flag) => (
                        <span
                          key={flag}
                          className="rounded-full bg-rose-100 px-2.5 py-1 text-xs font-semibold text-rose-900"
                        >
                          {flag}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <p className="text-xs text-slate-600">
                By submitting, you receive non-diagnostic urgency guidance only. A human doctor makes all clinical assessments and prescriptions. Only anonymised area-level symptom counts are used for public-health planning.
              </p>
            </div>
          )}

          {errorMessage && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-900"
            >
              {errorMessage}
            </div>
          )}

          {/* Wizard Navigation */}
          <div className="flex items-center justify-between border-t border-slate-100 pt-4">
            <button
              type="button"
              onClick={() => {
                setErrorMessage(null);
                setStep((prev) => Math.max(0, prev - 1));
              }}
              disabled={step === 0 || isSubmitting}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
            >
              Back
            </button>

            {step < TOTAL_STEPS - 1 ? (
              <button
                type="button"
                onClick={() => {
                  setErrorMessage(null);
                  setStep((prev) => Math.min(TOTAL_STEPS - 1, prev + 1));
                }}
                className="rounded-xl bg-teal-600 px-5 py-2 text-sm font-medium text-white shadow-sm transition hover:bg-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:ring-offset-2"
              >
                Continue
              </button>
            ) : (
              <button
                type="submit"
                disabled={isSubmitting}
                className="inline-flex items-center gap-2 rounded-xl bg-teal-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {isSubmitting ? (
                  <>
                    <span
                      className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white"
                      aria-hidden="true"
                    />
                    Checking urgency…
                  </>
                ) : (
                  'Get Care Guidance'
                )}
              </button>
            )}
          </div>
        </form>
      </div>
    </section>
  );
};
