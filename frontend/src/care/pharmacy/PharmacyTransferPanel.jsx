import React, { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../adapters/apiClient';
import { TRANSFER_SUPPLY_TYPES } from '../adapters/constants';
import {
  acceptTransfer,
  createTransferRequest,
  fetchTransferMatches,
} from '../adapters/careApi';
import { humanizeCode } from '../patient/utils';

const SUPPLY_LABELS = {
  oxygen_cylinders: 'Oxygen Cylinders',
  iv_fluids: 'IV Fluids',
  antipyretics: 'Antipyretics / Paracetamol',
  ors: 'Oral Rehydration Salts (ORS)',
  inhalers: 'Inhalers',
};

export function PharmacyTransferPanel({ networkStatus }) {
  const isOffline = networkStatus === 'offline';

  const [itemFilter, setItemFilter] = useState('');
  const [matches, setMatches] = useState([]);
  const [unmatchedCount, setUnmatchedCount] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [acceptingId, setAcceptingId] = useState(null);

  const [requestType, setRequestType] = useState('deficit');
  const [itemType, setItemType] = useState(TRANSFER_SUPPLY_TYPES[2]); // antipyretics
  const [quantity, setQuantity] = useState('20');
  const [daysOfCover, setDaysOfCover] = useState('2');
  const [notes, setNotes] = useState('');
  const [isPosting, setIsPosting] = useState(false);

  const [notice, setNotice] = useState(null);
  const [errorMessage, setErrorMessage] = useState(null);

  const loadMatches = useCallback(async () => {
    if (isOffline) {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    setErrorMessage(null);
    try {
      const response = await fetchTransferMatches(itemFilter || undefined);
      setMatches(response?.matches ?? []);
      setUnmatchedCount((response?.unmatched_deficit_ids ?? []).length);
    } catch (err) {
      setErrorMessage(
        err instanceof ApiError
          ? err.detail
          : 'Unable to load nearby stock sharing matches right now.',
      );
    } finally {
      setIsLoading(false);
    }
  }, [isOffline, itemFilter]);

  useEffect(() => {
    void loadMatches();
  }, [loadMatches]);

  const handlePostRequest = async (event) => {
    event.preventDefault();
    if (isOffline || isPosting) return;
    setErrorMessage(null);
    setNotice(null);

    const parsedQty = Number.parseInt(quantity, 10);
    const parsedDays = Number.parseFloat(daysOfCover);
    if (Number.isNaN(parsedQty) || parsedQty < 1) {
      setErrorMessage('Quantity must be at least 1.');
      return;
    }
    if (Number.isNaN(parsedDays) || parsedDays < 0) {
      setErrorMessage('Days of stock cover must be 0 or greater.');
      return;
    }

    setIsPosting(true);
    try {
      await createTransferRequest({
        request_type: requestType,
        item_type: itemType,
        quantity: parsedQty,
        days_of_cover_remaining: parsedDays,
        opt_in_buffer_sharing: requestType === 'surplus',
        ...(notes.trim() ? { notes: notes.trim() } : {}),
      });
      setNotice(
        requestType === 'deficit'
          ? `Shortage request posted for ${parsedQty} ${SUPPLY_LABELS[itemType] ?? humanizeCode(itemType)}. Matches refreshed.`
          : `Surplus stock shared: ${parsedQty} ${SUPPLY_LABELS[itemType] ?? humanizeCode(itemType)}. Matches refreshed.`,
      );
      setNotes('');
      await loadMatches();
    } catch (err) {
      setErrorMessage(
        err instanceof ApiError
          ? err.detail
          : 'Could not post your stock sharing request right now.',
      );
    } finally {
      setIsPosting(false);
    }
  };

  const handleAccept = async (match) => {
    if (isOffline || acceptingId) return;
    setAcceptingId(match.match_id);
    setErrorMessage(null);
    setNotice(null);

    try {
      const res = await acceptTransfer(match.deficit_transfer_id, {
        surplus_transfer_id: match.surplus_transfer_id,
        quantity: match.recommended_quantity,
      });
      setNotice(
        `Transfer confirmed! ${res.quantity_transferred} ${SUPPLY_LABELS[res.item_type] ?? humanizeCode(res.item_type)} from ${match.from_facility_name} to ${match.to_facility_name}.`,
      );
      await loadMatches();
    } catch (err) {
      if (err instanceof ApiError && err.isConflict) {
        setErrorMessage(
          `That surplus batch of ${SUPPLY_LABELS[match.item_type] ?? humanizeCode(match.item_type)} was already claimed by another facility (HTTP 409). Live matches have been refreshed.`,
        );
        await loadMatches();
      } else {
        setErrorMessage(
          err instanceof ApiError
            ? err.detail
            : 'Unable to confirm this transfer right now. Please try again.',
        );
      }
    } finally {
      setAcceptingId(null);
    }
  };

  return (
    <div className="space-y-4">
      {isOffline && (
        <div
          role="alert"
          className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs font-medium text-amber-950"
        >
          You are offline. Stock sharing matches and live 1-click transfers are disabled until connectivity returns to prevent stale double-claims.
        </div>
      )}

      {notice && (
        <div
          role="status"
          className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-medium text-emerald-900"
        >
          {notice}
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-900"
        >
          {errorMessage}
        </div>
      )}

      {/* Post shortage or declare opted-in surplus */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <h2 className="text-base font-semibold text-slate-900">
          Post Shortage Request or Share Surplus
        </h2>
        <p className="mt-0.5 text-xs text-slate-600">
          Declare excess opted-in buffer stock to help nearby pharmacies/facilities, or request emergency stock when running low.
        </p>

        <form
          onSubmit={(e) => void handlePostRequest(e)}
          className="mt-4 space-y-3"
        >
          <div className="grid grid-cols-2 gap-2 sm:inline-flex">
            <button
              type="button"
              onClick={() => setRequestType('deficit')}
              className={`rounded-xl border px-4 py-2 text-xs font-semibold transition ${
                requestType === 'deficit'
                  ? 'border-rose-600 bg-rose-600 text-white'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              We Are Short (Request)
            </button>
            <button
              type="button"
              onClick={() => setRequestType('surplus')}
              className={`rounded-xl border px-4 py-2 text-xs font-semibold transition ${
                requestType === 'surplus'
                  ? 'border-emerald-600 bg-emerald-600 text-white'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
            >
              We Have Surplus (Share)
            </button>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="block text-xs font-medium text-slate-700">
                Supply item
              </label>
              <select
                value={itemType}
                onChange={(e) => setItemType(e.target.value)}
                disabled={isOffline}
                className="mt-1 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-900 disabled:opacity-60"
              >
                {TRANSFER_SUPPLY_TYPES.map((code) => (
                  <option key={code} value={code}>
                    {SUPPLY_LABELS[code] ?? humanizeCode(code)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">
                Quantity
              </label>
              <input
                type="number"
                min={1}
                disabled={isOffline}
                value={quantity}
                onChange={(e) => setQuantity(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-900 disabled:opacity-60"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700">
                Days of stock cover left
              </label>
              <input
                type="number"
                min={0}
                step="0.5"
                disabled={isOffline}
                value={daysOfCover}
                onChange={(e) => setDaysOfCover(e.target.value)}
                className="mt-1 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-900 disabled:opacity-60"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700">
              Notes (optional)
            </label>
            <input
              type="text"
              maxLength={400}
              disabled={isOffline}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="e.g., Ready for pickup within 2 hours"
              className="mt-1 w-full rounded-xl border border-slate-300 bg-slate-50 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 disabled:opacity-60"
            />
          </div>

          <button
            type="submit"
            disabled={isOffline || isPosting}
            className="rounded-xl bg-teal-600 px-5 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-teal-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isPosting
              ? 'Posting…'
              : requestType === 'deficit'
                ? 'Post Shortage Request'
                : 'Declare Opted-In Surplus'}
          </button>
        </form>
      </section>

      {/* Matched nearby facilities */}
      <section className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm sm:p-5">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Matched Nearby Stock Transfers
            </h2>
            <p className="text-xs text-slate-600">
              Ranked by road distance and remaining days of cover.
              {unmatchedCount > 0
                ? ` ${unmatchedCount} open shortage request${unmatchedCount === 1 ? '' : 's'} still awaiting donors.`
                : ''}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Filter matches by item"
              value={itemFilter}
              onChange={(e) => setItemFilter(e.target.value)}
              className="rounded-xl border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs text-slate-800"
            >
              <option value="">All items</option>
              {TRANSFER_SUPPLY_TYPES.map((code) => (
                <option key={code} value={code}>
                  {SUPPLY_LABELS[code] ?? humanizeCode(code)}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => void loadMatches()}
              disabled={isOffline || isLoading}
              className="rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              {isLoading ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
        </div>

        <div className="mt-4">
          {isLoading ? (
            <div className="space-y-2">
              {[0, 1].map((idx) => (
                <div key={idx} className="h-24 animate-pulse rounded-xl bg-slate-100" />
              ))}
            </div>
          ) : matches.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-8 text-center">
              <p className="text-sm font-medium text-slate-700">
                No active stock transfer matches right now.
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Post a shortage request or share surplus stock above to generate matches.
              </p>
            </div>
          ) : (
            <ul className="space-y-3">
              {matches.map((match) => {
                const isAccepting = acceptingId === match.match_id;
                const urgent = Number(match.deficit_days_of_cover ?? 99) <= 2;

                return (
                  <li
                    key={match.match_id}
                    className={`flex flex-col gap-3 rounded-xl border p-4 sm:flex-row sm:items-center sm:justify-between ${
                      urgent
                        ? 'border-amber-300 bg-amber-50/50'
                        : 'border-slate-200 bg-slate-50/70'
                    }`}
                  >
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900">
                          {match.recommended_quantity}{' '}
                          {SUPPLY_LABELS[match.item_type] ?? humanizeCode(match.item_type)}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                            urgent
                              ? 'bg-rose-100 text-rose-900'
                              : 'bg-emerald-100 text-emerald-900'
                          }`}
                        >
                          {urgent ? 'Urgent' : 'Available'}
                        </span>
                      </div>
                      <p className="text-xs text-slate-700">
                        From <strong>{match.from_facility_name}</strong> &rarr;{' '}
                        <strong>{match.to_facility_name}</strong>
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {Number(match.distance_km ?? 0).toFixed(1)} km · ~
                        {Math.round(Number(match.eta_minutes ?? 0))} min drive ·
                        Deficit cover: {Number(match.deficit_days_of_cover ?? 0).toFixed(1)}d
                        · Donor keeps: {Number(match.donor_days_of_cover_after ?? 0).toFixed(1)}d
                      </p>
                    </div>

                    <button
                      type="button"
                      disabled={isOffline || Boolean(acceptingId)}
                      onClick={() => void handleAccept(match)}
                      className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-teal-600 px-4 py-2 text-xs font-semibold text-white shadow-sm transition hover:bg-teal-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {isAccepting ? 'Confirming…' : 'Accept Transfer'}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    </div>
  );
}
