import React, { useMemo, useState } from 'react';
import { humanizeCode, todayIsoDate } from '../patient/utils';
import { EMPTY_DAILY_SIGNALS, SURVEILLANCE_METRIC_OPTIONS } from './constants';

const CATEGORY_OPTIONS = [
  { value: 'essential_medicine', label: 'Essential Medicine' },
  { value: 'hydration', label: 'Hydration & IV' },
  { value: 'respiratory', label: 'Respiratory' },
  { value: 'critical_supply', label: 'Critical Supply' },
];

export function InventoryStockPanel({
  inventory,
  isHydrating,
  onAdjustStock,
  onSetStockQuantity,
  onSubmitBatchUpdate,
  onAddCustomItem,
}) {
  const [searchQuery, setSearchQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [draftEdits, setDraftEdits] = useState({});

  const [batchMode, setBatchMode] = useState(false);
  const [batchQuantities, setBatchQuantities] = useState({});
  const [batchSignals, setBatchSignals] = useState(() => ({ ...EMPTY_DAILY_SIGNALS }));
  const [batchDate, setBatchDate] = useState(() => todayIsoDate());
  const [includeSignals, setIncludeSignals] = useState(false);
  const [batchError, setBatchError] = useState(null);
  const [isSavingBatch, setIsSavingBatch] = useState(false);

  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newUnit, setNewUnit] = useState('strips');
  const [newCategory, setNewCategory] = useState('essential_medicine');
  const [newMapping, setNewMapping] = useState('none');
  const [newQty, setNewQty] = useState('0');
  const [newThreshold, setNewThreshold] = useState('20');
  const [addError, setAddError] = useState(null);

  const lowStockCount = useMemo(
    () => inventory.filter((item) => item.quantity <= item.low_stock_threshold).length,
    [inventory],
  );
  const unsyncedCount = useMemo(
    () => inventory.filter((item) => item.dirty).length,
    [inventory],
  );

  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return inventory.filter((item) => {
      if (filter === 'low' && item.quantity > item.low_stock_threshold) return false;
      if (filter === 'unsynced' && !item.dirty) return false;
      if (q) {
        const hay = `${item.generic_name} ${item.item_key} ${item.category} ${item.surveillance_metric ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [filter, inventory, searchQuery]);

  const toggleBatchMode = () => {
    if (!batchMode) {
      const initial = {};
      for (const item of inventory) {
        initial[item.item_key] = String(item.quantity);
      }
      setBatchQuantities(initial);
      setBatchSignals({ ...EMPTY_DAILY_SIGNALS });
      setBatchDate(todayIsoDate());
      setBatchError(null);
    }
    setBatchMode((prev) => !prev);
  };

  const handleCommitInlineEdit = async (item) => {
    const raw = draftEdits[item.item_key];
    if (raw === undefined) return;
    const parsed = Number.parseInt(raw, 10);
    setDraftEdits((prev) => {
      const next = { ...prev };
      delete next[item.item_key];
      return next;
    });
    if (!Number.isNaN(parsed) && parsed >= 0 && parsed !== item.quantity) {
      await onSetStockQuantity(item.item_key, parsed);
    }
  };

  const handleBatchSubmit = async (event) => {
    event.preventDefault();
    setBatchError(null);

    const stockUpdates = {};
    for (const item of inventory) {
      const raw = batchQuantities[item.item_key];
      const parsed = raw !== undefined ? Number.parseInt(raw, 10) : item.quantity;
      if (Number.isNaN(parsed) || parsed < 0) {
        setBatchError(
          `Enter a valid non-negative stock count for ${item.generic_name}.`,
        );
        return;
      }
      stockUpdates[item.item_key] = parsed;
    }

    if (includeSignals) {
      const positiveSum =
        batchSignals.lab_positive_dengue +
        batchSignals.lab_positive_respiratory +
        batchSignals.lab_positive_waterborne;
      if (positiveSum > batchSignals.lab_tests_total) {
        setBatchError(
          'Sum of positive rapid-test counts cannot exceed total rapid tests performed.',
        );
        return;
      }
    }

    setIsSavingBatch(true);
    try {
      await onSubmitBatchUpdate({
        stockUpdates,
        recordDate: batchDate,
        signals: includeSignals ? batchSignals : undefined,
      });
      setBatchMode(false);
    } finally {
      setIsSavingBatch(false);
    }
  };

  const handleAddItem = async (event) => {
    event.preventDefault();
    setAddError(null);

    if (!newName.trim()) {
      setAddError('Generic salt / medicine name is required.');
      return;
    }
    const qty = Number.parseInt(newQty, 10);
    const threshold = Number.parseInt(newThreshold, 10);
    if (Number.isNaN(qty) || qty < 0) {
      setAddError('Initial quantity must be 0 or greater.');
      return;
    }
    if (Number.isNaN(threshold) || threshold < 1) {
      setAddError('Low-stock alert threshold must be at least 1.');
      return;
    }

    await onAddCustomItem({
      generic_name: newName,
      unit: newUnit,
      category: newCategory,
      surveillance_metric: newMapping,
      quantity: qty,
      low_stock_threshold: threshold,
    });
    setNewName('');
    setNewMapping('none');
    setNewQty('0');
    setNewThreshold('20');
    setShowAddForm(false);
  };

  return (
    <div className="space-y-4">
      <div className="space-y-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1">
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
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search generic salt, item name, or surveillance key…"
              aria-label="Search medicine stock"
              className="w-full rounded-xl border border-slate-300 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-teal-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500/20"
            />
          </div>

          <div className="flex shrink-0 flex-wrap gap-2">
            <button
              type="button"
              onClick={toggleBatchMode}
              className={`rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                batchMode
                  ? 'border-indigo-600 bg-indigo-600 text-white'
                  : 'border-indigo-300 bg-indigo-50 text-indigo-800 hover:bg-indigo-100'
              }`}
            >
              {batchMode ? 'Exit Batch Mode' : 'Batch & Lab Log'}
            </button>
            <button
              type="button"
              onClick={() => setShowAddForm((prev) => !prev)}
              className="rounded-xl border border-teal-300 bg-teal-50 px-3.5 py-2 text-xs font-semibold text-teal-800 transition hover:bg-teal-100"
            >
              {showAddForm ? 'Close' : '+ Add Item'}
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          {[
            { key: 'all', label: `All (${inventory.length})` },
            { key: 'low', label: `Low stock (${lowStockCount})` },
            { key: 'unsynced', label: `Pending edit (${unsyncedCount})` },
          ].map((pill) => {
            const active = filter === pill.key;
            return (
              <button
                key={pill.key}
                type="button"
                onClick={() => setFilter(pill.key)}
                className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                {pill.label}
              </button>
            );
          })}
        </div>

        {showAddForm && (
          <form
            onSubmit={(e) => void handleAddItem(e)}
            className="mt-2 space-y-3 rounded-xl border border-teal-200 bg-teal-50/60 p-4"
          >
            <h3 className="text-sm font-semibold text-teal-950">
              Add Generic Medicine / Supply
            </h3>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
              <div className="sm:col-span-2">
                <label className="block text-[11px] font-medium text-teal-900">
                  Generic salt / item name *
                </label>
                <input
                  type="text"
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="e.g., Azithromycin 500mg"
                  className="mt-1 w-full rounded-lg border border-teal-200 bg-white px-2.5 py-1.5 text-sm focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-teal-900">
                  Unit
                </label>
                <input
                  type="text"
                  value={newUnit}
                  onChange={(e) => setNewUnit(e.target.value)}
                  placeholder="strips, sachets…"
                  className="mt-1 w-full rounded-lg border border-teal-200 bg-white px-2.5 py-1.5 text-sm focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-teal-900">
                  Quantity
                </label>
                <input
                  type="number"
                  min={0}
                  value={newQty}
                  onChange={(e) => setNewQty(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-teal-200 bg-white px-2.5 py-1.5 text-sm focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-teal-900">
                  Low-stock alert
                </label>
                <input
                  type="number"
                  min={1}
                  value={newThreshold}
                  onChange={(e) => setNewThreshold(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-teal-200 bg-white px-2.5 py-1.5 text-sm focus:border-teal-500 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                />
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-[11px] font-medium text-teal-900">
                  Category
                </label>
                <select
                  value={newCategory}
                  onChange={(e) => setNewCategory(e.target.value)}
                  aria-label="Supply category"
                  className="mt-1 w-full rounded-lg border border-teal-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800"
                >
                  {CATEGORY_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-teal-900">
                  Surveillance Metric Mapping (analytics_signals_daily)
                </label>
                <select
                  value={newMapping}
                  onChange={(e) => setNewMapping(e.target.value)}
                  aria-label="Surveillance Metric Mapping"
                  className="mt-1 w-full rounded-lg border border-teal-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800"
                >
                  {SURVEILLANCE_METRIC_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                className="rounded-xl bg-teal-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-teal-700"
              >
                Save &amp; Queue Item
              </button>
            </div>
            {addError && (
              <p role="alert" className="text-xs font-medium text-rose-700">
                {addError}
              </p>
            )}
          </form>
        )}
      </div>

      {batchMode ? (
        <form
          onSubmit={(e) => void handleBatchSubmit(e)}
          className="space-y-4 rounded-2xl border border-indigo-200 bg-white p-4 shadow-sm sm:p-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-semibold text-slate-900">
                Batch Stock &amp; Canonical Daily Log
              </h3>
              <p className="text-xs text-slate-600">
                Queues updated stock plus the 8 locked OTC/lab surveillance columns as one idempotent entry.
              </p>
            </div>
            <div>
              <label htmlFor="batch-record-date" className="sr-only">
                Log date
              </label>
              <input
                id="batch-record-date"
                type="date"
                max={todayIsoDate()}
                value={batchDate}
                onChange={(e) => setBatchDate(e.target.value)}
                className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-800"
              />
            </div>
          </div>

          <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
            {inventory.map((item) => (
              <div
                key={item.item_key}
                className="flex flex-col gap-2 px-3.5 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div>
                  <div className="text-sm font-semibold text-slate-900">
                    {item.generic_name}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Current: {item.quantity} {item.unit} · Alert below {item.low_stock_threshold}
                    {item.surveillance_metric && item.surveillance_metric !== 'none'
                      ? ` · Maps to ${item.surveillance_metric}`
                      : ' · Local stock only'}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min={0}
                    aria-label={`Batch quantity for ${item.generic_name}`}
                    value={batchQuantities[item.item_key] ?? String(item.quantity)}
                    onChange={(e) =>
                      setBatchQuantities((prev) => ({
                        ...prev,
                        [item.item_key]: e.target.value,
                      }))
                    }
                    className="w-28 rounded-lg border border-slate-300 px-3 py-1.5 text-right text-sm font-semibold text-slate-900 focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/20"
                  />
                  <span className="w-16 text-xs text-slate-500">{item.unit}</span>
                </div>
              </div>
            ))}
          </div>

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
            <label className="flex cursor-pointer items-center gap-2 text-xs font-semibold text-slate-800">
              <input
                type="checkbox"
                checked={includeSignals}
                onChange={(e) => setIncludeSignals(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              Enter explicit daily OTC sales &amp; rapid-test counts (8 locked keys, zero PHI)
            </label>

            {includeSignals && (
              <div className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  ['otc_paracetamol', 'otc_paracetamol'],
                  ['otc_ors', 'otc_ors'],
                  ['otc_inhalers', 'otc_inhalers'],
                  ['otc_antibiotics', 'otc_antibiotics'],
                  ['lab_tests_total', 'lab_tests_total'],
                  ['lab_positive_dengue', 'lab_positive_dengue'],
                  ['lab_positive_respiratory', 'lab_positive_respiratory'],
                  ['lab_positive_waterborne', 'lab_positive_waterborne'],
                ].map(([field, label]) => (
                  <div key={field}>
                    <label className="block font-mono text-[10px] font-semibold text-slate-700">
                      {label}
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={batchSignals[field]}
                      onChange={(e) => {
                        const val = Number.parseInt(e.target.value, 10);
                        setBatchSignals((prev) => ({
                          ...prev,
                          [field]: Number.isNaN(val) ? 0 : Math.max(0, val),
                        }));
                      }}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
                    />
                  </div>
                ))}
              </div>
            )}
          </div>

          {batchError && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-900"
            >
              {batchError}
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={toggleBatchMode}
              className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSavingBatch}
              className="rounded-xl bg-indigo-600 px-5 py-2 text-xs font-semibold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-60"
            >
              {isSavingBatch ? 'Saving batch…' : 'Queue Batch Update'}
            </button>
          </div>
        </form>
      ) : isHydrating ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {[0, 1, 2, 3].map((idx) => (
            <div
              key={idx}
              className="h-32 animate-pulse rounded-2xl border border-slate-200 bg-slate-100"
            />
          ))}
        </div>
      ) : filteredItems.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white px-4 py-10 text-center">
          <p className="text-sm font-medium text-slate-700">
            No medicines match this filter.
          </p>
        </div>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2">
          {filteredItems.map((item) => {
            const isOut = item.quantity === 0;
            const isLow = item.quantity <= item.low_stock_threshold;
            const ratio = Math.min(
              100,
              Math.round((item.quantity / Math.max(1, item.low_stock_threshold * 2)) * 100),
            );
            const draftVal = draftEdits[item.item_key];
            const mapped = item.surveillance_metric && item.surveillance_metric !== 'none';

            return (
              <li
                key={item.item_key}
                className={`flex flex-col justify-between rounded-2xl border bg-white p-4 shadow-sm transition ${
                  isOut
                    ? 'border-rose-300'
                    : isLow
                      ? 'border-amber-300'
                      : 'border-slate-200'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">
                        {item.generic_name}
                      </h3>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        {humanizeCode(item.category)} · Key:{' '}
                        <span className="font-mono">{item.item_key}</span>
                      </p>
                      <p className="mt-1">
                        <span
                          className={`inline-block rounded-md px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                            mapped
                              ? 'bg-teal-50 text-teal-800 ring-1 ring-teal-200'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {mapped ? `Metric: ${item.surveillance_metric}` : 'Local inventory only'}
                        </span>
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                          isOut
                            ? 'bg-rose-600 text-white'
                            : isLow
                              ? 'bg-amber-100 text-amber-900'
                              : 'bg-emerald-100 text-emerald-900'
                        }`}
                      >
                        {isOut ? 'Out of stock' : isLow ? 'Low stock' : 'Adequate'}
                      </span>
                      {item.dirty && (
                        <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-medium text-indigo-800 ring-1 ring-indigo-200">
                          Unsynced
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="mt-3">
                    <div className="flex items-baseline justify-between text-xs">
                      <span className="text-slate-600">
                        On hand:{' '}
                        <strong className="text-lg font-bold text-slate-900">
                          {item.quantity}
                        </strong>{' '}
                        {item.unit}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        Min alert: {item.low_stock_threshold}
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
                      <div
                        className={`h-full rounded-full transition-all ${
                          isOut
                            ? 'bg-rose-500'
                            : isLow
                              ? 'bg-amber-500'
                              : 'bg-emerald-500'
                        }`}
                        style={{ width: `${Math.max(isOut ? 0 : 4, ratio)}%` }}
                      />
                    </div>
                  </div>
                </div>

                <div className="mt-4 flex items-center justify-between gap-2 border-t border-slate-100 pt-3">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void onAdjustStock(item.item_key, -5)}
                      disabled={item.quantity === 0}
                      aria-label={`Decrease ${item.generic_name} by 5`}
                      className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-2 text-xs font-bold text-slate-800 transition hover:bg-slate-200 active:scale-95 disabled:opacity-40"
                    >
                      −5
                    </button>
                    <button
                      type="button"
                      onClick={() => void onAdjustStock(item.item_key, -1)}
                      disabled={item.quantity === 0}
                      aria-label={`Decrease ${item.generic_name} by 1`}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-900 transition hover:bg-slate-100 active:scale-95 disabled:opacity-40"
                    >
                      −
                    </button>
                  </div>

                  <input
                    type="number"
                    min={0}
                    aria-label={`Set exact stock for ${item.generic_name}`}
                    value={draftVal ?? String(item.quantity)}
                    onChange={(e) =>
                      setDraftEdits((prev) => ({
                        ...prev,
                        [item.item_key]: e.target.value,
                      }))
                    }
                    onBlur={() => void handleCommitInlineEdit(item)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.target.blur();
                      }
                    }}
                    className="w-20 rounded-lg border border-slate-300 bg-slate-50 px-2 py-1.5 text-center text-sm font-bold text-slate-900 focus:border-teal-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500/20"
                  />

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => void onAdjustStock(item.item_key, 1)}
                      aria-label={`Increase ${item.generic_name} by 1`}
                      className="rounded-lg border border-teal-600 bg-teal-600 px-3 py-2 text-sm font-bold text-white transition hover:bg-teal-700 active:scale-95"
                    >
                      +
                    </button>
                    <button
                      type="button"
                      onClick={() => void onAdjustStock(item.item_key, 5)}
                      aria-label={`Increase ${item.generic_name} by 5`}
                      className="rounded-lg border border-teal-300 bg-teal-50 px-2.5 py-2 text-xs font-bold text-teal-900 transition hover:bg-teal-100 active:scale-95"
                    >
                      +5
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
