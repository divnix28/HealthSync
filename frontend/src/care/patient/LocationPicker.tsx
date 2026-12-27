import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { ApiError } from '../adapters/apiClient';
import {
  fetchRegionMeta,
  resolveWardByCoordinates,
  searchLocalities,
} from '../adapters/careApi';
import type {
  Coordinates,
  LocalitySearchResult,
  RegionMetaResponse,
  SelectedLocation,
} from '../adapters/types';

export interface LocationPickerProps {
  value: SelectedLocation | null;
  regionMeta: RegionMetaResponse | null;
  onChange: (location: SelectedLocation | null) => void;
  onRegionMetaLoaded?: (meta: RegionMetaResponse) => void;
  disabled?: boolean;
}

const SEARCH_DEBOUNCE_MS = 250;

export const LocationPicker: React.FC<LocationPickerProps> = ({
  value,
  regionMeta,
  onChange,
  onRegionMetaLoaded,
  disabled = false,
}) => {
  const inputId = useId();
  const listboxId = useId();

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<LocalitySearchResult[]>([]);
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [isSearching, setIsSearching] = useState(false);
  const [isLocating, setIsLocating] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);
  const regionMetaRef = useRef<RegionMetaResponse | null>(regionMeta);

  useEffect(() => {
    regionMetaRef.current = regionMeta;
  }, [regionMeta]);

  // Close autocomplete dropdown on outside click
  useEffect(() => {
    function handleOutsideClick(event: MouseEvent) {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setIsDropdownOpen(false);
        setHighlightedIndex(-1);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, []);

  // Debounced locality search autocomplete
  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      searchAbortRef.current?.abort();
      setResults([]);
      setIsSearching(false);
      setHighlightedIndex(-1);
      return;
    }

    const timer = window.setTimeout(async () => {
      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;

      setIsSearching(true);
      setErrorMessage(null);
      try {
        const matches = await searchLocalities(trimmed, controller.signal);
        setResults(matches);
        setIsDropdownOpen(true);
        setHighlightedIndex(matches.length > 0 ? 0 : -1);
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setResults([]);
        setIsDropdownOpen(false);
        setErrorMessage(
          err instanceof ApiError
            ? err.detail
            : 'Unable to search localities right now. Please try again.',
        );
      } finally {
        if (!controller.signal.aborted) {
          setIsSearching(false);
        }
      }
    }, SEARCH_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [query]);

  const ensureRegionMeta = useCallback(async (): Promise<RegionMetaResponse> => {
    if (regionMetaRef.current) {
      return regionMetaRef.current;
    }
    const fetched = await fetchRegionMeta();
    regionMetaRef.current = fetched;
    onRegionMetaLoaded?.(fetched);
    return fetched;
  }, [onRegionMetaLoaded]);

  const applyRegionFallback = useCallback(
    async (reason: string) => {
      try {
        const meta = await ensureRegionMeta();
        const center: Coordinates = {
          lat: meta.centroid.lat,
          lng: meta.centroid.lng,
        };

        let resolvedWardId = '';
        let resolvedLabel = `${meta.region_name} center`;
        try {
          const resolved = await resolveWardByCoordinates(center.lat, center.lng);
          resolvedWardId = resolved.ward_id;
          resolvedLabel =
            resolved.locality_name ||
            resolved.display_name ||
            resolved.ward_name ||
            resolvedLabel;
        } catch {
          // If centroid doesn't immediately resolve a ward, prompt user to type locality
        }

        if (resolvedWardId) {
          onChange({
            ward_id: resolvedWardId,
            label: resolvedLabel,
            sublabel: `${meta.region_name} default center`,
            coordinates: center,
            source: 'region_fallback',
          });
          setStatusMessage(
            `${reason} Centered on ${meta.region_name} default area. Type your locality or neighbourhood to refine.`,
          );
        } else {
          setStatusMessage(
            `${reason} Please type your locality or neighbourhood below to select your area.`,
          );
        }
      } catch (err) {
        setErrorMessage(
          err instanceof ApiError
            ? `${reason} Unable to load region center (${err.detail}). Please type your locality below.`
            : `${reason} Unable to load region defaults. Please type your locality below.`,
        );
      }
    },
    [ensureRegionMeta, onChange],
  );

  const handleUseCurrentLocation = useCallback(async () => {
    if (disabled || isLocating) return;
    setIsLocating(true);
    setErrorMessage(null);
    setStatusMessage(null);

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      await applyRegionFallback('Location services are unavailable on this device.');
      setIsLocating(false);
      return;
    }

    navigator.geolocation.getCurrentPosition(
      async (position) => {
        const coords: Coordinates = {
          lat: position.coords.latitude,
          lng: position.coords.longitude,
        };

        try {
          const resolved = await resolveWardByCoordinates(coords.lat, coords.lng);
          const label =
            resolved.locality_name ||
            resolved.display_name ||
            resolved.ward_name ||
            'Current GPS location';
          onChange({
            ward_id: resolved.ward_id,
            label,
            sublabel: `GPS (${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)})`,
            coordinates: coords,
            source: 'gps',
          });
          setQuery('');
          setResults([]);
          setIsDropdownOpen(false);
          setStatusMessage('Location detected successfully.');
        } catch (err) {
          const msg =
            err instanceof ApiError
              ? err.detail
              : 'Could not match your GPS coordinates to a supported area.';
          await applyRegionFallback(`${msg}`);
        } finally {
          setIsLocating(false);
        }
      },
      async (geoError) => {
        let reason = 'Location permission was denied or unavailable.';
        if (geoError.code === geoError.PERMISSION_DENIED) {
          reason = 'Location access was denied.';
        } else if (geoError.code === geoError.TIMEOUT) {
          reason = 'Location detection timed out.';
        }
        await applyRegionFallback(reason);
        setIsLocating(false);
      },
      {
        enableHighAccuracy: true,
        timeout: 8000,
        maximumAge: 60_000,
      },
    );
  }, [applyRegionFallback, disabled, isLocating, onChange]);

  const handleSelectLocality = useCallback(
    async (item: LocalitySearchResult) => {
      setIsDropdownOpen(false);
      setHighlightedIndex(-1);
      setQuery(item.locality_name);
      setErrorMessage(null);
      setStatusMessage(null);

      let coords: Coordinates | null = item.centroid ?? null;
      if (!coords) {
        try {
          const meta = await ensureRegionMeta();
          coords = { lat: meta.centroid.lat, lng: meta.centroid.lng };
        } catch {
          coords = value?.coordinates ?? null;
        }
      }

      if (!coords) {
        setErrorMessage(
          'Area selected, but map coordinates are not yet available. Try "Use My Current Location" or refresh.',
        );
        return;
      }

      onChange({
        ward_id: item.ward_id,
        label: item.locality_name,
        sublabel: item.match_alias
          ? `Matched: ${item.match_alias}`
          : item.ward_name,
        coordinates: coords,
        source: 'search',
      });
      setStatusMessage('Area selected for triage and nearby hospital routing.');
    },
    [ensureRegionMeta, onChange, value],
  );

  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!isDropdownOpen || results.length === 0) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setHighlightedIndex((prev) => (prev + 1) % results.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setHighlightedIndex((prev) => (prev - 1 + results.length) % results.length);
    } else if (event.key === 'Enter' && highlightedIndex >= 0) {
      event.preventDefault();
      void handleSelectLocality(results[highlightedIndex]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      setIsDropdownOpen(false);
      setHighlightedIndex(-1);
    }
  };

  return (
    <section
      aria-label="Location selection"
      className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-base font-semibold text-slate-900">
            Your Location
          </h2>
          <p className="mt-0.5 text-sm text-slate-600">
            Share your location or type your locality / neighbourhood to find nearby care.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handleUseCurrentLocation()}
          disabled={disabled || isLocating}
          className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-teal-600 px-4 py-2.5 text-sm font-medium text-white shadow-sm transition hover:bg-teal-700 focus:outline-none focus:ring-2 focus:ring-teal-500 focus:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isLocating ? (
            <>
              <span
                className="h-4 w-4 animate-spin rounded-full border-2 border-white/40 border-t-white"
                aria-hidden="true"
              />
              Detecting…
            </>
          ) : (
            <>
              <svg
                className="h-4 w-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <circle cx="12" cy="12" r="3" />
                <path d="M12 2v3m0 14v3M2 12h3m14 0h3" strokeLinecap="round" />
                <circle cx="12" cy="12" r="7" />
              </svg>
              Use My Current Location
            </>
          )}
        </button>
      </div>

      {/* Locality autocomplete search (zero ward dropdown) */}
      <div ref={containerRef} className="relative mt-4">
        <label
          htmlFor={inputId}
          className="block text-xs font-medium uppercase tracking-wide text-slate-500"
        >
          Or search locality / neighbourhood
        </label>
        <div className="relative mt-1.5">
          <svg
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" strokeLinecap="round" />
          </svg>
          <input
            id={inputId}
            type="text"
            role="combobox"
            aria-expanded={isDropdownOpen}
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={
              highlightedIndex >= 0 ? `${listboxId}-opt-${highlightedIndex}` : undefined
            }
            autoComplete="off"
            disabled={disabled}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setErrorMessage(null);
            }}
            onFocus={() => {
              if (results.length > 0) setIsDropdownOpen(true);
            }}
            onKeyDown={handleInputKeyDown}
            placeholder="Type your locality, colony, or neighbourhood name…"
            className="w-full rounded-xl border border-slate-300 bg-slate-50 py-2.5 pl-10 pr-10 text-sm text-slate-900 placeholder:text-slate-400 transition focus:border-teal-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500/20 disabled:opacity-60"
          />
          {isSearching && (
            <span
              className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin rounded-full border-2 border-slate-300 border-t-teal-600"
              aria-label="Searching localities"
            />
          )}
          {!isSearching && query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                setResults([]);
                setIsDropdownOpen(false);
                setHighlightedIndex(-1);
              }}
              aria-label="Clear search"
              className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded-md px-1.5 py-0.5 text-xs text-slate-500 hover:bg-slate-200 hover:text-slate-700"
            >
              Clear
            </button>
          )}
        </div>

        {isDropdownOpen && (
          <ul
            id={listboxId}
            role="listbox"
            className="absolute z-30 mt-1.5 max-h-64 w-full overflow-y-auto rounded-xl border border-slate-200 bg-white py-1 shadow-lg"
          >
            {results.length === 0 ? (
              <li className="px-4 py-3 text-sm text-slate-500">
                No matching localities found. Try another spelling or use current location.
              </li>
            ) : (
              results.map((item, idx) => {
                const isActive = idx === highlightedIndex;
                return (
                  <li
                    key={`${item.ward_id}-${item.locality_name}-${idx}`}
                    id={`${listboxId}-opt-${idx}`}
                    role="option"
                    aria-selected={isActive}
                    onMouseEnter={() => setHighlightedIndex(idx)}
                    onMouseDown={(e) => {
                      // Prevent input blur before selection runs
                      e.preventDefault();
                      void handleSelectLocality(item);
                    }}
                    className={`cursor-pointer px-4 py-2.5 text-sm transition ${
                      isActive
                        ? 'bg-teal-50 text-teal-900'
                        : 'text-slate-800 hover:bg-slate-50'
                    }`}
                  >
                    <div className="font-medium">{item.locality_name}</div>
                    {(item.match_alias || item.ward_name) && (
                      <div className="mt-0.5 text-xs text-slate-500">
                        {item.match_alias
                          ? `Also known as: ${item.match_alias}`
                          : item.ward_name}
                      </div>
                    )}
                  </li>
                );
              })
            )}
          </ul>
        )}
      </div>

      {/* Selected location badge */}
      {value && (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-teal-200 bg-teal-50/70 px-3.5 py-2.5">
          <div className="flex items-start gap-2.5">
            <span
              className="mt-0.5 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-teal-600 text-white"
              aria-hidden="true"
            >
              <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <path d="M12 21s7-5.5 7-11a7 7 0 1 0-14 0c0 5.5 7 11 7 11Z" />
                <circle cx="12" cy="10" r="2.5" />
              </svg>
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm font-semibold text-teal-950">
                  {value.label}
                </span>
                <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-medium text-teal-700 ring-1 ring-teal-200">
                  {value.source === 'gps'
                    ? 'GPS detected'
                    : value.source === 'region_fallback'
                      ? 'Region center fallback'
                      : 'Locality selected'}
                </span>
              </div>
              {value.sublabel && (
                <p className="mt-0.5 text-xs text-teal-800/80">{value.sublabel}</p>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={() => {
              onChange(null);
              setQuery('');
              setStatusMessage(null);
            }}
            disabled={disabled}
            className="text-xs font-medium text-teal-800 underline decoration-teal-400 underline-offset-2 hover:text-teal-950 disabled:opacity-60"
          >
            Change
          </button>
        </div>
      )}

      {statusMessage && (
        <p className="mt-2.5 text-xs text-slate-600" role="status">
          {statusMessage}
        </p>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="mt-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900"
        >
          {errorMessage}
        </div>
      )}
    </section>
  );
};
