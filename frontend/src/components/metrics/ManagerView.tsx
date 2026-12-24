'use client';

import { useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  ResponsiveContainer, BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceLine, Cell, LabelList,
} from 'recharts';
import type { TooltipContentProps } from 'recharts';
import { Viz, card, mean, isoDay, Legend, ChartTooltip, ChartCard, SimpleTable, downloadCsv } from './parts';

const BACKEND = process.env.NEXT_PUBLIC_BACKEND_URL ?? '';

// ── Inputs ───────────────────────────────────────────────────────────────────

/** A story-pointed board item of one of the chosen sprints. */
export interface MgrItem {
  key: string;
  workItemId: number;
  title: string;
  url: string;
  type: string;
  state: string;
  storyPoints: number;
  activatedDate: string | null;
  closedDate: string | null;
  iterationPath: string | null;
}

export interface MgrSprint {
  key: string;
  name: string;
  path: string;
  startDate: string | null;
  finishDate: string | null;
}

/** An item the team scored in Sprintermate, for the AI–team agreement. */
export interface MgrPoker {
  teamScore: number;
  aiScore: number | null;
  type: string | null;
  iterationPath: string | null;
}

export type MgrBacklog =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ok'; points: number; items: number; truncated: boolean };

// ── Figures ──────────────────────────────────────────────────────────────────

type Status = 'good' | 'warn' | 'bad' | 'none';
const DAY_MS = 864e5;
/** Simulated futures for the forecast. */
const RUNS = 4000;

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : null);
const dayNum = (d: string) => Math.floor(Date.parse(`${d}T00:00:00Z`) / DAY_MS);
const isWorkday = (n: number) => { const w = new Date(n * DAY_MS).getUTCDay(); return w !== 0 && w !== 6; };
function workdays(from: number, to: number): number {
  let n = 0;
  for (let d = from; d <= to; d++) if (isWorkday(d)) n++;
  return n;
}

function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

/** Small seeded generator: the forecast must not change on every render. */
function seeded(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const share = (n: number, total: number) => (total > 0 ? n / total : null);

interface SprintRow {
  sprint: MgrSprint;
  finished: boolean;
  /** Work days in the sprint; 0 without dates. */
  length: number;
  doneSP: number;
  doneItems: number;
  leftSP: number;
  /** Done items closed inside the sprint, the ones in its last two work days, and after its end. */
  closes: number;
  late: number;
  after: number;
  aiPaired: number;
  aiExact: number;
}

// ── Pieces ───────────────────────────────────────────────────────────────────

function StatusChip({ status, label }: { status: Status; label: string }) {
  const tone = {
    good: 'bg-green-50 text-green-900 dark:bg-green-900/30 dark:text-green-200',
    warn: 'bg-amber-50 text-amber-900 dark:bg-amber-900/30 dark:text-amber-200',
    bad: 'bg-red-50 text-red-900 dark:bg-red-900/30 dark:text-red-200',
    none: 'bg-gray-100 text-gray-700 dark:bg-slate-800 dark:text-slate-300',
  }[status];
  return (
    <span className={`inline-flex items-center gap-1 rounded-full pl-1.5 pr-2 py-0.5 text-xs font-semibold whitespace-nowrap ${tone}`}>
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
        stroke={{ good: '#0aac23', warn: '#c98a00', bad: '#dc3c3d', none: '#9ca3af' }[status]}>
        {status === 'warn'
          ? <><path d="M12 3.5L2.5 20h19L12 3.5z" /><path d="M12 10v4" /><path d="M12 17.2v.3" /></>
          : <><circle cx="12" cy="12" r="9" />{status === 'good' ? <path d="M8 12.5l2.5 2.5L16 9.5" /> : status === 'bad' ? <path d="M9 9l6 6M15 9l-6 6" /> : <path d="M8 12h8" />}</>}
      </svg>
      {label}
    </span>
  );
}

function Spark({ values, color }: { values: number[]; color: string }) {
  if (values.length < 2) return <div className="h-8" />;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const points = values.map((v, i) =>
    `${(4 + i * (112 / (values.length - 1))).toFixed(1)},${(28 - (max > min ? (v - min) / (max - min) : 0.5) * 24).toFixed(1)}`).join(' ');
  return (
    <svg viewBox="0 0 120 32" preserveAspectRatio="none" className="w-full h-8" aria-hidden="true">
      <polyline points={points} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function HealthCard({ title, status, statusLabel, value, unit, sub, spark, color }: {
  title: string; status: Status; statusLabel: string; value: string; unit?: string; sub: string; spark: number[]; color: string;
}) {
  return (
    <div className={`${card} p-4 flex flex-col gap-2 min-w-0`}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-gray-600 dark:text-slate-400">{title}</span>
        <StatusChip status={status} label={statusLabel} />
      </div>
      <div className="text-3xl font-semibold text-gray-900 dark:text-white tabular-nums">
        {value}{unit && <span className="text-sm font-normal text-gray-500 dark:text-slate-400 ml-1">{unit}</span>}
      </div>
      <div className="text-xs text-gray-600 dark:text-slate-400 min-h-[2rem]">{sub}</div>
      <Spark values={spark} color={color} />
    </div>
  );
}

// ── Component ────────────────────────────────────────────────────────────────

export default function ManagerView({
  items, sprints, isDone, poker, backlog, projectId, boardName, side, viz, dark, locale, fmt, fmt1, pct,
}: {
  items: MgrItem[];
  /** The chosen sprints. */
  sprints: MgrSprint[];
  isDone: (type: string, state: string, closedDate: string | null) => boolean;
  poker: MgrPoker[];
  backlog: MgrBacklog | null;
  projectId: string;
  boardName: string;
  /** Shown when the page compares two sides: this view is about side A. */
  side?: React.ReactNode;
  viz: Viz;
  dark: boolean;
  locale: string;
  fmt: (v: number | null) => string;
  fmt1: (v: number | null) => string;
  pct: (v: number | null) => string;
}) {
  const t = useTranslations('metrics');
  const today = useMemo(() => isoDay(new Date()), []);
  const light = {
    run: dark ? '#2b5d94' : '#9dc8f7',
    low: dark ? '#1e3a5f' : '#cfe2f8',
    band: dark ? '#172a45' : '#eef5fd',
    box: dark ? '#1e4a7a' : '#b6d5f8',
  };
  const statusLabel = (s: Status) => t(`mgrStatus_${s}`);
  const month = useMemo(() => new Intl.DateTimeFormat(locale, { month: 'short', year: 'numeric' }), [locale]);
  const shortDay = useMemo(() => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }), [locale]);
  const shortDayYear = useMemo(() => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }), [locale]);
  const dates = (s: MgrSprint) => {
    const a = day(s.startDate);
    const b = day(s.finishDate);
    if (!a || !b) return '–';
    const from = (a.slice(0, 4) === b.slice(0, 4) ? shortDay : shortDayYear).format(new Date(`${a}T00:00:00Z`));
    return `${from} – ${shortDayYear.format(new Date(`${b}T00:00:00Z`))}`;
  };

  const m = useMemo(() => {
    const chrono = [...sprints].sort((x, y) => (x.startDate ?? '9999').localeCompare(y.startDate ?? '9999'));
    const byPath = new Map(chrono.map(s => [s.path.toLowerCase(), s]));
    const rows = new Map<string, SprintRow>();
    for (const s of chrono) {
      const start = day(s.startDate);
      const finish = day(s.finishDate);
      rows.set(s.key, {
        sprint: s,
        finished: !!finish && finish < today,
        length: start && finish ? workdays(dayNum(start), dayNum(finish)) : 0,
        doneSP: 0, doneItems: 0, leftSP: 0,
        closes: 0, late: 0, after: 0, aiPaired: 0, aiExact: 0,
      });
    }

    const marks: Array<{ index: number; length: number }> = [];
    const durations: Array<{ sp: number; days: number; item: MgrItem }> = [];
    let noStart = 0;
    for (const i of items) {
      const s = i.iterationPath ? byPath.get(i.iterationPath.toLowerCase()) : undefined;
      const r = s && rows.get(s.key);
      if (!s || !r) continue;
      if (!isDone(i.type, i.state, i.closedDate)) { r.leftSP += i.storyPoints; continue; }
      r.doneSP += i.storyPoints;
      r.doneItems += 1;

      // Which work day of the sprint it closed on (local day of the close)
      if (r.finished && r.length > 0 && i.closedDate) {
        const closed = dayNum(isoDay(new Date(i.closedDate)));
        const start = dayNum(day(s.startDate)!);
        const finish = dayNum(day(s.finishDate)!);
        if (closed > finish) r.after += 1;
        else {
          const index = Math.min(r.length, Math.max(1, workdays(start, closed)));
          r.closes += 1;
          if (index > r.length - 2) r.late += 1;
          marks.push({ index, length: r.length });
        }
      }
      if (i.activatedDate && i.closedDate) {
        const days = (Date.parse(i.closedDate) - Date.parse(i.activatedDate)) / DAY_MS;
        if (days >= 0) durations.push({ sp: i.storyPoints, days, item: i });
      } else noStart += 1;
    }

    const aiByType = new Map<string, { paired: number; exact: number }>();
    for (const p of poker) {
      if (p.aiScore == null || !p.iterationPath) continue;
      const s = byPath.get(p.iterationPath.toLowerCase());
      const r = s && rows.get(s.key);
      if (!r) continue;
      const exact = p.aiScore === p.teamScore;
      r.aiPaired += 1;
      if (exact) r.aiExact += 1;
      const ty = p.type || '–';
      const g = aiByType.get(ty) ?? { paired: 0, exact: 0 };
      g.paired += 1;
      if (exact) g.exact += 1;
      aiByType.set(ty, g);
    }

    const list = Array.from(rows.values());
    const finished = list.filter(r => r.finished);
    const vels = finished.map(r => r.doneSP);
    const avg = mean(vels);
    const sd = avg != null && vels.length > 1 ? Math.sqrt(vels.reduce((s, v) => s + (v - avg) ** 2, 0) / (vels.length - 1)) : null;
    const cv = avg && sd != null && vels.length >= 3 ? sd / avg : null;

    // Forecast: the next three sprints drawn from the finished ones' pace
    let forecast: { low: number; high: number; one: [number, number] } | null = null;
    if (vels.length >= 3) {
      const rnd = seeded(vels.reduce((h, v) => (h * 31 + Math.round(v * 10)) | 0, 7));
      const sums: number[] = [];
      for (let k = 0; k < RUNS; k++) {
        let total = 0;
        for (let j = 0; j < 3; j++) total += vels[Math.floor(rnd() * vels.length)];
        sums.push(total);
      }
      sums.sort((x, y) => x - y);
      const single = [...vels].sort((x, y) => x - y);
      forecast = {
        low: Math.round(quantile(sums, 0.1)),
        high: Math.round(quantile(sums, 0.9)),
        one: [quantile(single, 0.1), quantile(single, 0.9)],
      };
    }

    // Closing day: buckets of the most common sprint length
    const lengths = new Map<number, number>();
    for (const r of finished) if (r.length > 0) lengths.set(r.length, (lengths.get(r.length) ?? 0) + 1);
    const buckets = Array.from(lengths.entries()).sort((x, y) => y[1] - x[1])[0]?.[0] ?? 10;
    const perBucket = new Array<number>(buckets).fill(0);
    for (const mk of marks) perBucket[Math.min(buckets, Math.max(1, Math.ceil((mk.index / mk.length) * buckets))) - 1] += 1;
    const closes = finished.reduce((s, r) => s + r.closes, 0);
    const late = finished.reduce((s, r) => s + r.late, 0);
    const after = finished.reduce((s, r) => s + r.after, 0);
    const firstHalf = perBucket.slice(0, Math.floor(buckets / 2)).reduce((s, x) => s + x, 0);

    // Points and duration
    const bySp = new Map<number, number[]>();
    for (const d of durations) bySp.set(d.sp, [...(bySp.get(d.sp) ?? []), d.days]);
    const durGroups = Array.from(bySp.entries())
      .filter(([, xs]) => xs.length >= 3)
      .sort((x, y) => x[0] - y[0])
      .map(([sp, xs]) => {
        const s = [...xs].sort((a, b) => a - b);
        return { sp, n: s.length, p25: quantile(s, 0.25), med: quantile(s, 0.5), p75: quantile(s, 0.75) };
      });
    const allDays = durations.map(d => d.days).sort((a, b) => a - b);
    const p85 = allDays.length >= 5 ? quantile(allDays, 0.85) : null;
    let similar: { a: (typeof durGroups)[number]; b: (typeof durGroups)[number] } | null = null;
    for (let k = 1; k < durGroups.length; k++) {
      const a = durGroups[k - 1];
      const b = durGroups[k];
      if (b.med <= a.med * 1.15) similar = { a, b };
    }
    const longest = durations.reduce<(typeof durations)[number] | null>((best, d) => (!best || d.days > best.days ? d : best), null);

    const doneSP = finished.reduce((s, r) => s + r.doneSP, 0);
    const aiPaired = list.reduce((s, r) => s + r.aiPaired, 0);
    const aiExact = share(list.reduce((s, r) => s + r.aiExact, 0), aiPaired);
    const aiBest = Array.from(aiByType.entries())
      .filter(([, g]) => g.paired >= 3 && g.exact > 0)
      .map(([type, g]) => ({ type, n: g.paired, exact: g.exact / g.paired }))
      .sort((x, y) => y.exact - x.exact || y.n - x.n)[0] ?? null;
    const best = finished.reduce<SprintRow | null>((b, r) => (!b || r.doneSP > b.doneSP ? r : b), null);

    return {
      list, finished, vels, avg, cv, forecast,
      buckets, perBucket, closes, late, after, firstHalf,
      durGroups, p85, similar, longest, noStart, durations: durations.length,
      doneSP, doneItems: finished.reduce((s, r) => s + r.doneItems, 0),
      aiPaired, aiExact, aiBest, best,
    };
  }, [items, sprints, isDone, poker, today]);

  // ── Health ──
  const tone = (v: number | null, good: number, warn: number, higherIsBetter = false): Status => {
    if (v == null) return 'none';
    if (higherIsBetter) return v >= good ? 'good' : v >= warn ? 'warn' : 'bad';
    return v <= good ? 'good' : v <= warn ? 'warn' : 'bad';
  };
  const lateShare = share(m.late, m.closes);
  const health = {
    predict: tone(m.cv, 0.15, 0.3),
    late: tone(lateShare, 0.35, 0.5),
    ai: tone(m.aiExact, 0.6, 0.4, true),
  };

  // ── Backlog: when it may be done at this pace ──
  let backlogLine: string | null = null;
  if (backlog?.status === 'loading') backlogLine = t('mgrBacklogLoading');
  else if (backlog?.status === 'error') backlogLine = t('mgrBacklogError');
  else if (backlog?.status === 'ok' && m.forecast && m.forecast.low > 0) {
    const sprintDays = mean(m.finished
      .filter(r => r.sprint.startDate && r.sprint.finishDate)
      .map(r => dayNum(day(r.sprint.finishDate)!) - dayNum(day(r.sprint.startDate)!) + 1)) ?? 14;
    // Pace per sprint, from three-sprint totals: steadier than one sprint
    const low = Math.max(1, Math.ceil(backlog.points / (m.forecast.high / 3)));
    const high = Math.max(low, Math.ceil(backlog.points / (m.forecast.low / 3)));
    const until = (n: number) => month.format(new Date(Date.now() + n * sprintDays * DAY_MS));
    backlogLine = t(low === high ? 'mgrBacklogOne' : 'mgrBacklog', {
      points: fmt(backlog.points), items: backlog.items, low, high, from: until(low), to: until(high),
    }) + (backlog.truncated ? ` ${t('mgrBacklogTruncated')}` : '');
  } else if (backlog?.status === 'ok') {
    backlogLine = t('mgrBacklogPace', { points: fmt(backlog.points), items: backlog.items });
  }

  // ── AI brief ──
  const sig = sprints.map(s => s.key).sort().join(',');
  const [brief, setBrief] = useState<{ sig: string; status: 'loading' | 'ok' | 'error'; bullets?: string[]; error?: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const current = brief?.sig === sig ? brief : null;

  const facts = () => {
    const r1 = (v: number | null) => (v == null ? null : Math.round(v * 10) / 10);
    const p = (v: number | null) => (v == null ? null : Math.round(v * 100));
    return {
      board: boardName,
      sprints: m.list.slice(-12).map(r => ({
        name: r.sprint.name,
        start: day(r.sprint.startDate),
        finish: day(r.sprint.finishDate),
        status: r.finished ? 'finished' : 'running',
        doneSP: r.doneSP, doneItems: r.doneItems, leftSP: r.leftSP,
        lastTwoDaysPercent: r.finished ? p(share(r.late, r.closes)) : null,
        aiExactPercent: p(share(r.aiExact, r.aiPaired)),
      })),
      averageVelocity: r1(m.avg),
      velocityVariationPercent: p(m.cv),
      next3SprintsSP80: m.forecast ? [m.forecast.low, m.forecast.high] : null,
      backlog: backlog?.status === 'ok' ? { points: backlog.points, items: backlog.items } : null,
      lastTwoDaysPercent: p(lateShare),
      daysForMostItems85: r1(m.p85),
      similarDurations: m.similar
        ? { points: [m.similar.a.sp, m.similar.b.sp], medianDays: [r1(m.similar.a.med), r1(m.similar.b.med)] }
        : null,
      aiExactPercent: p(m.aiExact),
    };
  };

  const writeBrief = async () => {
    setBrief({ sig, status: 'loading' });
    setCopied(false);
    try {
      const res = await fetch(`${BACKEND}/api/metrics/projects/${projectId}/brief`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ locale, facts: facts() }),
      });
      const body = await res.json().catch(() => ({})) as { bullets?: string[]; error?: string };
      if (!res.ok || !body.bullets?.length) {
        setBrief({ sig, status: 'error', error: body.error === 'no_ai' ? t('mgrBriefNoAi') : t('mgrBriefFailed') });
        return;
      }
      setBrief({ sig, status: 'ok', bullets: body.bullets });
    } catch {
      setBrief({ sig, status: 'error', error: t('mgrBriefFailed') });
    }
  };

  const briefText = current?.bullets?.map(b => `• ${b}`).join('\n') ?? '';
  const sprintRange = m.list.length
    ? (m.list.length === 1 ? m.list[0].sprint.name : `${m.list[0].sprint.name} – ${m.list[m.list.length - 1].sprint.name}`)
    : '';
  const mailHref = `mailto:?subject=${encodeURIComponent(t('mgrBriefSubject', { board: boardName, sprints: sprintRange }))}&body=${encodeURIComponent(briefText)}`;

  // ── Charts ──
  const velocityData = [
    ...m.list.map(r => ({
      label: r.sprint.name,
      done: r.finished ? r.doneSP : null,
      running: r.finished ? null : r.doneSP,
      low: null as number | null,
      band: null as number | null,
      items: r.doneItems,
      kind: r.finished ? 'done' : 'running',
    })),
    ...(m.forecast ? [1, 2, 3].map(n => ({
      label: t('mgrNext', { n }),
      done: null, running: null,
      low: Math.round(m.forecast!.one[0]),
      band: Math.max(0, Math.round(m.forecast!.one[1]) - Math.round(m.forecast!.one[0])),
      items: 0,
      kind: 'forecast',
    })) : []),
  ];

  const names = m.list.map(r => r.sprint.name);
  const prefix = names.length > 1 ? names.reduce((p, n) => { let k = 0; while (k < p.length && p[k] === n[k]) k++; return p.slice(0, k); }) : '';
  const cutAt = prefix.lastIndexOf(' ') + 1;
  const tickOf = (label: string) => (cutAt > 0 && label.startsWith(prefix.slice(0, cutAt)) ? label.slice(cutAt) : label);

  const closingData = m.perBucket.map((n, k) => {
    const s = share(n, m.closes) ?? 0;
    const late = k >= m.buckets - 2;
    return { label: String(k + 1), share: s, n, late, text: late && s > 0 ? pct(s) : '' };
  });

  const durMax = Math.max(2, ...m.durGroups.map(g => g.p75), m.p85 ?? 0);
  const durScale = Math.ceil((durMax * 1.1) / 2) * 2;
  const durTicks = Array.from({ length: durScale / 2 + 1 }, (_, k) => k * 2).filter((v, k, all) => all.length <= 9 || k % 2 === 0);
  const at = (v: number) => `${(v / durScale) * 100}%`;

  const tableHead = [t('mgrColSprint'), t('mgrColDates'), t('mgrColDone'), t('mgrColItems'), t('mgrColAvg'), t('mgrColLeft'), t('mgrColLate'), t('mgrColAi')];
  const reportRows = [...m.list].reverse().map(r => [
    r.finished ? r.sprint.name : `${r.sprint.name} · ${t('mgrRunning')}`,
    dates(r.sprint),
    fmt(r.doneSP),
    String(r.doneItems),
    fmt1(r.doneItems ? r.doneSP / r.doneItems : null),
    fmt(r.leftSP),
    r.finished ? pct(share(r.late, r.closes)) : '–',
    pct(share(r.aiExact, r.aiPaired)),
  ]);
  const exportReport = () => downloadCsv(`sprint-report-${today}.csv`, tableHead, reportRows);

  const tooltipBox = 'rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-lg px-3 py-2 text-xs';

  return (
    <section className="space-y-5" aria-labelledby="mgr-title">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-2">
        {side}
        <h2 id="mgr-title" className="text-xl font-bold text-gray-900 dark:text-white">{t('mgrTitle')}</h2>
        <span className="text-sm text-gray-500 dark:text-slate-400">{sprintRange}</span>
        <span className="text-xs text-gray-500 dark:text-slate-400 basis-full">{t('mgrScope')}</span>
      </div>

      {/* Health */}
      <div className="grid sm:grid-cols-3 gap-4">
        <HealthCard
          title={t('mgrPredict')}
          status={health.predict}
          statusLabel={statusLabel(health.predict)}
          value={fmt1(m.avg)}
          unit={t('mgrPerSprint')}
          sub={m.cv != null
            ? t('mgrPredictSub', { min: fmt(Math.min(...m.vels)), max: fmt(Math.max(...m.vels)), cv: pct(m.cv) })
            : t('mgrNeedThree')}
          spark={m.vels}
          color={viz.a}
        />
        <HealthCard
          title={t('mgrLate')}
          status={health.late}
          statusLabel={statusLabel(health.late)}
          value={pct(lateShare)}
          sub={t('mgrLateSub')}
          spark={m.finished.filter(r => r.closes > 0).map(r => r.late / r.closes)}
          color={viz.a}
        />
        <HealthCard
          title={t('mgrAi')}
          status={health.ai}
          statusLabel={statusLabel(health.ai)}
          value={pct(m.aiExact)}
          sub={m.aiPaired ? t('mgrAiSub', { count: m.aiPaired }) : t('mgrAiNone')}
          spark={m.list.filter(r => r.aiPaired > 0).map(r => r.aiExact / r.aiPaired)}
          color={viz.a}
        />
      </div>

      {/* AI brief */}
      <div className={`${card} p-5 flex flex-wrap gap-5`}>
        <div className="flex-[999_1_28rem] min-w-0 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="w-8 h-8 rounded-lg bg-indigo-50 dark:bg-indigo-900/30 inline-flex items-center justify-center" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#4f46e5" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" />
              </svg>
            </span>
            <h3 className="text-base font-semibold text-gray-900 dark:text-white">{t('mgrBriefTitle')}</h3>
          </div>
          {current?.status === 'ok' && current.bullets ? (
            <ol className="list-decimal pl-5 space-y-2 text-sm leading-relaxed text-gray-800 dark:text-slate-200">
              {current.bullets.map((b, k) => {
                const colon = b.indexOf(':');
                return (
                  <li key={k}>
                    {colon > 0 && colon < 40 ? <><b>{b.slice(0, colon + 1)}</b>{b.slice(colon + 1)}</> : b}
                  </li>
                );
              })}
            </ol>
          ) : (
            <p className="text-sm text-gray-500 dark:text-slate-400">{current?.status === 'loading' ? t('mgrBriefWriting') : t('mgrBriefHint')}</p>
          )}
          {current?.status === 'error' && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{current.error}</p>}
          {current?.status === 'ok' && <p className="text-xs text-gray-500 dark:text-slate-400">{t('mgrBriefCheck')}</p>}
        </div>
        <div className="flex-[1_1_14rem] flex flex-col gap-2 rounded-xl bg-gray-50 dark:bg-slate-800/50 p-4 self-start">
          <button
            type="button"
            onClick={writeBrief}
            disabled={current?.status === 'loading' || m.list.length === 0}
            className="h-10 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-semibold disabled:opacity-50"
          >
            {current?.status === 'loading' ? t('mgrBriefWriting') : current?.status === 'ok' ? t('mgrBriefAgain') : t('mgrBriefWrite')}
          </button>
          {current?.status === 'ok' && (
            <>
              <button
                type="button"
                onClick={() => { navigator.clipboard?.writeText(briefText).then(() => setCopied(true)).catch(() => undefined); }}
                className="h-10 rounded-lg border border-gray-300 dark:border-slate-700 text-sm text-gray-700 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800"
              >
                {copied ? t('mgrBriefCopied') : t('mgrBriefCopy')}
              </button>
              <a href={mailHref} className="h-10 rounded-lg border border-gray-300 dark:border-slate-700 text-sm text-gray-700 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-800 inline-flex items-center justify-center">
                {t('mgrBriefMail')}
              </a>
            </>
          )}
        </div>
      </div>

      <div className="grid lg:grid-cols-2 gap-5">
        {/* Pace and forecast */}
        <ChartCard
          title={t('mgrVelTitle')}
          legend={
            <div className="space-y-2">
              {m.forecast
                ? <p className="text-lg font-semibold text-gray-900 dark:text-white">{t('mgrVelHeadline', { low: fmt(m.forecast.low), high: fmt(m.forecast.high) })} <span className="text-sm font-normal text-gray-500 dark:text-slate-400">{t('mgrVelHeadlineSub')}</span></p>
                : <p className="text-sm text-gray-500 dark:text-slate-400">{t('mgrNeedThree')}</p>}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <Legend
                  items={[[t('mgrVelDone'), viz.a], ...(m.list.some(r => !r.finished) ? [[t('mgrVelRunning'), light.run] as [string, string]] : []), ...(m.forecast ? [[t('mgrVelForecast'), light.low] as [string, string]] : [])]}
                  shape="rect"
                />
                {m.avg != null && m.finished.length > 0 && (
                  <span className="inline-flex items-center gap-1.5 text-xs text-gray-600 dark:text-slate-400">
                    <span className="w-4 border-t-2 border-dashed" style={{ borderColor: viz.ink2 }} />{t('mgrVelAvg', { avg: fmt1(m.avg) })}
                  </span>
                )}
              </div>
            </div>
          }
          tableLabels={[t('showTable'), t('showChart')]}
          table={<SimpleTable head={[t('mgrColSprint'), t('mgrColDone'), t('mgrColItems')]} rows={m.list.map(r => [r.finished ? r.sprint.name : `${r.sprint.name} · ${t('mgrRunning')}`, fmt(r.doneSP), r.doneItems])} />}
        >
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={velocityData} barCategoryGap="24%" margin={{ top: 16, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke={viz.grid} />
              <XAxis dataKey="label" tickFormatter={tickOf} interval={0} tick={{ fill: viz.ink2, fontSize: 11 }} axisLine={{ stroke: viz.axis }} tickLine={false} />
              <YAxis tick={{ fill: viz.ink2, fontSize: 12 }} axisLine={false} tickLine={false} width={36} />
              <Tooltip
                cursor={{ fill: viz.wash }}
                content={(p: TooltipContentProps) => {
                  const row = p.payload?.[0]?.payload as (typeof velocityData)[number] | undefined;
                  if (!p.active || !row) return null;
                  const value = row.kind === 'forecast'
                    ? t('mgrVelTipForecast', { low: fmt(row.low), high: fmt((row.low ?? 0) + (row.band ?? 0)) })
                    : `${fmt(row.done ?? row.running)} ${t('sp')} · ${t('itemsCount', { count: row.items })}${row.kind === 'running' ? ` · ${t('mgrRunning')}` : ''}`;
                  return <div className={tooltipBox}><div className="text-gray-500 dark:text-slate-400 mb-1">{row.label}</div><div className="font-semibold text-gray-900 dark:text-white tabular-nums">{value}</div></div>;
                }}
              />
              <Bar dataKey="done" stackId="v" fill={viz.a} radius={[4, 4, 0, 0]} maxBarSize={36} isAnimationActive={false} />
              <Bar dataKey="running" stackId="v" fill={light.run} radius={[4, 4, 0, 0]} maxBarSize={36} isAnimationActive={false} />
              <Bar dataKey="low" stackId="v" fill={light.low} maxBarSize={36} isAnimationActive={false} />
              <Bar dataKey="band" stackId="v" fill={light.band} stroke={viz.a} strokeDasharray="4 3" radius={[4, 4, 0, 0]} maxBarSize={36} isAnimationActive={false} />
              {m.avg != null && m.finished.length > 0 && (
                <ReferenceLine y={m.avg} stroke={viz.ink2} strokeDasharray="5 4" strokeWidth={1.5} />
              )}
            </BarChart>
          </ResponsiveContainer>
          {backlogLine && <p className="mt-3 text-sm text-gray-700 dark:text-slate-300 bg-gray-50 dark:bg-slate-800/50 rounded-lg px-3 py-2">{backlogLine}</p>}
        </ChartCard>

        {/* Closing day */}
        <ChartCard
          title={t('mgrCloseTitle')}
          legend={
            <div className="space-y-2">
              {m.closes > 0
                ? <p className="text-lg font-semibold text-gray-900 dark:text-white">{t('mgrCloseHeadline', { share: pct(lateShare) })} <span className="text-sm font-normal text-gray-500 dark:text-slate-400">{t('mgrCloseSub', { share: pct(share(m.firstHalf, m.closes)) })}</span></p>
                : <p className="text-sm text-gray-500 dark:text-slate-400">{t('mgrCloseNone')}</p>}
              <Legend items={[[t('mgrCloseLast'), viz.a], [t('mgrCloseOther'), light.run]]} shape="rect" />
            </div>
          }
          tableLabels={[t('showTable'), t('showChart')]}
          table={<SimpleTable head={[t('mgrCloseDayCol'), t('items'), '%']} rows={closingData.map(d => [d.label, d.n, pct(d.share)])} />}
        >
          <ResponsiveContainer width="100%" height={240}>
            <BarChart data={closingData} barCategoryGap="20%" margin={{ top: 20, right: 8, bottom: 0, left: 0 }}>
              <CartesianGrid vertical={false} stroke={viz.grid} />
              <XAxis dataKey="label" tick={{ fill: viz.ink2, fontSize: 12 }} axisLine={{ stroke: viz.axis }} tickLine={false} />
              <YAxis tickFormatter={(v: number) => pct(v)} tick={{ fill: viz.ink2, fontSize: 12 }} axisLine={false} tickLine={false} width={44} />
              <Tooltip
                cursor={{ fill: viz.wash }}
                content={(p: TooltipContentProps) => {
                  const row = p.payload?.[0]?.payload as (typeof closingData)[number] | undefined;
                  return (
                    <ChartTooltip
                      active={p.active}
                      title={row ? t('mgrCloseDay', { n: row.label }) : ''}
                      rows={row ? [{ color: row.late ? viz.a : light.run, name: t('itemsCount', { count: row.n }), value: pct(row.share) }] : []}
                    />
                  );
                }}
              />
              <Bar dataKey="share" radius={[4, 4, 0, 0]} maxBarSize={30} isAnimationActive={false}>
                {closingData.map(d => <Cell key={d.label} fill={d.late ? viz.a : light.run} />)}
                <LabelList dataKey="text" position="top" fill={viz.ink2} fontSize={11} />
              </Bar>
            </BarChart>
          </ResponsiveContainer>
          <p className="mt-3 text-sm text-gray-700 dark:text-slate-300 bg-gray-50 dark:bg-slate-800/50 rounded-lg px-3 py-2">
            {t('mgrCloseAdvice')}{m.after > 0 && <> {t('mgrCloseAfter', { count: m.after })}</>}
          </p>
        </ChartCard>

        {/* Points and duration: full width */}
        <div className="lg:col-span-2 min-w-0">
        <ChartCard
          title={t('mgrDurTitle')}
          legend={
            <div className="space-y-2">
              {m.p85 != null
                ? <p className="text-lg font-semibold text-gray-900 dark:text-white">{t('mgrDurHeadline', { days: fmt(Math.ceil(m.p85)) })}</p>
                : <p className="text-sm text-gray-500 dark:text-slate-400">{t('mgrDurNone')}</p>}
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-gray-600 dark:text-slate-400">
                <span className="inline-flex items-center gap-1.5"><span className="w-4 h-2.5 rounded-sm" style={{ background: light.box }} />{t('mgrDurMid')}</span>
                <span className="inline-flex items-center gap-1.5"><span className="w-2.5 h-2.5 rounded-full" style={{ background: viz.a }} />{t('mgrDurMedian')}</span>
                {m.p85 != null && <span className="inline-flex items-center gap-1.5"><span className="h-3 border-l-2 border-dashed" style={{ borderColor: viz.ink2 }} />{t('mgrDurP85')}</span>}
              </div>
            </div>
          }
          tableLabels={[t('showTable'), t('showChart')]}
          table={<SimpleTable head={[t('sp'), t('items'), '25%', t('mgrDurMedian'), '75%']} rows={m.durGroups.map(g => [fmt(g.sp), g.n, fmt(g.p25), fmt(g.med), fmt(g.p75)])} />}
        >
          {m.durGroups.length === 0 ? (
            <p className="text-sm text-gray-500 dark:text-slate-400 py-8 text-center">{m.durations ? t('mgrDurFew') : t('mgrDurNone')}</p>
          ) : (
            <div>
              <div className="relative space-y-1.5">
                {m.durGroups.map(g => {
                  const hot = !!m.similar && (g.sp === m.similar.a.sp || g.sp === m.similar.b.sp);
                  return (
                    <div key={g.sp} className={`flex items-center gap-2 h-8 rounded-lg ${hot ? 'bg-amber-50 dark:bg-amber-900/20' : ''}`}>
                      <span className="w-12 text-right text-xs font-semibold text-gray-700 dark:text-slate-300">{fmt(g.sp)} {t('sp')}</span>
                      <div className="flex-1 relative h-8" title={t('mgrDurTip', { sp: fmt(g.sp), n: g.n, low: fmt(g.p25), high: fmt(g.p75), med: fmt(g.med) })}>
                        <div className="absolute top-2.5 h-3 rounded" style={{ left: at(g.p25), width: `calc(${at(g.p75)} - ${at(g.p25)})`, minWidth: 3, background: light.box }} />
                        <div className="absolute top-2 w-3.5 h-3.5 rounded-full border-2" style={{ left: `calc(${at(g.med)} - 7px)`, background: viz.a, borderColor: viz.surface }} />
                      </div>
                      <span className="w-20 text-xs text-gray-600 dark:text-slate-400 tabular-nums">{t('mgrDurMed', { days: fmt(g.med) })}</span>
                    </div>
                  );
                })}
                {m.p85 != null && (
                  <div className="absolute top-0 bottom-0 left-14 right-[5.5rem] pointer-events-none" aria-hidden="true">
                    <div className="absolute top-0 bottom-0 border-l-2 border-dashed" style={{ left: at(m.p85), borderColor: viz.ink2 }} />
                  </div>
                )}
              </div>
              <div className="relative h-5 mt-1 ml-14 mr-[5.5rem] text-[11px] text-gray-500 dark:text-slate-400" aria-hidden="true">
                {durTicks.map(v => <span key={v} className="absolute -translate-x-1/2" style={{ left: at(v) }}>{v}</span>)}
              </div>
              <p className="text-[11px] text-gray-500 dark:text-slate-400 text-right mr-[5.5rem]">{t('mgrDurAxis')}</p>
            </div>
          )}
          {(m.similar || m.noStart > 0) && (
            <p className="mt-3 text-sm text-amber-900 dark:text-amber-200 bg-amber-50 dark:bg-amber-900/20 rounded-lg px-3 py-2">
              {m.similar && t('mgrDurSimilar', { a: fmt(m.similar.a.sp), b: fmt(m.similar.b.sp), ma: fmt(m.similar.a.med), mb: fmt(m.similar.b.med) })}
              {m.similar && m.noStart > 0 && ' '}
              {m.noStart > 0 && t('mgrDurNoStart', { count: m.noStart })}
            </p>
          )}
        </ChartCard>
        </div>
      </div>

      {/* Sprint report */}
      <div className={`${card} p-5 space-y-3`}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-base font-semibold text-gray-900 dark:text-white">{t('mgrReportTitle')}</h3>
          <button type="button" onClick={exportReport} className="px-3 py-1.5 rounded-lg border border-gray-300 dark:border-slate-700 text-xs text-gray-700 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-800">
            {t('exportCsv')}
          </button>
        </div>
        <div className="overflow-x-auto rounded-xl border border-gray-200 dark:border-slate-800">
          <table className="w-full text-sm min-w-[46rem]">
            <thead className="bg-gray-50 dark:bg-slate-800/50">
              <tr>
                {tableHead.map((h, i) => (
                  <th key={h} scope="col" className={`px-4 py-2 font-semibold text-gray-600 dark:text-slate-400 whitespace-nowrap ${i < 2 ? 'text-left' : 'text-right'}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
              {reportRows.map((r, ri) => (
                <tr key={ri}>
                  {r.map((c, ci) => (ci === 0
                    ? <th key={ci} scope="row" className="px-4 py-2 text-left font-semibold text-gray-800 dark:text-slate-200 whitespace-nowrap">{c}</th>
                    : <td key={ci} className={`px-4 py-2 whitespace-nowrap ${ci === 1 ? 'text-left text-gray-500 dark:text-slate-400' : 'text-right tabular-nums text-gray-700 dark:text-slate-300'}`}>{c}</td>))}
                </tr>
              ))}
            </tbody>
            {m.finished.length > 1 && (
              <tfoot className="bg-gray-50 dark:bg-slate-800/50 border-t border-gray-200 dark:border-slate-800">
                <tr>
                  <th scope="row" className="px-4 py-2 text-left font-bold text-gray-900 dark:text-white">{t('mgrTotal', { count: m.finished.length })}</th>
                  <td className="px-4 py-2 text-gray-500 dark:text-slate-400">{t('mgrFinishedOnly')}</td>
                  <td className="px-4 py-2 text-right font-bold tabular-nums">{fmt(m.doneSP)}</td>
                  <td className="px-4 py-2 text-right font-bold tabular-nums">{m.doneItems}</td>
                  <td className="px-4 py-2 text-right font-bold tabular-nums">{fmt1(m.doneItems ? m.doneSP / m.doneItems : null)}</td>
                  <td className="px-4 py-2 text-right font-bold tabular-nums">{fmt(m.finished.reduce((s, r) => s + r.leftSP, 0))}</td>
                  <td className="px-4 py-2 text-right font-bold tabular-nums">{pct(lateShare)}</td>
                  <td className="px-4 py-2 text-right font-bold tabular-nums">{pct(m.aiExact)}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
        <p className="text-xs text-gray-500 dark:text-slate-400">{t('mgrReportNote')}</p>
      </div>

      {/* Highlights */}
      {m.finished.length > 0 && (
        <div className="space-y-3">
          <h3 className="text-base font-semibold text-gray-900 dark:text-white">{t('mgrCardsTitle')}</h3>
          <div className="flex flex-wrap gap-4">
            <div className="flex-1 basis-56 min-w-0 rounded-2xl bg-indigo-950 text-white p-5 flex flex-col gap-1">
              <span className="text-sm text-indigo-200">{t('mgrCardDone', { count: m.finished.length })}</span>
              <span className="text-3xl font-bold">{t('mgrCardDoneValue', { count: m.doneItems })}</span>
              <span className="text-sm text-indigo-100">{t('mgrCardDoneSub', { sp: fmt(m.doneSP), avg: fmt1(m.avg) })}</span>
            </div>
            {m.best && (
              <div className={`${card} flex-1 basis-56 min-w-0 p-5 flex flex-col gap-1`}>
                <span className="text-sm text-gray-500 dark:text-slate-400">{t('mgrCardBest')}</span>
                <span className="text-3xl font-bold text-gray-900 dark:text-white truncate">{m.best.sprint.name}</span>
                <span className="text-sm text-gray-700 dark:text-slate-300">{t('mgrCardBestSub', { sp: fmt(m.best.doneSP), count: m.best.doneItems })}</span>
              </div>
            )}
            {m.aiBest && (
              <div className={`${card} flex-1 basis-56 min-w-0 p-5 flex flex-col gap-1`}>
                <span className="text-sm text-gray-500 dark:text-slate-400">{t('mgrCardAi')}</span>
                <span className="text-3xl font-bold text-gray-900 dark:text-white truncate">{m.aiBest.type}</span>
                <span className="text-sm text-gray-700 dark:text-slate-300">{t('mgrCardAiSub', { exact: pct(m.aiBest.exact), count: m.aiBest.n })}</span>
              </div>
            )}
            {m.longest && (
              <div className={`${card} flex-1 basis-56 min-w-0 p-5 flex flex-col gap-1`}>
                <span className="text-sm text-gray-500 dark:text-slate-400">{t('mgrCardLongest')}</span>
                <span className="text-3xl font-bold text-gray-900 dark:text-white">{t('mgrCardLongestValue', { days: fmt(Math.round(m.longest.days)) })}</span>
                <a href={m.longest.item.url} target="_blank" rel="noreferrer" className="text-sm text-indigo-600 dark:text-indigo-400 hover:underline truncate" title={m.longest.item.title}>
                  #{m.longest.item.workItemId} · {fmt(m.longest.sp)} {t('sp')} · {m.longest.item.title}
                </a>
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
