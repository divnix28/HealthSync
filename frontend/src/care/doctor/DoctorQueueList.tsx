import React, { useMemo, useState } from 'react';
import type { DoctorQueueItem } from '../adapters/types';
import { formatDateTime, humanizeCode } from '../patient/utils';

export interface DoctorQueueListProps {
  items: DoctorQueueItem[];
  selectedConsultationId: string | null;
  isLoading: boolean;
  onSelect: (item: DoctorQueueItem) => void;
  onRefresh: () => void;
}

type StatusFilter = 'all' | 'active' | 'completed';

export const DoctorQueueList: React.FC<DoctorQueueListProps> = ({
  items,
  selectedConsultationId,
  isLoading,
  onSelect,
  onRefresh,
}) => {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('active');
  const [hospitalFilter, setHospitalFilter] = useState('');
  const [searchQuery, setSearchQuery] = useState('');

  // Dynamic hospital list inferred solely from API queue rows (zero hardcoded hospital names)
  const hospitalOptions = useMemo(() => {
    const ids = new Set<string>();
    for (const item of items) {
      if (item.hospital_id) ids.add(item.hospital_id);
    }
    return Array.from(ids).sort((a, b) => a.localeCompare(b));
  }, [items]);

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      const normalizedStatus = item.status.toLowerCase();
      if (statusFilter === 'active' && normalizedStatus === 'completed') {
        return false;
      }
      if (statusFilter === 'completed' && normalizedStatus !== 'completed') {
        return false;
      }
      if (hospitalFilter && item.hospital_id !== hospitalFilter) {
        return false;
      }
      if (q) {
        const hay = `${item.consultation_id} ${item.patient_ref} ${item.hospital_id}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [hospitalFilter, items, searchQuery, statusFilter]);

  const activeCount = useMemo(
    () => items.filter((i) => i.status.toLowerCase() !== 'completed').length,
    [items],
  );
  const completedCount = items.length - activeCount;

  return (
    <section
      aria-label="Cross-hospital consultation queue"
      className="flex flex-col rounded-2xl border border-slate-200 bg-white shadow-sm"
    >
      <div className="border-b border-slate-100 p-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-slate-900">
              Unified Queue
            </h2>
            <p className="text-[11px] text-slate-500">
              {items.length} consultation{items.length === 1 ? '' : 's'} across{' '}
              {hospitalOptions.length} hospital{hospitalOptions.length === 1 ? '' : 's'}
            </p>
          </div>
          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
          >
            {isLoading ? 'Syncing…' : 'Refresh'}
          </button>
        </div>

        {/* Status tabs */}
        <div className="mt-3 grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1">
          {[
            { key: 'active' as const, label: `Active (${activeCount})` },
            { key: 'completed' as const, label: `Done (${completedCount})` },
            { key: 'all' as const, label: `All (${items.length})` },
          ].map((tab) => {
            const selected = statusFilter === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => setStatusFilter(tab.key)}
                className={`rounded-lg px-2 py-1 text-[11px] font-semibold transition ${
                  selected
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Search & dynamic hospital filter */}
        <div className="mt-3 space-y-2">
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search patient ref or ID…"
            aria-label="Search consultation queue"
            className="w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 placeholder:text-slate-400 focus:border-teal-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500/20"
          />

          {hospitalOptions.length > 1 && (
            <select
              aria-label="Filter queue by hospital"
              value={hospitalFilter}
              onChange={(e) => setHospitalFilter(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-900 focus:border-teal-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500/20"
            >
              <option value="">All participating hospitals</option>
              {hospitalOptions.map((hid) => (
                <option key={hid} value={hid}>
                  {hid}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Queue list */}
      <div className="max-h-[600px] overflow-y-auto p-3">
        {isLoading && items.length === 0 ? (
          <div className="space-y-2">
            {[0, 1, 2].map((idx) => (
              <div
                key={idx}
                className="h-24 animate-pulse rounded-xl border border-slate-200 bg-slate-100"
              />
            ))}
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3 py-8 text-center">
            <p className="text-xs font-medium text-slate-700">
              No consultations match this filter.
            </p>
            {(statusFilter !== 'all' || hospitalFilter || searchQuery) && (
              <button
                type="button"
                onClick={() => {
                  setStatusFilter('all');
                  setHospitalFilter('');
                  setSearchQuery('');
                }}
                className="mt-2 text-[11px] font-semibold text-teal-700 underline"
              >
                Show all queue items
              </button>
            )}
          </div>
        ) : (
          <ul className="space-y-2">
            {filteredItems.map((item) => {
              const isSelected = item.consultation_id === selectedConsultationId;
              const isCompleted = item.status.toLowerCase() === 'completed';

              return (
                <li key={item.consultation_id}>
                  <button
                    type="button"
                    onClick={() => onSelect(item)}
                    className={`w-full rounded-xl border p-3 text-left transition ${
                      isSelected
                        ? 'border-teal-500 bg-teal-50/70 shadow-sm'
                        : 'border-slate-200 bg-white hover:border-teal-300 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="truncate font-mono text-xs font-semibold text-slate-900">
                        {item.patient_ref}
                      </span>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          isCompleted
                            ? 'bg-slate-200 text-slate-700'
                            : 'bg-teal-600 text-white'
                        }`}
                      >
                        {humanizeCode(item.status)}
                      </span>
                    </div>

                    <p className="mt-1 text-[11px] font-medium text-slate-600">
                      Hospital: <span className="font-mono">{item.hospital_id}</span>
                    </p>
                    <p className="mt-0.5 text-[11px] text-slate-500">
                      {formatDateTime(item.slot_start)}
                    </p>

                    <div className="mt-2 flex items-center justify-between gap-2">
                      <span
                        className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-medium ${
                          item.consent_active
                            ? 'bg-emerald-50 text-emerald-800 ring-1 ring-emerald-200'
                            : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            item.consent_active ? 'bg-emerald-500' : 'bg-slate-400'
                          }`}
                        />
                        {item.consent_active ? 'Consent active' : 'Consent closed'}
                      </span>

                      <span className="text-[11px] font-semibold text-teal-700">
                        {isSelected ? 'Open' : isCompleted ? 'View' : 'Join →'}
                      </span>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
};
