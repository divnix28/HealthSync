/**
 * Pure utility helpers for coordinate order, date/time formatting, and labels.
 *
 * Coordinate Order Law:
 *  - API JSON payloads: `{ lat, lng }`
 *  - Leaflet markers / map views: `[lat, lng]`
 *  - GeoJSON LineString coordinates: `[lng, lat]`
 */

import type {
  Coordinates,
  GeoJsonLineString,
  NeedType,
  RegionBBox,
  RoutingSource,
  UrgencyTier,
} from './adapters/types';

/** Convert `{ lat, lng }` object to Leaflet `[lat, lng]` tuple. */
export function toLeafletLatLng(coords: Coordinates): [number, number] {
  return [coords.lat, coords.lng];
}

/**
 * Convert a GeoJSON LineString (`[lng, lat][]`) into Leaflet `[lat, lng][]`
 * coordinates while filtering out any malformed points.
 */
export function geoJsonLineStringToLatLngs(
  lineString: GeoJsonLineString | null | undefined,
): [number, number][] {
  if (!lineString || !Array.isArray(lineString.coordinates)) {
    return [];
  }
  const result: [number, number][] = [];
  for (const pair of lineString.coordinates) {
    if (
      Array.isArray(pair) &&
      pair.length >= 2 &&
      Number.isFinite(pair[0]) &&
      Number.isFinite(pair[1])
    ) {
      const [lng, lat] = pair;
      result.push([lat, lng]);
    }
  }
  return result;
}

/** Extract Leaflet bounds `[[minLat, minLng], [maxLat, maxLng]]` from RegionBBox. */
export function regionBBoxToLeafletBounds(
  bbox: RegionBBox | [number, number, number, number] | null | undefined,
): [[number, number], [number, number]] | null {
  if (!bbox) return null;
  if (Array.isArray(bbox) && bbox.length === 4) {
    const [minLng, minLat, maxLng, maxLat] = bbox;
    if ([minLng, minLat, maxLng, maxLat].every(Number.isFinite)) {
      return [
        [minLat, minLng],
        [maxLat, maxLng],
      ];
    }
    return null;
  }
  if (typeof bbox === 'object' && !Array.isArray(bbox)) {
    const { min_lat, min_lng, max_lat, max_lng } = bbox;
    if ([min_lat, min_lng, max_lat, max_lng].every(Number.isFinite)) {
      return [
        [min_lat, min_lng],
        [max_lat, max_lng],
      ];
    }
  }
  return null;
}

/** Format an ISO timestamp into a concise local date & time string. */
export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return 'Not specified';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/** Format remaining time until an ISO timestamp relative to `nowMs`. */
export function formatCountdown(
  expiresIso: string | null | undefined,
  nowMs: number = Date.now(),
): { label: string; expired: boolean; remainingMs: number; urgent: boolean } {
  if (!expiresIso) {
    return { label: 'Unknown expiry', expired: false, remainingMs: 0, urgent: false };
  }
  const expiresMs = new Date(expiresIso).getTime();
  if (Number.isNaN(expiresMs)) {
    return { label: expiresIso, expired: false, remainingMs: 0, urgent: false };
  }
  const diff = expiresMs - nowMs;
  if (diff <= 0) {
    return { label: 'Expired', expired: true, remainingMs: 0, urgent: true };
  }

  const totalSeconds = Math.floor(diff / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  let label: string;
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const remHours = hours % 24;
    label = `${days}d ${remHours}h remaining`;
  } else if (hours > 0) {
    label = `${hours}h ${minutes}m remaining`;
  } else {
    label = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')} remaining`;
  }

  return {
    label,
    expired: false,
    remainingMs: diff,
    urgent: diff < 15 * 60 * 1000,
  };
}

/** Convert snake_case identifiers into readable sentence-case labels. */
export function humanizeCode(value: string): string {
  return value
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\w/, (ch) => ch.toUpperCase());
}

export function formatNeedLabel(need: NeedType): string {
  switch (need) {
    case 'icu':
      return 'ICU Bed';
    case 'general':
      return 'General Bed';
    case 'oxygen':
      return 'Oxygen Support';
  }
}

export function formatRoutingSource(source: RoutingSource): string {
  switch (source) {
    case 'osrm':
      return 'Live Road ETA (OSRM)';
    case 'cached_matrix':
      return 'Cached Road Matrix';
    case 'haversine_fallback':
      return 'Estimated Road ETA';
  }
}

export function formatUrgencyLabel(tier: UrgencyTier): string {
  switch (tier) {
    case 'self_care_monitor':
      return 'Self-Care & Monitor';
    case 'tele_consult_recommended':
      return 'Tele-Consultation Recommended';
    case 'urgent_er_routing':
      return 'Urgent Emergency Care';
  }
}

/** Return today's local date in YYYY-MM-DD format. */
export function todayIsoDate(): string {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** Escape plain text safely when rendering HTML inside Leaflet markers/popups. */
export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Validate a URL is safe to open as an external video consultation link. */
export function isSafeHttpUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}
