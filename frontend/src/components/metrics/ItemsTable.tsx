'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { downloadCsv } from './parts';

export interface ItemRow {
  key: string;
  id: number;
  title: string | null;
  url: string;
  type: string | null;
  state: string | null;
  sprint: string | null;
  /** Sorts the sprint column (its start date when known). */
  sprintOrder: string | null;
  date: string | null;
  /** The numeric columns, in the order of `valueHeads`. */
  values: Array<number | null>;
}

type SortKey = 'id' | 'type' | 'state' | 'sprint' | 'date' | number;

/** Sortable work item list with paging and CSV export. */
export default function ItemsTable({ rows, valueHeads, formatValue, fmtDate, locale, csvName }: {
  rows: ItemRow[];
  valueHeads: string[];
  formatValue: (column: number, v: number | null) => string;
  fmtDate: (iso: string | null) => string;
  locale: string;
  csvName: string;
}) {
  const t = useTranslations('metrics');
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'date', dir: -1 });
  const [limit, setLimit] = useState(25);

  const sorted = useMemo(() => {
    const val = (r: ItemRow): string | number => {
      if (typeof sort.key === 'number') return r.values[sort.key] ?? -Infinity;
      switch (sort.key) {
        case 'id': return r.id;
        case 'type': return r.type ?? '';
        case 'state': return r.state ?? '';
        case 'sprint': return r.sprintOrder ?? r.sprint ?? '';
        case 'date': return r.date ?? '';
      }
    };
    return [...rows].sort((a, b) => {
      const x = val(a), y = val(b);
      const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), locale);
      return c * sort.dir;
    });
  }, [rows, sort, locale]);

  const header = (key: SortKey, label: string, align: 'left' | 'right' = 'left') => (
    <th key={String(key)} className={`px-3 py-2 font-semibold text-gray-600 dark:text-slate-400 whitespace-nowrap ${align === 'right' ? 'text-right' : 'text-left'}`}>
      <button
        type="button"
        onClick={() => setSort(s => ({ key, dir: s.key === key ? (s.dir === 1 ? -1 : 1) : (key === 'type' || key === 'state' ? 1 : -1) }))}
        className="hover:text-gray-900 dark:hover:text-white"
      >
        {label}{sort.key === key ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}
      </button>
    </th>
  );

  const exportCsv = () => {
    const num = (v: number | null) => (v == null ? '' : new Intl.NumberFormat(locale, { maximumFractionDigits: 2, useGrouping: false }).format(v));
    downloadCsv(
      `${csvName}-${new Date().toISOString().slice(0, 10)}.csv`,
      ['ID', t('colItem'), t('colType'), t('colState'), t('colSprint'), t('colDate'), ...valueHeads, 'URL'],
      sorted.map(r => [String(r.id), r.title ?? '', r.type ?? '', r.state ?? '', r.sprint ?? '', r.date ?? '', ...r.values.map(num), r.url]),
    );
  };

  return (
    <div>
      <div className="flex justify-end mb-2">
        <button type="button" onClick={exportCsv} className="px-3 py-1.5 rounded-lg border border-gray-300 dark:border-slate-700 text-xs text-gray-700 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-800">
          {t('exportCsv')}
        </button>
      </div>
      <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-slate-800">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 dark:bg-slate-800/50">
            <tr>
              {header('id', t('colItem'))}
              {header('type', t('colType'))}
              {header('state', t('colState'))}
              {header('sprint', t('colSprint'))}
              {header('date', t('colDate'))}
              {valueHeads.map((h, i) => header(i, h, 'right'))}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
            {sorted.slice(0, limit).map(r => {
              const label = `#${r.id}${r.title ? ` · ${r.title}` : ''}`;
              return (
                <tr key={r.key} className="hover:bg-gray-50 dark:hover:bg-slate-800/40">
                  <td className="px-3 py-2 max-w-[380px]">
                    <a href={r.url} target="_blank" rel="noreferrer" title={label} className="text-indigo-600 dark:text-indigo-400 hover:underline truncate block">
                      {label}
                    </a>
                  </td>
                  <td className="px-3 py-2 text-gray-700 dark:text-slate-300 whitespace-nowrap">{r.type ?? '–'}</td>
                  <td className="px-3 py-2 text-gray-700 dark:text-slate-300 whitespace-nowrap">{r.state ?? '–'}</td>
                  <td className="px-3 py-2 text-gray-700 dark:text-slate-300 whitespace-nowrap">{r.sprint ?? '–'}</td>
                  <td className="px-3 py-2 text-gray-700 dark:text-slate-300 whitespace-nowrap tabular-nums">{fmtDate(r.date)}</td>
                  {r.values.map((v, i) => (
                    <td key={i} className={`px-3 py-2 text-right tabular-nums whitespace-nowrap ${i === 0 ? 'font-medium text-gray-900 dark:text-white' : 'text-gray-700 dark:text-slate-300'}`}>
                      {formatValue(i, v)}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {sorted.length > limit && (
        <button type="button" onClick={() => setLimit(l => l + 50)} className="mt-3 text-sm text-indigo-600 dark:text-indigo-400 hover:underline">
          {t('showMore', { count: Math.min(50, sorted.length - limit) })}
        </button>
      )}
    </div>
  );
}
