import React, { useEffect, useMemo, useRef, useState } from 'react';
import { formatCountdown, formatDateTime } from '../patient/utils';
import { validateJitsiRoomUrl } from './jitsiUrl';

export type ConsultationRole = 'patient' | 'doctor';

export interface JitsiMeetRoomProps {
  consultationId: string;
  role: ConsultationRole;
  jitsiRoomUrl: string | null | undefined;
  displayName?: string | null;
  partnerLabel?: string | null;
  hospitalLabel?: string | null;
  slotStart?: string | null;
  slotEnd?: string | null;
  consentActive?: boolean;
  consentExpiresAt?: string | null;
  allowedHosts?: readonly string[];
  skipPrejoin?: boolean;
  /** Compact mode designed for the side-by-side Doctor Workspace. */
  compact?: boolean;
  onBack?: () => void;
  className?: string;
}

export const JitsiMeetRoom: React.FC<JitsiMeetRoomProps> = ({
  consultationId,
  role,
  jitsiRoomUrl,
  displayName,
  partnerLabel,
  hospitalLabel,
  slotStart,
  slotEnd,
  consentActive,
  consentExpiresAt,
  allowedHosts,
  skipPrejoin = false,
  compact = false,
  onBack,
  className = '',
}) => {
  const [iframeLoaded, setIframeLoaded] = useState(false);
  const [copied, setCopied] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const containerRef = useRef<HTMLDivElement | null>(null);

  const validation = useMemo(
    () =>
      validateJitsiRoomUrl(jitsiRoomUrl, {
        allowedHosts,
        displayName,
        skipPrejoin,
      }),
    [allowedHosts, displayName, jitsiRoomUrl, skipPrejoin],
  );

  // Reset loading state when switching rooms
  useEffect(() => {
    setIframeLoaded(false);
  }, [jitsiRoomUrl]);

  // Track consent expiry countdown smoothly
  useEffect(() => {
    if (!consentActive || !consentExpiresAt) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [consentActive, consentExpiresAt]);

  // Listen to browser fullscreen changes
  useEffect(() => {
    const handleFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement === containerRef.current));
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  const handleToggleFullscreen = async () => {
    const node = containerRef.current;
    if (!node) return;
    try {
      if (document.fullscreenElement === node) {
        await document.exitFullscreen();
      } else {
        await node.requestFullscreen();
      }
    } catch {
      // Fullscreen may be blocked by browser policy; safe to ignore
    }
  };

  const handleCopyRoomLink = async () => {
    if (!validation.ok) return;
    try {
      await navigator.clipboard.writeText(validation.safeUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const countdown =
    consentExpiresAt !== undefined && consentExpiresAt !== null
      ? formatCountdown(consentExpiresAt, nowMs)
      : null;

  const isDoctor = role === 'doctor';

  return (
    <div
      ref={containerRef}
      className={`flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-slate-950 shadow-sm ${
        isFullscreen ? 'h-screen w-screen rounded-none border-0' : ''
      } ${className}`}
    >
      {/* Room header toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900 px-4 py-2.5 text-white">
        <div className="flex min-w-0 items-center gap-2.5">
          {onBack && (
            <button
              type="button"
              onClick={onBack}
              className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:bg-slate-700"
            >
              Back
            </button>
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                  isDoctor
                    ? 'bg-teal-500/20 text-teal-300 ring-1 ring-teal-500/40'
                    : 'bg-sky-500/20 text-sky-300 ring-1 ring-sky-500/40'
                }`}
              >
                {isDoctor ? 'Doctor View' : 'Patient View'}
              </span>
              <span className="truncate text-sm font-semibold text-white">
                {partnerLabel ?? (isDoctor ? 'Patient Consultation' : 'Doctor Consultation')}
              </span>
              {consentActive !== undefined && (
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                    consentActive && (!countdown || !countdown.expired)
                      ? 'bg-emerald-500/20 text-emerald-300 ring-1 ring-emerald-500/40'
                      : 'bg-slate-700 text-slate-300'
                  }`}
                >
                  {consentActive && (!countdown || !countdown.expired)
                    ? countdown
                      ? `Consent · ${countdown.label}`
                      : 'Consent active'
                    : 'Consent closed'}
                </span>
              )}
            </div>
            <p className="mt-0.5 truncate text-[11px] text-slate-400">
              <span className="font-mono">{consultationId}</span>
              {hospitalLabel ? ` · ${hospitalLabel}` : ''}
              {slotStart
                ? ` · ${formatDateTime(slotStart)}${slotEnd ? ` – ${formatDateTime(slotEnd)}` : ''}`
                : ''}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {validation.ok && (
            <>
              <button
                type="button"
                onClick={() => void handleCopyRoomLink()}
                className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-slate-700"
              >
                {copied ? 'Copied!' : 'Copy link'}
              </button>
              <button
                type="button"
                onClick={() => void handleToggleFullscreen()}
                className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-200 transition hover:bg-slate-700"
              >
                {isFullscreen ? 'Exit full' : 'Fullscreen'}
              </button>
              <a
                href={validation.safeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-lg bg-teal-600 px-2.5 py-1 text-[11px] font-semibold text-white transition hover:bg-teal-500"
              >
                Open tab
              </a>
            </>
          )}
        </div>
      </div>

      {/* Responsive Jitsi iframe container */}
      <div
        className={`relative w-full flex-1 bg-slate-950 ${
          isFullscreen
            ? 'min-h-0'
            : compact
              ? 'min-h-[420px] lg:min-h-[560px]'
              : 'min-h-[460px] h-[68vh] max-h-[780px]'
        }`}
      >
        {!validation.ok ? (
          <div className="flex h-full flex-col items-center justify-center px-6 py-12 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-rose-500/20 text-rose-300">
              <svg
                className="h-6 w-6"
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
            </div>
            <h3 className="mt-3 text-base font-semibold text-white">
              Unable to embed video room
            </h3>
            <p className="mt-1.5 max-w-md text-xs leading-relaxed text-slate-300">
              {validation.reason}
            </p>
            <p className="mt-3 text-[11px] text-slate-500">
              For patient safety, only verified HTTPS Jitsi rooms are rendered inside this frame.
            </p>
          </div>
        ) : (
          <>
            {!iframeLoaded && (
              <div
                role="status"
                aria-live="polite"
                className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-3 bg-slate-950/90 text-slate-200"
              >
                <span
                  className="h-8 w-8 animate-spin rounded-full border-2 border-slate-700 border-t-teal-400"
                  aria-hidden="true"
                />
                <p className="text-sm font-medium">
                  Connecting to secure Jitsi Meet room…
                </p>
                <p className="max-w-xs text-center text-xs text-slate-400">
                  Allow camera and microphone permissions when prompted by your browser.
                </p>
              </div>
            )}

            <iframe
              key={validation.embedUrl}
              src={validation.embedUrl}
              title={`Tele-consultation video room (${consultationId})`}
              allow="camera; microphone; fullscreen; display-capture; autoplay; clipboard-write"
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads"
              referrerPolicy="strict-origin-when-cross-origin"
              onLoad={() => setIframeLoaded(true)}
              className="h-full w-full border-0"
            />
          </>
        )}
      </div>

      {/* Footer guidance */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800 bg-slate-900 px-4 py-2 text-[11px] text-slate-400">
        <span>
          Encrypted peer/relay room powered by Jitsi Meet.
          {validation.ok ? ` Host: ${validation.hostname}` : ''}
        </span>
        <span>
          {isDoctor
            ? 'Complete the prescription form to save notes and close patient consent.'
            : 'If audio or video does not connect, use "Open tab" above.'}
        </span>
      </div>
    </div>
  );
};
