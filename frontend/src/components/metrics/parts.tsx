'use client';

import { useEffect, useRef, useState } from 'react';

// ── Chart colours ────────────────────────────────────────────────────────────
// Validated categorical slots: 1 blue (A / team), 3 aqua (B), 2 orange (AI).
// Light-mode aqua sits below 3:1 on white, so every chart has a table view.

export const VIZ = {
  light: {
    a: '#257de0', b: '#00b894', team: '#257de0', ai: '#f47230',
    surface: '#ffffff', grid: '#e7e7e7', axis: '#c2c2c2', ink2: '#666666', wash: 'rgba(11,11,11,0.04)',
  },
  dark: {
    a: '#338ced', b: '#00a888', team: '#338ced', ai: '#e76624',
    surface: '#0f172a', grid: '#1e293b', axis: '#334155', ink2: '#94a3b8', wash: 'rgba(255,255,255,0.05)',
  },
};
export type Viz = typeof VIZ.light;

export const card = 'bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-gray-200/60 dark:border-slate-800/60';

export const inputClass =
  'h-[38px] bg-gray-50 dark:bg-slate-800 border border-gray-300 dark:border-slate-700 rounded-lg px-3 text-sm text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500';

// ── Numbers and dates ────────────────────────────────────────────────────────

export const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

export const isoDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Day-precision date arithmetic on YYYY-MM-DD strings, in UTC so DST never shifts a day. */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function addYears(day: string, n: number): string {
  const [y, m, d] = day.split('-').map(Number);
  const last = new Date(Date.UTC(y + n, m, 0)).getUTCDate(); // 29 Feb → 28 Feb
  return `${y + n}-${String(m).padStart(2, '0')}-${String(Math.min(d, last)).padStart(2, '0')}`;
}

export const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5);

// ── Pieces ───────────────────────────────────────────────────────────────────

// `group` is for composite controls (the multi-selects): they hold their own
// checkbox labels, and a <label> must not contain another one.
export function Field({ label, group, children }: { label: string; group?: boolean; children: React.ReactNode }) {
  const caption = <span className="text-xs font-medium text-gray-600 dark:text-slate-400">{label}</span>;
  if (group) {
    return <div role="group" aria-label={label} className="flex flex-col gap-1">{caption}{children}</div>;
  }
  return <label className="flex flex-col gap-1">{caption}{children}</label>;
}

export function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 dark:text-amber-200 dark:bg-amber-900/20 dark:border-amber-800/60 rounded-lg px-3 py-2">
      <span aria-hidden className="mr-1">⚠</span>{children}
    </p>
  );
}

export function SideBadge({ side, viz }: { side: 'A' | 'B'; viz: Viz }) {
  return (
    <span
      className="inline-flex items-center justify-center w-6 h-6 rounded-md text-xs font-bold text-white shrink-0"
      style={{ background: side === 'A' ? viz.a : viz.b }}
    >
      {side}
    </span>
  );
}

/**
 * One figure. With `compare`, B's value and the change from B to A sit under it;
 * the change is plain text (a higher average is neither good nor bad).
 */
export function Tile({ label, value, unit, sub, compare, hero }: {
  label: string;
  value: string;
  unit?: string;
  sub?: string;
  compare?: { value: string; delta?: string };
  hero?: boolean;
}) {
  return (
    <div className="rounded-xl border border-gray-200 dark:border-slate-800 p-4">
      <div className="text-sm text-gray-500 dark:text-slate-400">{label}</div>
      <div className={`${hero ? 'text-4xl' : 'text-2xl'} font-semibold text-gray-900 dark:text-white mt-1 tabular-nums`}>
        {value}{unit && <span className="text-base font-normal text-gray-500 dark:text-slate-400 ml-1">{unit}</span>}
      </div>
      {compare && (
        <div className="text-xs text-gray-600 dark:text-slate-400 mt-1 tabular-nums">
          B: {compare.value}
          {compare.delta && <span className="ml-2 font-semibold text-gray-900 dark:text-white">{compare.delta}</span>}
        </div>
      )}
      {sub && <div className="text-xs text-gray-500 dark:text-slate-400 mt-1">{sub}</div>}
    </div>
  );
}

export function Legend({ items, shape }: { items: Array<[string, string]>; shape: 'rect' | 'line' }) {
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-600 dark:text-slate-400">
      {items.map(([name, color]) => (
        <span key={name} className="inline-flex items-center gap-1.5">
          {shape === 'rect'
            ? <span className="w-2.5 h-2.5 rounded-sm" style={{ background: color }} />
            : <span className="w-4 h-0.5 rounded-full" style={{ background: color }} />}
          {name}
        </span>
      ))}
    </div>
  );
}

export function ChartTooltip({ active, title, rows }: {
  active?: boolean;
  title: string;
  rows: Array<{ color: string; name: string; value: string; line?: boolean }>;
}) {
  if (!active || rows.length === 0) return null;
  return (
    <div className="rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg px-3 py-2 text-xs">
      <div className="text-gray-500 dark:text-slate-400 mb-1">{title}</div>
      {rows.map(r => (
        <div key={r.name} className="flex items-center gap-2 py-0.5">
          <span className={r.line ? 'w-3 h-0.5 rounded-full' : 'w-2.5 h-2.5 rounded-sm'} style={{ background: r.color }} />
          <span className="font-semibold text-gray-900 dark:text-white tabular-nums">{r.value}</span>
          <span className="text-gray-500 dark:text-slate-400">{r.name}</span>
        </div>
      ))}
    </div>
  );
}

/** A chart with its legend and a chart/table switch in the corner. */
export function ChartCard({ title, legend, actions, children, table, tableLabels }: {
  title: string;
  legend: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  table: React.ReactNode;
  tableLabels: [string, string];
}) {
  const [showTable, setShowTable] = useState(false);
  return (
    // min-w-0: a grid item must not grow to fit a wide table; the table scrolls instead
    <div className={`${card} p-5 min-w-0`}>
      <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
        <h2 className="text-base font-semibold text-gray-900 dark:text-white">{title}</h2>
        <div className="flex items-center gap-2">
          {actions}
          <Segmented
            value={showTable ? 'table' : 'chart'}
            options={[['chart', tableLabels[1]], ['table', tableLabels[0]]]}
            onChange={v => setShowTable(v === 'table')}
          />
        </div>
      </div>
      {showTable ? table : (<><div className="mb-2">{legend}</div>{children}</>)}
    </div>
  );
}

export function Segmented<T extends string>({ value, options, onChange }: {
  value: T;
  options: Array<[T, string]>;
  onChange: (v: T) => void;
}) {
  return (
    <div className="inline-flex rounded-lg border border-gray-300 dark:border-slate-700 overflow-hidden text-xs">
      {options.map(([v, label]) => (
        <button
          key={v}
          type="button"
          onClick={() => onChange(v)}
          aria-pressed={value === v}
          className={`px-3 py-1.5 ${value === v
            ? 'bg-gray-900 text-white dark:bg-white dark:text-slate-900'
            : 'text-gray-600 dark:text-slate-400 hover:bg-gray-50 dark:hover:bg-slate-800'}`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

export function SimpleTable({ head, rows }: { head: string[]; rows: Array<Array<React.ReactNode>> }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-slate-800">
      <table className="w-full text-sm">
        <thead className="bg-gray-50 dark:bg-slate-800/50">
          <tr>
            {head.map((h, i) => (
              <th key={`${h}-${i}`} className={`px-4 py-2 font-semibold text-gray-600 dark:text-slate-400 whitespace-nowrap ${i === 0 ? 'text-left' : 'text-right'}`}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
          {rows.map((r, ri) => (
            <tr key={ri}>
              {r.map((c, ci) => (
                <td key={ci} className={`px-4 py-2 ${ci === 0 ? 'text-left text-gray-800 dark:text-slate-200' : 'text-right tabular-nums text-gray-700 dark:text-slate-300'}`}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A section that shows only its header until clicked. */
export function Collapsible({ title, summary, open, onToggle, children }: {
  title: React.ReactNode;
  summary?: React.ReactNode;
  open: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className={card}>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={open}
        className="w-full flex items-center justify-between gap-3 px-5 py-4 text-left hover:bg-gray-50/60 dark:hover:bg-slate-800/40 rounded-2xl"
      >
        <span className="flex items-center gap-3 min-w-0">
          <span aria-hidden className={`text-gray-400 transition-transform ${open ? 'rotate-90' : ''}`}>▶</span>
          <span className="text-base font-semibold text-gray-900 dark:text-white">{title}</span>
          {summary && <span className="text-sm text-gray-500 dark:text-slate-400 truncate">{summary}</span>}
        </span>
      </button>
      {open && <div className="px-5 pb-5 space-y-4">{children}</div>}
    </div>
  );
}

export interface SelectOption {
  value: string;
  label: string;
  /** Shown at the right; omitted when undefined. */
  count?: number;
  hint?: string;
  disabled?: boolean;
}

/**
 * A checkbox list in a dropdown. With `required`, there is no "all" entry and
 * the last selected option cannot be cleared.
 */
export function MultiSelect({ options, selected, onChange, allLabel, selectedLabel, required, width = 'w-64' }: {
  options: SelectOption[];
  selected: string[];
  onChange: (next: string[]) => void;
  allLabel: string;
  selectedLabel: (n: number) => string;
  required?: boolean;
  width?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);

  const labelOf = (v: string) => options.find(o => o.value === v)?.label ?? v;
  const summary = selected.length === 0 ? allLabel : selected.length === 1 ? labelOf(selected[0]) : selectedLabel(selected.length);
  const toggle = (v: string) => {
    if (selected.includes(v)) {
      if (required && selected.length === 1) return;
      onChange(selected.filter(x => x !== v));
    } else {
      onChange([...selected, v]);
    }
  };

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen(o => !o)}
        onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={`${inputClass} min-w-[160px] max-w-[260px] text-left flex items-center justify-between gap-2`}
      >
        <span className="truncate">{summary}</span>
        <span aria-hidden className="text-gray-400">▾</span>
      </button>
      {open && (
        <div role="listbox" aria-multiselectable className={`absolute z-30 mt-1 ${width} max-h-80 overflow-auto rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl py-1`}>
          {!required && (
            <>
              <button
                type="button"
                onClick={() => onChange([])}
                className="w-full text-left px-3 py-1.5 text-sm text-gray-700 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-800 flex items-center gap-2"
              >
                <span className="w-4 font-bold">{selected.length === 0 ? '✓' : ''}</span>{allLabel}
              </button>
              <div className="my-1 border-t border-gray-100 dark:border-slate-800" />
            </>
          )}
          {options.map(o => (
            <label
              key={o.value}
              className={`flex items-center gap-2 px-3 py-1.5 text-sm ${o.disabled ? 'cursor-not-allowed opacity-50' : 'cursor-pointer hover:bg-gray-50 dark:hover:bg-slate-800'} ${o.count === 0 ? 'text-gray-400 dark:text-slate-500' : 'text-gray-800 dark:text-slate-200'}`}
            >
              <input
                type="checkbox"
                checked={selected.includes(o.value)}
                disabled={o.disabled}
                onChange={() => toggle(o.value)}
                className="accent-indigo-600"
              />
              <span className="flex-1 min-w-0">
                <span className="block truncate">{o.label}</span>
                {o.hint && <span className="block truncate text-xs text-gray-500 dark:text-slate-500">{o.hint}</span>}
              </span>
              {o.count !== undefined && <span className="text-xs tabular-nums text-gray-400 dark:text-slate-500">{o.count}</span>}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

/** Saves rows as a CSV that Excel opens correctly in any locale (BOM, ';'). */
export function downloadCsv(filename: string, head: string[], rows: string[][]) {
  const esc = (v: string) => (/[";\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const text = [head, ...rows].map(r => r.map(esc).join(';')).join('\r\n');
  const blob = new Blob(['\uFEFF' + text], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
