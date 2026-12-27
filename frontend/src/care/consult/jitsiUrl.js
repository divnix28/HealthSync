/**
 * Safe validation and embed URL construction for Jitsi Meet consultation rooms.
 *
 * Security rules:
 *  - Only `https:` URLs are permitted (plus `http:` on `localhost`/`127.0.0.1`
 *    for local self-hosted Jitsi development).
 *  - Rejects credentials (`user:pass@`), query/hash injection, and invalid room paths.
 *  - Enforces an explicit allowlist of hosts (`meet.jit.si`, `8x8.vc`, optional
 *    `VITE_JITSI_BASE_URL` host, and any caller-supplied `allowedHosts`).
 */

const DEFAULT_JITSI_HOSTS = ['meet.jit.si', '8x8.vc'];
const LOCAL_DEV_HOSTS = new Set(['localhost', '127.0.0.1']);
const SAFE_ROOM_PATH_RE = /^\/[A-Za-z0-9._~/-]{4,160}$/;

function readConfiguredJitsiHost() {
  try {
    const rawBase = import.meta?.env?.VITE_JITSI_BASE_URL;
    if (typeof rawBase === 'string' && rawBase.trim()) {
      const parsed = new URL(rawBase.trim());
      return parsed.hostname.toLowerCase();
    }
  } catch {
    // Ignore malformed or missing env var
  }
  return null;
}

function buildAllowedHostSet(customHosts) {
  const hosts = new Set(DEFAULT_JITSI_HOSTS);
  const envHost = readConfiguredJitsiHost();
  if (envHost) hosts.add(envHost);
  if (Array.isArray(customHosts)) {
    for (const host of customHosts) {
      const normalized = String(host ?? '').trim().toLowerCase();
      if (normalized) hosts.add(normalized);
    }
  }
  return hosts;
}

/**
 * Strictly validate a Jitsi Meet room URL received from the booking or queue API
 * and construct a hardened iframe embed URL (no custom WebRTC signaling).
 */
export function validateJitsiRoomUrl(rawUrl, options = {}) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return {
      ok: false,
      reason: 'No consultation room link is attached to this appointment yet.',
    };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return {
      ok: false,
      reason: 'The consultation room link is malformed and cannot be embedded.',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      ok: false,
      reason: 'The consultation room link contains disallowed credentials.',
    };
  }

  const hostname = parsed.hostname.toLowerCase();
  const isLocalDev = LOCAL_DEV_HOSTS.has(hostname);

  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLocalDev)) {
    return {
      ok: false,
      reason: 'Only secure HTTPS video room URLs can be embedded.',
    };
  }

  const allowedHosts = buildAllowedHostSet(options.allowedHosts);
  if (!isLocalDev && !allowedHosts.has(hostname)) {
    return {
      ok: false,
      reason: `Video room host "${hostname}" is not in the trusted Jitsi allowlist.`,
    };
  }

  const normalizedPath = parsed.pathname.replace(/\/+$/, '');
  if (
    !SAFE_ROOM_PATH_RE.test(normalizedPath) ||
    normalizedPath.includes('..') ||
    normalizedPath.includes('//')
  ) {
    return {
      ok: false,
      reason: 'The consultation room identifier is invalid.',
    };
  }

  const safeUrl = `${parsed.origin}${normalizedPath}`;

  const hashParams = [
    'config.disableDeepLinking=true',
    'config.startWithAudioMuted=false',
    'config.startWithVideoMuted=false',
    'interfaceConfig.SHOW_JITSI_WATERMARK=false',
    'interfaceConfig.SHOW_WATERMARK_FOR_GUESTS=false',
  ];

  if (options.skipPrejoin) {
    hashParams.push('config.prejoinPageEnabled=false');
  }

  const trimmedName = options.displayName?.trim();
  if (trimmedName) {
    const safeName = trimmedName.replace(/["'\\<>]/g, '').slice(0, 64);
    if (safeName) {
      hashParams.push(
        `userInfo.displayName=${encodeURIComponent(JSON.stringify(safeName))}`,
      );
    }
  }

  return {
    ok: true,
    origin: parsed.origin,
    hostname,
    roomPath: normalizedPath,
    safeUrl,
    embedUrl: `${safeUrl}#${hashParams.join('&')}`,
  };
}
