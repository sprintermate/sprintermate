'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip } from 'recharts';
import type { TooltipContentProps } from 'recharts';
import { ChartCard, ChartTooltip, Legend, Notice, SimpleTable, Tile, Viz, mean } from './parts';
import ItemsTable, { ItemRow } from './ItemsTable';

// ── API shape (GET /api/metrics/projects/:id/estimation) ─────────────────────

export interface EstimationItem {
  workItemId: number;
  title: string | null;
  url: string;
  type: string | null;
  state: string | null;
  teamScore: number;
  aiScore: number | null;
  boardStoryPoints: number | null;
  scoredAt: string;
  firstScoredAt: string;
  createdDate: string | null;
  closedDate: string | null;
  iterationPath: string | null;
  iterationName: string | null;
  iterationStart: string | null;
  iterationFinish: string | null;
  areaPath: string | null;
  live: boolean;
  mergedRecords: number;
}

export interface EstimationResponse {
  project: { id: string; displayName: string; organization: string; adoProject: string; team: string };
  sharing: {
    verified: boolean;
    reason: 'no_pat' | 'ado_refused' | 'ado_unreachable' | null;
    projects: Array<{ id: string; label: string; organization: string; ownerName: string | null; isMine: boolean; records: number }>;
    records: number;
    items: number;
  };
  ado: { ok: boolean; error: string | null };
  options: { workItemTypes: unknown[] };
  items: EstimationItem[];
}

interface Props {
  items: EstimationItem[];
  itemDate: (i: EstimationItem) => string | null;
  loading: boolean;
  errors: string[];
  sharedNames: string[];
  notVerified: boolean;
  viz: Viz;
  locale: string;
  fmt: (v: number | null) => string;
  fmt1: (v: number | null) => string;
  pct: (v: number | null) => string;
  fmtDate: (iso: string | null) => string;
  /** The A/B switch, when comparing. */
  sideSwitch?: React.ReactNode;
}

/** AI vs team scores of the items scored in Sprintermate's poker rooms. */
export default function PokerSection({
  items, itemDate, loading, errors, sharedNames, notVerified, viz, locale, fmt, fmt1, pct, fmtDate, sideSwitch,
}: Props) {
  const t = useTranslations('metrics');
  const [listOpen, setListOpen] = useState(false);

  const s = useMemo(() => {
    const paired = items.filter(i => i.aiScore != null);
    const diffs = paired.map(i => (i.aiScore as number) - i.teamScore);
    const share = (n: number) => (paired.length ? n / paired.length : null);
    return {
      count: items.length,
      teamAvg: mean(items.map(i => i.teamScore)),
      paired: paired.length,
      aiAvg: mean(paired.map(i => i.aiScore as number)),
      teamAvgPaired: mean(paired.map(i => i.teamScore)),
      mae: mean(diffs.map(Math.abs)),
      exact: share(diffs.filter(d => d === 0).length),
      higher: share(diffs.filter(d => d > 0).length),
      lower: share(diffs.filter(d => d < 0).length),
    };
  }, [items]);

  const distribution = useMemo(() => {
    const values = new Set<number>();
    const team = new Map<number, number>();
    const ai = new Map<number, number>();
    for (const i of items) {
      values.add(i.teamScore);
      team.set(i.teamScore, (team.get(i.teamScore) ?? 0) + 1);
      if (i.aiScore != null) {
        values.add(i.aiScore);
        ai.set(i.aiScore, (ai.get(i.aiScore) ?? 0) + 1);
      }
    }
    return Array.from(values).sort((a, b) => a - b).map(v => ({ label: fmt(v), team: team.get(v) ?? 0, ai: ai.get(v) ?? 0 }));
  }, [items, fmt]);

  const rows: ItemRow[] = useMemo(() => items.map(i => ({
    key: `${i.workItemId}-${i.scoredAt}`,
    id: i.workItemId,
    title: i.title,
    url: i.url,
    type: i.type,
    state: i.state,
    sprint: i.iterationName,
    sprintOrder: i.iterationStart,
    date: itemDate(i),
    values: [i.teamScore, i.aiScore, i.aiScore == null ? null : i.aiScore - i.teamScore],
  })), [items, itemDate]);

  return (
    <>
      {sideSwitch}
      {errors.map(e => <Notice key={e}>{e}</Notice>)}
      {notVerified && <Notice>{t('pokerOwnOnly')}</Notice>}

      {loading ? (
        <p className="text-sm text-gray-500 dark:text-slate-400 py-6 text-center">{t('loading')}</p>
      ) : items.length === 0 ? (
        <p className="text-sm text-gray-500 dark:text-slate-400 py-6 text-center">{t('pokerEmpty')}</p>
      ) : (
        <>
          <p className="text-base font-medium text-gray-900 dark:text-white">
            {s.paired > 0
              ? t('pokerHeadline', { n: s.paired, exact: pct(s.exact), mae: fmt1(s.mae) })
              : t('pokerNoAi', { n: s.count })}
          </p>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <Tile label={t('kpiTeamAvg')} value={fmt1(s.teamAvg)} unit={t('sp')} sub={t('itemsCount', { count: s.count })} />
            <Tile label={t('kpiAiAvg')} value={s.paired ? fmt1(s.aiAvg) : '–'} unit={s.paired ? t('sp') : undefined} sub={s.paired ? t('kpiAiAvgSub', { n: s.paired, team: fmt1(s.teamAvgPaired) }) : undefined} />
            <Tile label={t('kpiMae')} value={s.paired ? fmt1(s.mae) : '–'} unit={s.paired ? t('sp') : undefined} />
            <Tile label={t('kpiExact')} value={s.paired ? pct(s.exact) : '–'} sub={s.paired ? t('kpiBias', { higher: pct(s.higher), lower: pct(s.lower) }) : undefined} />
          </div>

          <ChartCard
            title={t('pokerDistTitle')}
            legend={<Legend items={[[t('team'), viz.team], [t('ai'), viz.ai]]} shape="rect" />}
            tableLabels={[t('showTable'), t('showChart')]}
            table={<SimpleTable head={[t('sp'), t('team'), t('ai')]} rows={distribution.map(d => [d.label, d.team, d.ai])} />}
          >
            <ResponsiveContainer width="100%" height={240}>
              <BarChart data={distribution} barGap={2} barCategoryGap="24%" margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid vertical={false} stroke={viz.grid} />
                <XAxis dataKey="label" tick={{ fill: viz.ink2, fontSize: 12 }} axisLine={{ stroke: viz.axis }} tickLine={false} />
                <YAxis allowDecimals={false} tick={{ fill: viz.ink2, fontSize: 12 }} axisLine={false} tickLine={false} width={36} />
                <Tooltip
                  cursor={{ fill: viz.wash }}
                  content={(p: TooltipContentProps) => (
                    <ChartTooltip
                      active={p.active}
                      title={p.label != null ? `${p.label} ${t('sp')}` : ''}
                      rows={(p.payload ?? []).map(e => ({ color: String(e.color), name: String(e.name), value: t('itemsCount', { count: Number(e.value) }) }))}
                    />
                  )}
                />
                <Bar dataKey="team" name={t('team')} fill={viz.team} radius={[4, 4, 0, 0]} maxBarSize={24} />
                <Bar dataKey="ai" name={t('ai')} fill={viz.ai} radius={[4, 4, 0, 0]} maxBarSize={24} />
              </BarChart>
            </ResponsiveContainer>
          </ChartCard>

          <div>
            <button
              type="button"
              onClick={() => setListOpen(o => !o)}
              aria-expanded={listOpen}
              className="text-sm text-indigo-600 dark:text-indigo-400 hover:underline"
            >
              {listOpen ? '▾' : '▸'} {t('itemsToggle', { count: items.length })}
            </button>
            {listOpen && (
              <div className="mt-3">
                <ItemsTable
                  rows={rows}
                  valueHeads={[t('team'), t('ai'), t('colDiff')]}
                  formatValue={(col, v) => (v == null ? '–' : col === 2 ? (v === 0 ? '0' : `${v > 0 ? '+' : '−'}${fmt(Math.abs(v))}`) : fmt(v))}
                  fmtDate={fmtDate}
                  locale={locale}
                  csvName="ai-vs-team"
                />
              </div>
            )}
          </div>

          {sharedNames.length > 1 && (
            <p className="text-xs text-gray-500 dark:text-slate-400" title={sharedNames.join('\n')}>
              {t('pokerShared', { count: sharedNames.length })}
            </p>
          )}
        </>
      )}
    </>
  );
}
