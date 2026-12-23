'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  ResponsiveContainer, BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip,
} from 'recharts';
import type { TooltipContentProps } from 'recharts';
import { useTheme } from './ThemeProvider';
import {
  VIZ, card, inputClass, mean, median, isoDay, addDays, addYears, daysBetween,
  Field, Notice, SideBadge, Legend, ChartTooltip, ChartCard, Segmented, SimpleTable, Collapsible, MultiSelect, Tile,
} from './metrics/parts';
import ItemsTable, { ItemRow } from './metrics/ItemsTable';
import PokerSection, { EstimationItem, EstimationResponse } from './metrics/PokerSection';

const BACKEND = process.env.NEXT_PUBLIC_BACKEND_URL ?? '';

// ── API shapes ───────────────────────────────────────────────────────────────

export interface MetricsProject {
  id: string;
  name: string;
  display_name: string | null;
  organization: string;
  team: string | null;
  hasPat?: boolean;
}

interface WorkItemTypeOption {
  name: string;
  color: string | null;
  states: Array<{ name: string; category: string | null; color: string | null }>;
}

/** GET /api/metrics/projects/:id/board: story-pointed items on the team's board. */
interface BoardItem {
  workItemId: number;
  title: string;
  url: string;
  type: string;
  state: string;
  storyPoints: number;
  createdDate: string | null;
  closedDate: string | null;
  iterationPath: string | null;
  iterationName: string | null;
  iterationStart: string | null;
}

interface BoardResponse {
  range: { from: string; to: string; basis: Basis };
  items: BoardItem[];
  truncated: boolean;
  excludedStates: string[];
  options: { workItemTypes: WorkItemTypeOption[] };
}

// ── Periods ──────────────────────────────────────────────────────────────────

type Basis = 'iteration' | 'closed' | 'created';
type Preset = 'thisYear' | 'lastYear' | 'last180' | 'last90' | 'custom' | 'sameAsA' | 'yearBefore' | 'previous';
type SideKey = 'A' | 'B';

const PRESETS_A: Preset[] = ['thisYear', 'lastYear', 'last180', 'last90', 'custom'];
const PRESETS_B: Preset[] = ['yearBefore', 'previous', 'sameAsA', 'thisYear', 'lastYear', 'last180', 'last90', 'custom'];
const BASES: Basis[] = ['iteration', 'closed', 'created'];
const STATE_CATEGORY_ORDER = ['Proposed', 'InProgress', 'Resolved', 'Completed'];

interface Side { boards: string[]; preset: Preset; from: string; to: string }
interface Range { from: string; to: string }

function resolveRange(side: Side, a: Range | null, today: Date): Range | null {
  const y = today.getFullYear();
  switch (side.preset) {
    case 'thisYear': return { from: `${y}-01-01`, to: `${y}-12-31` };
    case 'lastYear': return { from: `${y - 1}-01-01`, to: `${y - 1}-12-31` };
    case 'last90': return { from: isoDay(new Date(+today - 89 * 864e5)), to: isoDay(today) };
    case 'last180': return { from: isoDay(new Date(+today - 179 * 864e5)), to: isoDay(today) };
    case 'sameAsA': return a;
    case 'yearBefore': return a && { from: addYears(a.from, -1), to: addYears(a.to, -1) };
    case 'previous': {
      if (!a) return null;
      const len = daysBetween(a.from, a.to) + 1;
      return { from: addDays(a.from, -len), to: addDays(a.from, -1) };
    }
    case 'custom': return side.from && side.to && side.from <= side.to ? { from: side.from, to: side.to } : null;
  }
}

function itemDate(i: { iterationStart: string | null; closedDate: string | null; createdDate: string | null }, basis: Basis): string | null {
  const v = basis === 'iteration' ? i.iterationStart : basis === 'closed' ? i.closedDate : i.createdDate;
  return v ? v.slice(0, 10) : null;
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const h = setTimeout(() => setV(value), ms);
    return () => clearTimeout(h);
  }, [value, ms]);
  return v;
}

type Load<T> = { status: 'loading' } | { status: 'ok'; data: T } | { status: 'error'; error: string };
interface BoardRequest { key: string; id: string; from: string; to: string; basis: Basis }
interface SideItem extends BoardItem { key: string }

const boardKey = (id: string, basis: Basis, r: Range) => `${id}|${basis}|${r.from}|${r.to}`;

function statsOf(items: SideItem[]) {
  const sp = items.map(i => i.storyPoints);
  return { count: sp.length, total: sp.reduce((s, x) => s + x, 0), avg: mean(sp), median: median(sp) };
}

// ── Component ────────────────────────────────────────────────────────────────

interface Props {
  projectId: string;
  projects: MetricsProject[];
  locale: string;
}

export default function EstimationMetricsClient({ projectId, projects, locale }: Props) {
  const t = useTranslations('metrics');
  const { theme } = useTheme();
  const viz = VIZ[theme === 'light' ? 'light' : 'dark'];
  const today = useMemo(() => new Date(), []);

  const projectById = useMemo(() => new Map(projects.map(p => [p.id, p])), [projects]);
  const boardLabel = useCallback((id: string) => {
    const p = projectById.get(id);
    return p ? (p.display_name || p.name) : id;
  }, [projectById]);

  // ── Filters ──
  const [sideA, setSideA] = useState<Side>({ boards: [projectId], preset: 'thisYear', from: '', to: '' });
  const [sideB, setSideB] = useState<Side>({ boards: [projectId], preset: 'yearBefore', from: '', to: '' });
  const [compare, setCompare] = useState(false);
  const [basis, setBasis] = useState<Basis>('iteration');
  const [types, setTypes] = useState<string[]>([]);
  const [states, setStates] = useState<string[]>([]);
  const [trendGroup, setTrendGroup] = useState<'month' | 'sprint'>('month');
  const [itemsOpen, setItemsOpen] = useState(false);
  const [itemsSide, setItemsSide] = useState<SideKey>('A');
  const [pokerOpen, setPokerOpen] = useState(false);
  const [pokerSide, setPokerSide] = useState<SideKey>('A');

  const rangeA = useMemo(() => resolveRange(sideA, null, today), [sideA, today]);
  const rangeB = useMemo(() => (compare ? resolveRange(sideB, rangeA, today) : null), [compare, sideB, rangeA, today]);

  // ── Formatting ──
  const nf = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }), [locale]);
  const nf1 = useMemo(() => new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }), [locale]);
  const pf = useMemo(() => new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }), [locale]);
  const pfSigned = useMemo(() => new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0, signDisplay: 'exceptZero' }), [locale]);
  const fmt = useCallback((v: number | null) => (v == null ? '–' : nf.format(v)), [nf]);
  const fmt1 = useCallback((v: number | null) => (v == null ? '–' : nf1.format(v)), [nf1]);
  const pct = useCallback((v: number | null) => (v == null ? '–' : pf.format(v)), [pf]);
  const fmtDate = useCallback((iso: string | null) => (iso ? new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString(locale) : '–'), [locale]);
  const rangeLabel = useCallback((r: Range | null) => {
    if (!r) return '–';
    if (r.from.endsWith('-01-01') && r.to.endsWith('-12-31') && r.from.slice(0, 4) === r.to.slice(0, 4)) return r.from.slice(0, 4);
    return `${fmtDate(r.from)} – ${fmtDate(r.to)}`;
  }, [fmtDate]);
  const delta = (a: number | null, b: number | null, unit = '') => {
    if (a == null || b == null) return undefined;
    const d = a - b;
    const sign = d > 0 ? '+' : d < 0 ? '−' : '±';
    return `${sign}${nf.format(Math.abs(d))}${unit}${b ? ` (${pfSigned.format(d / b)})` : ''}`;
  };

  // ── Board data: one request per board and period, debounced while dates are typed ──
  const [boardLoads, setBoardLoads] = useState<Record<string, Load<BoardResponse>>>({});
  const started = useRef(new Set<string>());
  const forceRefresh = useRef(false);
  const [reloadTick, setReloadTick] = useState(0);

  const requestSig = useMemo(() => {
    const list: BoardRequest[] = [];
    const add = (boards: string[], r: Range | null) => {
      if (!r) return;
      for (const id of boards) {
        const key = boardKey(id, basis, r);
        if (!list.some(x => x.key === key)) list.push({ key, id, from: r.from, to: r.to, basis });
      }
    };
    add(sideA.boards, rangeA);
    if (compare) add(sideB.boards, rangeB);
    return JSON.stringify(list);
  }, [sideA.boards, sideB.boards, rangeA, rangeB, compare, basis]);
  const debouncedSig = useDebounced(requestSig, 350);

  useEffect(() => {
    const refresh = forceRefresh.current;
    forceRefresh.current = false;
    for (const r of JSON.parse(debouncedSig) as BoardRequest[]) {
      if (started.current.has(r.key)) continue;
      started.current.add(r.key);
      setBoardLoads(s => ({ ...s, [r.key]: { status: 'loading' } }));
      const qs = new URLSearchParams({ from: r.from, to: r.to, basis: r.basis });
      if (refresh) qs.set('refresh', '1');
      fetch(`${BACKEND}/api/metrics/projects/${r.id}/board?${qs}`, { credentials: 'include' })
        .then(async res => {
          const body = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
          return body as BoardResponse;
        })
        .then(data => setBoardLoads(s => ({ ...s, [r.key]: { status: 'ok', data } })))
        .catch((err: Error) => {
          started.current.delete(r.key); // a later visit may try again
          setBoardLoads(s => ({ ...s, [r.key]: { status: 'error', error: err.message } }));
        });
    }
  }, [debouncedSig, reloadTick]);

  const boardError = useCallback((id: string, error: string) => {
    const board = boardLabel(id);
    if (error === 'no_pat') return t('errNoPat', { board });
    if (error === 'range_too_long') return t('errRangeTooLong');
    return t('errBoard', { board });
  }, [boardLabel, t]);

  /** One side's items from all its boards; the same ADO item on two boards counts once. */
  const collect = useCallback((boards: string[], r: Range | null) => {
    const byKey = new Map<string, SideItem>();
    const errors: string[] = [];
    let loading = false;
    let truncated = false;
    if (!r) return { items: [] as SideItem[], errors, loading, truncated };
    for (const id of boards) {
      const load = boardLoads[boardKey(id, basis, r)];
      if (!load || load.status === 'loading') { loading = true; continue; }
      if (load.status === 'error') { errors.push(boardError(id, load.error)); continue; }
      truncated ||= load.data.truncated;
      const org = (projectById.get(id)?.organization ?? id).toLowerCase();
      for (const it of load.data.items) {
        const key = `${org}|${it.workItemId}`;
        if (!byKey.has(key)) byKey.set(key, { ...it, key });
      }
    }
    return { items: Array.from(byKey.values()), errors, loading, truncated };
  }, [boardLoads, basis, projectById, boardError]);

  const rawA = useMemo(() => collect(sideA.boards, rangeA), [collect, sideA.boards, rangeA]);
  const rawB = useMemo(() => (compare ? collect(sideB.boards, rangeB) : null), [collect, compare, sideB.boards, rangeB]);

  // Filter options from the ADO processes of every loaded board
  const typeDefs = useMemo(() => {
    const byName = new Map<string, WorkItemTypeOption>();
    for (const load of Object.values(boardLoads)) {
      if (load.status !== 'ok') continue;
      for (const d of load.data.options.workItemTypes) if (!byName.has(d.name)) byName.set(d.name, d);
    }
    return Array.from(byName.values());
  }, [boardLoads]);

  const allItems = useMemo(() => [...rawA.items, ...(rawB?.items ?? [])], [rawA, rawB]);

  const typeOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const i of allItems) counts.set(i.type, (counts.get(i.type) ?? 0) + 1);
    const names = new Set([...counts.keys(), ...typeDefs.map(d => d.name)]);
    return Array.from(names)
      .map(name => ({ value: name, label: name, count: counts.get(name) ?? 0 }))
      .filter(o => o.count > 0 || types.includes(o.value))
      .sort((a, b) => (b.count - a.count) || a.label.localeCompare(b.label, locale));
  }, [allItems, typeDefs, types, locale]);

  const stateOptions = useMemo(() => {
    const category = new Map<string, string | null>();
    for (const d of typeDefs) {
      if (types.length > 0 && !types.includes(d.name)) continue;
      for (const st of d.states) if (st.category !== 'Removed' && !category.has(st.name)) category.set(st.name, st.category);
    }
    const counts = new Map<string, number>();
    for (const i of allItems) {
      if (types.length > 0 && !types.includes(i.type)) continue;
      counts.set(i.state, (counts.get(i.state) ?? 0) + 1);
      if (!category.has(i.state)) category.set(i.state, null);
    }
    const rank = (c: string | null) => { const r = STATE_CATEGORY_ORDER.indexOf(c ?? ''); return r === -1 ? 99 : r; };
    return Array.from(category.entries())
      .map(([name, cat]) => ({ value: name, label: name, count: counts.get(name) ?? 0, cat }))
      .sort((a, b) => (rank(a.cat) - rank(b.cat)) || a.label.localeCompare(b.label, locale));
  }, [typeDefs, allItems, types, locale]);

  const passes = useCallback((type: string | null, state: string | null) =>
    (types.length === 0 || types.includes(type ?? '')) && (states.length === 0 || states.includes(state ?? '')),
  [types, states]);

  const itemsA = useMemo(() => rawA.items.filter(i => passes(i.type, i.state)), [rawA, passes]);
  const itemsB = useMemo(() => rawB?.items.filter(i => passes(i.type, i.state)) ?? [], [rawB, passes]);

  // ── Figures ──
  const sA = useMemo(() => statsOf(itemsA), [itemsA]);
  const sB = useMemo(() => statsOf(itemsB), [itemsB]);

  const sameBoards = sideA.boards.length === sideB.boards.length && sideA.boards.every(b => sideB.boards.includes(b));
  const sameRange = rangeA?.from === rangeB?.from && rangeA?.to === rangeB?.to;
  const sideName = (key: SideKey) => {
    const side = key === 'A' ? sideA : sideB;
    const parts: string[] = [];
    if (!sameBoards) {
      const names = side.boards.map(boardLabel);
      parts.push(names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', '));
    }
    if (!sameRange) parts.push(rangeLabel(key === 'A' ? rangeA : rangeB));
    return parts.length ? `${key} · ${parts.join(' · ')}` : key;
  };
  const nameA = compare ? sideName('A') : t('team');
  const nameB = sideName('B');

  const distribution = useMemo(() => {
    const values = new Set<number>();
    const ca = new Map<number, number>();
    const cb = new Map<number, number>();
    for (const i of itemsA) { values.add(i.storyPoints); ca.set(i.storyPoints, (ca.get(i.storyPoints) ?? 0) + 1); }
    for (const i of itemsB) { values.add(i.storyPoints); cb.set(i.storyPoints, (cb.get(i.storyPoints) ?? 0) + 1); }
    // Comparing: shares, since the two sides rarely hold the same number of items
    const share = (n: number, total: number) => (total ? Number(((n / total) * 100).toFixed(1)) : 0);
    return Array.from(values).sort((x, y) => x - y).map(v => ({
      label: nf.format(v),
      a: compare ? share(ca.get(v) ?? 0, itemsA.length) : ca.get(v) ?? 0,
      b: share(cb.get(v) ?? 0, itemsB.length),
      aN: ca.get(v) ?? 0,
      bN: cb.get(v) ?? 0,
    }));
  }, [itemsA, itemsB, compare, nf]);

  const trend = useMemo(() => {
    const groups = new Map<string, { label: string; order: string; a: number[]; b: number[] }>();
    const put = (i: SideItem, side: 'a' | 'b') => {
      let key: string, label: string, order: string;
      if (trendGroup === 'month') {
        const d = itemDate(i, basis);
        if (!d) return;
        key = d.slice(0, 7);
        order = key;
        label = new Date(`${key}-01T00:00:00`).toLocaleDateString(locale, { month: 'short', year: '2-digit' });
      } else {
        if (!i.iterationName) return;
        key = (i.iterationPath ?? i.iterationName).toLowerCase();
        label = i.iterationName;
        order = i.iterationStart ?? `~${i.iterationName}`;
      }
      const g = groups.get(key) ?? { label, order, a: [], b: [] };
      g[side].push(i.storyPoints);
      groups.set(key, g);
    };
    itemsA.forEach(i => put(i, 'a'));
    itemsB.forEach(i => put(i, 'b'));
    const r2 = (v: number | null) => (v == null ? null : Number(v.toFixed(2)));
    return Array.from(groups.values())
      .sort((x, y) => x.order.localeCompare(y.order))
      .map(g => ({ label: g.label, a: r2(mean(g.a)), b: r2(mean(g.b)), aN: g.a.length, bN: g.b.length }));
  }, [itemsA, itemsB, trendGroup, basis, locale]);

  const byType = useMemo(() => {
    const groups = new Map<string, { a: number[]; b: number[] }>();
    for (const i of itemsA) { const g = groups.get(i.type) ?? { a: [], b: [] }; g.a.push(i.storyPoints); groups.set(i.type, g); }
    for (const i of itemsB) { const g = groups.get(i.type) ?? { a: [], b: [] }; g.b.push(i.storyPoints); groups.set(i.type, g); }
    return Array.from(groups.entries())
      .map(([type, g]) => ({ type, aN: g.a.length, aAvg: mean(g.a), bN: g.b.length, bAvg: mean(g.b) }))
      .sort((x, y) => (y.aN + y.bN) - (x.aN + x.bN));
  }, [itemsA, itemsB]);

  const itemRows = (items: SideItem[]): ItemRow[] => items.map(i => ({
    key: i.key,
    id: i.workItemId,
    title: i.title,
    url: i.url,
    type: i.type,
    state: i.state,
    sprint: i.iterationName,
    sprintOrder: i.iterationStart,
    date: itemDate(i, basis),
    values: [i.storyPoints],
  }));

  // ── AI vs team (poker): loaded only when the section is opened ──
  const [pokerLoads, setPokerLoads] = useState<Record<string, Load<EstimationResponse>>>({});
  const pokerStarted = useRef(new Set<string>());
  const pokerKey: SideKey = compare ? pokerSide : 'A';
  const pokerBoards = pokerKey === 'A' ? sideA.boards : sideB.boards;
  const pokerRange = pokerKey === 'A' ? rangeA : rangeB;
  const pokerBoardsSig = pokerBoards.join(',');

  useEffect(() => {
    if (!pokerOpen) return;
    for (const id of pokerBoardsSig.split(',').filter(Boolean)) {
      if (pokerStarted.current.has(id)) continue;
      pokerStarted.current.add(id);
      setPokerLoads(s => ({ ...s, [id]: { status: 'loading' } }));
      fetch(`${BACKEND}/api/metrics/projects/${id}/estimation`, { credentials: 'include' })
        .then(async res => {
          const body = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
          return body as EstimationResponse;
        })
        .then(data => setPokerLoads(s => ({ ...s, [id]: { status: 'ok', data } })))
        .catch((err: Error) => {
          pokerStarted.current.delete(id);
          setPokerLoads(s => ({ ...s, [id]: { status: 'error', error: err.message } }));
        });
    }
  }, [pokerOpen, pokerBoardsSig, reloadTick]);

  const poker = useMemo(() => {
    const byKey = new Map<string, EstimationItem>();
    const errors: string[] = [];
    const shared = new Map<string, string>();
    let loading = false;
    let notVerified = false;
    for (const id of pokerBoards) {
      const load = pokerLoads[id];
      if (!load || load.status === 'loading') { loading = true; continue; }
      if (load.status === 'error') { errors.push(t('errBoard', { board: boardLabel(id) })); continue; }
      const d = load.data;
      if (!d.sharing.verified) notVerified = true;
      for (const p of d.sharing.projects) shared.set(p.id, `${p.label}${p.ownerName ? ` · ${p.ownerName}` : ''}`);
      const org = d.project.organization.toLowerCase();
      for (const i of d.items) {
        const key = `${org}|${i.workItemId}`;
        const prev = byKey.get(key);
        if (!prev || i.scoredAt > prev.scoredAt) byKey.set(key, i);
      }
    }
    const items = Array.from(byKey.values()).filter(i => {
      if (!passes(i.type, i.state)) return false;
      if (!pokerRange) return false;
      const d = itemDate(i, basis);
      return !!d && d >= pokerRange.from && d <= pokerRange.to;
    });
    return { items, errors, loading, notVerified, sharedNames: Array.from(shared.values()) };
  }, [pokerBoards, pokerLoads, pokerRange, basis, passes, boardLabel, t]);

  const pokerItemDate = useCallback((i: EstimationItem) => itemDate(i, basis), [basis]);

  // ── Actions ──
  const refresh = () => {
    started.current.clear();
    pokerStarted.current.clear();
    forceRefresh.current = true;
    setBoardLoads({});
    setPokerLoads({});
    setReloadTick(x => x + 1);
  };

  const setPreset = (key: SideKey, preset: Preset) => {
    const set = key === 'A' ? setSideA : setSideB;
    const current = key === 'A' ? rangeA : rangeB;
    // Switching to a custom range starts from the dates on screen
    set(s => ({ ...s, preset, from: preset === 'custom' ? current?.from ?? s.from : s.from, to: preset === 'custom' ? current?.to ?? s.to : s.to }));
  };
  const setDate = (key: SideKey, field: 'from' | 'to', value: string) => {
    const set = key === 'A' ? setSideA : setSideB;
    const current = key === 'A' ? rangeA : rangeB;
    set(s => ({ ...s, preset: 'custom', from: current?.from ?? s.from, to: current?.to ?? s.to, [field]: value }));
  };
  const toggleCompare = () => {
    if (!compare) setSideB(s => ({ ...s, boards: sideA.boards }));
    setCompare(c => !c);
  };

  const boardOptions = projects.map(p => ({
    value: p.id,
    label: p.display_name || p.name,
    hint: [p.organization, p.team].filter(Boolean).join(' · ') + (p.hasPat === false ? ` · ${t('noPat')}` : ''),
    disabled: p.hasPat === false,
  }));

  const loading = rawA.loading || !!rawB?.loading;
  const errors = [...rawA.errors, ...(rawB?.errors ?? [])];
  const truncated = rawA.truncated || !!rawB?.truncated;
  const hasFilters = types.length > 0 || states.length > 0;
  const current = projectById.get(projectId);

  // ── Headline: the one sentence a manager reads ──
  let headline: string | null = null;
  if (!compare && sA.count > 0) {
    headline = t('headline', { avg: fmt1(sA.avg), count: sA.count, total: fmt(sA.total) });
  } else if (compare && sA.avg != null && sB.avg != null) {
    const change = sB.avg ? (sA.avg - sB.avg) / sB.avg : 0;
    const dir = Math.abs(change) < 0.005 ? 'same' : change > 0 ? 'up' : 'down';
    headline = t('headlineCompare', { a: fmt1(sA.avg), b: fmt1(sB.avg), pct: pf.format(Math.abs(change)), dir });
  }

  const sideRow = (key: SideKey) => {
    const side = key === 'A' ? sideA : sideB;
    const range = key === 'A' ? rangeA : rangeB;
    const set = key === 'A' ? setSideA : setSideB;
    return (
      <div className="flex flex-wrap items-end gap-3">
        {compare && <div className="h-[38px] flex items-center"><SideBadge side={key} viz={viz} /></div>}
        <Field label={t('boards')} group>
          <MultiSelect
            options={boardOptions}
            selected={side.boards}
            onChange={boards => set(s => ({ ...s, boards }))}
            allLabel={t('all')}
            selectedLabel={n => t('boardsSelected', { count: n })}
            required
            width="w-80"
          />
        </Field>
        <Field label={t('period')}>
          <select value={side.preset} onChange={e => setPreset(key, e.target.value as Preset)} className={inputClass}>
            {(key === 'A' ? PRESETS_A : PRESETS_B).map(p => (
              <option key={p} value={p}>{t(`preset_${p}`, { year: today.getFullYear() - (p === 'lastYear' ? 1 : 0) })}</option>
            ))}
          </select>
        </Field>
        <Field label={t('from')}>
          <input type="date" value={range?.from ?? side.from} onChange={e => setDate(key, 'from', e.target.value)} className={inputClass} />
        </Field>
        <Field label={t('to')}>
          <input type="date" value={range?.to ?? side.to} onChange={e => setDate(key, 'to', e.target.value)} className={inputClass} />
        </Field>
      </div>
    );
  };

  const tooltipTitle = (label: unknown) => (label != null ? String(label) : '');

  return (
    <div className={`space-y-5 transition-opacity ${loading ? 'opacity-70' : ''}`}>
      {/* ── Header ── */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">{t('title')}</h1>
          {current && (
            <p className="text-sm text-gray-500 dark:text-slate-400 mt-1 truncate">
              {current.display_name || current.name} · {current.organization}{current.team ? ` · ${current.team}` : ''}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={refresh}
          disabled={loading}
          className="px-4 py-2 rounded-lg border border-gray-300 dark:border-slate-700 text-sm text-gray-700 dark:text-slate-300 hover:bg-gray-50 dark:hover:bg-slate-800 disabled:opacity-50"
        >
          {loading ? t('loading') : t('refresh')}
        </button>
      </div>

      {/* ── Filters: everything below follows them ── */}
      <div className={`${card} p-4 space-y-3`}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          {sideRow('A')}
          <label className="h-[38px] inline-flex items-center gap-2 text-sm text-gray-700 dark:text-slate-300 cursor-pointer select-none">
            <input type="checkbox" checked={compare} onChange={toggleCompare} className="accent-indigo-600 w-4 h-4" />
            {t('compare')}
          </label>
        </div>
        {compare && sideRow('B')}
        <div className="flex flex-wrap items-end gap-3 pt-3 border-t border-gray-100 dark:border-slate-800">
          <Field label={t('dateBasis')}>
            <select value={basis} onChange={e => setBasis(e.target.value as Basis)} className={inputClass}>
              {BASES.map(b => <option key={b} value={b}>{t(`basis_${b}`)}</option>)}
            </select>
          </Field>
          <Field label={t('workItemType')} group>
            <MultiSelect
              options={typeOptions}
              selected={types}
              onChange={next => { setTypes(next); setStates([]); }}
              allLabel={t('all')}
              selectedLabel={n => t('selectedCount', { count: n })}
            />
          </Field>
          <Field label={t('state')} group>
            <MultiSelect
              options={stateOptions}
              selected={states}
              onChange={setStates}
              allLabel={t('all')}
              selectedLabel={n => t('selectedCount', { count: n })}
            />
          </Field>
          {hasFilters && (
            <button type="button" onClick={() => { setTypes([]); setStates([]); }} className="h-[38px] px-2 text-sm text-indigo-600 dark:text-indigo-400 hover:underline">
              {t('clearFilters')}
            </button>
          )}
        </div>
      </div>

      {errors.map(e => <Notice key={e}>{e}</Notice>)}
      {truncated && <Notice>{t('truncated')}</Notice>}

      {/* ── Board results ── */}
      {itemsA.length === 0 && (!compare || itemsB.length === 0) ? (
        <div className={`${card} p-10 text-center text-sm text-gray-500 dark:text-slate-400`}>
          {loading ? t('loading') : t('empty')}
        </div>
      ) : (
        <>
          {headline && <p className="text-lg font-semibold text-gray-900 dark:text-white">{headline}</p>}

          <div className={`${card} p-4 grid grid-cols-2 lg:grid-cols-4 gap-3`}>
            <Tile hero label={t('kpiAvg')} value={fmt1(sA.avg)} unit={t('sp')} compare={compare ? { value: `${fmt1(sB.avg)} ${t('sp')}`, delta: delta(sA.avg, sB.avg) } : undefined} />
            <Tile label={t('kpiCount')} value={fmt(sA.count)} compare={compare ? { value: fmt(sB.count), delta: delta(sA.count, sB.count) } : undefined} />
            <Tile label={t('kpiTotal')} value={fmt(sA.total)} unit={t('sp')} compare={compare ? { value: `${fmt(sB.total)} ${t('sp')}`, delta: delta(sA.total, sB.total) } : undefined} />
            <Tile label={t('kpiMedian')} value={fmt(sA.median)} unit={t('sp')} compare={compare ? { value: `${fmt(sB.median)} ${t('sp')}` } : undefined} />
          </div>

          <div className="grid lg:grid-cols-2 gap-5">
            {/* Distribution */}
            <ChartCard
              title={compare ? t('distTitleShare') : t('distTitle')}
              legend={compare ? <Legend items={[[nameA, viz.a], [nameB, viz.b]]} shape="rect" /> : null}
              tableLabels={[t('showTable'), t('showChart')]}
              table={
                <SimpleTable
                  head={compare ? [t('sp'), `A (${t('items')})`, `A (${t('share')})`, `B (${t('items')})`, `B (${t('share')})`] : [t('sp'), t('items')]}
                  rows={distribution.map(d => (compare
                    ? [d.label, d.aN, pf.format(d.a / 100), d.bN, pf.format(d.b / 100)]
                    : [d.label, d.aN]))}
                />
              }
            >
              <ResponsiveContainer width="100%" height={260}>
                <BarChart data={distribution} barGap={2} barCategoryGap="24%" margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                  <CartesianGrid vertical={false} stroke={viz.grid} />
                  <XAxis dataKey="label" tick={{ fill: viz.ink2, fontSize: 12 }} axisLine={{ stroke: viz.axis }} tickLine={false} />
                  <YAxis allowDecimals={compare} tickFormatter={compare ? (v: number) => pf.format(v / 100) : undefined} tick={{ fill: viz.ink2, fontSize: 12 }} axisLine={false} tickLine={false} width={44} />
                  <Tooltip
                    cursor={{ fill: viz.wash }}
                    content={(p: TooltipContentProps) => {
                      const row = p.payload?.[0]?.payload as (typeof distribution)[number] | undefined;
                      return (
                        <ChartTooltip
                          active={p.active}
                          title={`${tooltipTitle(p.label)} ${t('sp')}`}
                          rows={row ? (compare
                            ? [
                              { color: viz.a, name: nameA, value: `${pf.format(row.a / 100)} · ${t('itemsCount', { count: row.aN })}` },
                              { color: viz.b, name: nameB, value: `${pf.format(row.b / 100)} · ${t('itemsCount', { count: row.bN })}` },
                            ]
                            : [{ color: viz.a, name: t('team'), value: t('itemsCount', { count: row.aN }) }]) : []}
                        />
                      );
                    }}
                  />
                  <Bar dataKey="a" name={nameA} fill={viz.a} radius={[4, 4, 0, 0]} maxBarSize={24} />
                  {compare && <Bar dataKey="b" name={nameB} fill={viz.b} radius={[4, 4, 0, 0]} maxBarSize={24} />}
                </BarChart>
              </ResponsiveContainer>
            </ChartCard>

            {/* Trend */}
            <ChartCard
              title={t('trendTitle')}
              actions={
                <Segmented
                  value={trendGroup}
                  options={[['month', t('groupMonth')], ['sprint', t('groupSprint')]]}
                  onChange={setTrendGroup}
                />
              }
              legend={compare ? <Legend items={[[nameA, viz.a], [nameB, viz.b]]} shape="line" /> : null}
              tableLabels={[t('showTable'), t('showChart')]}
              table={
                <SimpleTable
                  head={compare
                    ? [trendGroup === 'month' ? t('groupMonth') : t('groupSprint'), `A (${t('sp')})`, `A (${t('items')})`, `B (${t('sp')})`, `B (${t('items')})`]
                    : [trendGroup === 'month' ? t('groupMonth') : t('groupSprint'), t('sp'), t('items')]}
                  rows={trend.map(r => (compare ? [r.label, fmt1(r.a), r.aN || '–', fmt1(r.b), r.bN || '–'] : [r.label, fmt1(r.a), r.aN]))}
                />
              }
            >
              <ResponsiveContainer width="100%" height={260}>
                <LineChart data={trend} margin={{ top: 8, right: 16, bottom: 0, left: 0 }}>
                  <CartesianGrid vertical={false} stroke={viz.grid} />
                  <XAxis dataKey="label" tick={{ fill: viz.ink2, fontSize: 12 }} axisLine={{ stroke: viz.axis }} tickLine={false} minTickGap={12} />
                  <YAxis tick={{ fill: viz.ink2, fontSize: 12 }} axisLine={false} tickLine={false} width={36} />
                  <Tooltip
                    cursor={{ stroke: viz.axis, strokeWidth: 1 }}
                    content={(p: TooltipContentProps) => {
                      const row = p.payload?.[0]?.payload as (typeof trend)[number] | undefined;
                      if (!row) return null;
                      const rows = [
                        row.a != null ? { color: viz.a, name: compare ? nameA : t('team'), value: `${fmt1(row.a)} ${t('sp')} · ${t('itemsCount', { count: row.aN })}`, line: true } : null,
                        compare && row.b != null ? { color: viz.b, name: nameB, value: `${fmt1(row.b)} ${t('sp')} · ${t('itemsCount', { count: row.bN })}`, line: true } : null,
                      ].filter((r): r is NonNullable<typeof r> => r != null);
                      return <ChartTooltip active={p.active} title={row.label} rows={rows} />;
                    }}
                  />
                  {(compare ? (['a', 'b'] as const) : (['a'] as const)).map(key => (
                    <Line
                      key={key}
                      type="monotone"
                      dataKey={key}
                      name={key === 'a' ? nameA : nameB}
                      stroke={viz[key]}
                      strokeWidth={2}
                      strokeLinecap="round"
                      connectNulls
                      dot={{ r: 4, fill: viz[key], stroke: viz.surface, strokeWidth: 2 }}
                      activeDot={{ r: 6, fill: viz[key], stroke: viz.surface, strokeWidth: 2 }}
                      isAnimationActive={false}
                    />
                  ))}
                </LineChart>
              </ResponsiveContainer>
            </ChartCard>
          </div>

          {/* By type */}
          {byType.length > 1 && (
            <div className={`${card} p-5`}>
              <h2 className="text-base font-semibold text-gray-900 dark:text-white mb-3">{t('byTypeTitle')}</h2>
              <SimpleTable
                head={compare
                  ? [t('colType'), `A · ${t('colItems')}`, `A · ${t('colAvg')}`, `B · ${t('colItems')}`, `B · ${t('colAvg')}`, t('colDiff')]
                  : [t('colType'), t('colItems'), t('colAvg')]}
                rows={byType.map(r => (compare
                  ? [r.type || t('unknownType'), r.aN, fmt1(r.aAvg), r.bN, fmt1(r.bAvg), delta(r.aAvg, r.bAvg) ?? '–']
                  : [r.type || t('unknownType'), r.aN, fmt1(r.aAvg)]))}
              />
            </div>
          )}

          {/* Items */}
          <Collapsible
            title={t('itemsTitle')}
            summary={compare ? `A ${itemsA.length} · B ${itemsB.length}` : String(itemsA.length)}
            open={itemsOpen}
            onToggle={() => setItemsOpen(o => !o)}
          >
            {compare && (
              <Segmented value={itemsSide} options={[['A', nameA], ['B', nameB]]} onChange={setItemsSide} />
            )}
            <ItemsTable
              key={compare ? itemsSide : 'A'}
              rows={itemRows(compare && itemsSide === 'B' ? itemsB : itemsA)}
              valueHeads={[t('sp')]}
              formatValue={(_, v) => fmt(v)}
              fmtDate={fmtDate}
              locale={locale}
              csvName="board-story-points"
            />
          </Collapsible>
        </>
      )}

      {/* ── AI vs team: opens on click; most board items were never scored in poker ── */}
      <Collapsible
        title={t('pokerTitle')}
        summary={pokerOpen ? undefined : t('pokerHint')}
        open={pokerOpen}
        onToggle={() => setPokerOpen(o => !o)}
      >
        <PokerSection
          items={poker.items}
          itemDate={pokerItemDate}
          loading={poker.loading}
          errors={poker.errors}
          sharedNames={poker.sharedNames}
          notVerified={poker.notVerified}
          viz={viz}
          locale={locale}
          fmt={fmt}
          fmt1={fmt1}
          pct={pct}
          fmtDate={fmtDate}
          sideSwitch={compare ? <Segmented value={pokerSide} options={[['A', nameA], ['B', nameB]]} onChange={setPokerSide} /> : undefined}
        />
      </Collapsible>
    </div>
  );
}
