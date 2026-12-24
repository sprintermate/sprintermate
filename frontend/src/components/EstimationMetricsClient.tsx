'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  ResponsiveContainer, BarChart, Bar, LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip,
} from 'recharts';
import type { TooltipContentProps } from 'recharts';
import { useTheme } from './ThemeProvider';
import {
  VIZ, card, mean, median, isoDay,
  Field, Notice, SideBadge, Legend, ChartTooltip, ChartCard, Segmented, SimpleTable, Collapsible, MultiSelect, Tile,
} from './metrics/parts';
import ItemsTable, { ItemRow } from './metrics/ItemsTable';
import PokerSection, { EstimationItem, EstimationResponse } from './metrics/PokerSection';
import ManagerView, { MgrBacklog } from './metrics/ManagerView';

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

/** GET /api/metrics/projects/:id/sprints: the team's sprints, newest first. */
interface SprintInfo {
  id: string;
  name: string;
  path: string;
  startDate: string | null;
  finishDate: string | null;
}

/** GET /api/metrics/projects/:id/board?sprints=…: story-pointed items in those sprints. */
interface BoardItem {
  workItemId: number;
  title: string;
  url: string;
  type: string;
  state: string;
  storyPoints: number;
  createdDate: string | null;
  activatedDate: string | null;
  closedDate: string | null;
  iterationPath: string | null;
  iterationName: string | null;
  iterationStart: string | null;
}

interface BoardResponse {
  sprints: string[];
  items: BoardItem[];
  truncated: boolean;
  excludedStates: string[];
  options: { workItemTypes: WorkItemTypeOption[] };
}

// ── Sprints ──────────────────────────────────────────────────────────────────

type SideKey = 'A' | 'B';

/** Sprints picked by default: the latest ones that have started. */
const DEFAULT_SPRINTS = 3;
const STATE_CATEGORY_ORDER = ['Proposed', 'InProgress', 'Resolved', 'Completed'];

/** A side of the page; sprints null means "the default choice". */
interface Side { boards: string[]; sprints: string[] | null }

/** A sprint of one or more selected boards (boards of one ADO project share sprints). */
interface SprintOption extends SprintInfo {
  key: string;
  boards: string[];
}

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : null);
const byStartDesc = (x: SprintInfo, y: SprintInfo) => (y.startDate ?? '').localeCompare(x.startDate ?? '');

/** The latest `n` sprints that have started (or the latest ones, if none has). */
function latestSprints(list: SprintOption[], today: string, n: number): string[] {
  const started = list.filter(s => (day(s.startDate) ?? '9999') <= today);
  return (started.length ? started : list).slice(0, n).map(s => s.key);
}

/** The `n` sprints right before the earliest of `before`. */
function sprintsBefore(list: SprintOption[], before: SprintOption[], n: number): string[] {
  const first = before.map(s => day(s.startDate)).filter((d): d is string => !!d).sort()[0];
  const taken = new Set(before.map(s => s.key));
  return list
    .filter(s => !taken.has(s.key) && (!first || (day(s.startDate) ?? '') < first))
    .slice(0, n)
    .map(s => s.key);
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
interface BoardRequest { key: string; id: string; sprints: string[] }
interface SideItem extends BoardItem { key: string }

function statsOf(items: SideItem[]) {
  const sp = items.map(i => i.storyPoints);
  return { count: sp.length, total: sp.reduce((s, x) => s + x, 0), avg: mean(sp), median: median(sp) };
}

/** One request per board: the side's sprints that belong to it. */
function boardRequests(boards: string[], selected: string[], options: SprintOption[]): BoardRequest[] {
  const out: BoardRequest[] = [];
  for (const id of boards) {
    const sprints = options.filter(o => selected.includes(o.key) && o.boards.includes(id)).map(o => o.key).sort();
    if (sprints.length) out.push({ key: `${id}|${sprints.join(',')}`, id, sprints });
  }
  return out;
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
  const today = useMemo(() => isoDay(new Date()), []);

  const projectById = useMemo(() => new Map(projects.map(p => [p.id, p])), [projects]);
  const boardLabel = useCallback((id: string) => {
    const p = projectById.get(id);
    return p ? (p.display_name || p.name) : id;
  }, [projectById]);

  // ── Filters ──
  const [sideA, setSideA] = useState<Side>({ boards: [projectId], sprints: null });
  const [sideB, setSideB] = useState<Side>({ boards: [projectId], sprints: null });
  const [compare, setCompare] = useState(false);
  const [types, setTypes] = useState<string[]>([]);
  const [states, setStates] = useState<string[]>([]);
  const [itemsOpen, setItemsOpen] = useState(false);
  const [itemsSide, setItemsSide] = useState<SideKey>('A');
  const [pokerOpen, setPokerOpen] = useState(false);
  const [pokerSide, setPokerSide] = useState<SideKey>('A');

  // ── Formatting ──
  const nf = useMemo(() => new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }), [locale]);
  const nf1 = useMemo(() => new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }), [locale]);
  const pf = useMemo(() => new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 }), [locale]);
  const pfSigned = useMemo(() => new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0, signDisplay: 'exceptZero' }), [locale]);
  const fmt = useCallback((v: number | null) => (v == null ? '–' : nf.format(v)), [nf]);
  const fmt1 = useCallback((v: number | null) => (v == null ? '–' : nf1.format(v)), [nf1]);
  const pct = useCallback((v: number | null) => (v == null ? '–' : pf.format(v)), [pf]);
  const fmtDate = useCallback((iso: string | null) => (iso ? new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString(locale) : '–'), [locale]);
  const shortDay = useMemo(() => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' }), [locale]);
  const shortDayYear = useMemo(() => new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }), [locale]);
  const sprintDates = useCallback((s: SprintInfo) => {
    const from = day(s.startDate);
    const to = day(s.finishDate);
    if (!from || !to) return t('noDates');
    // The start carries its year only when the sprint crosses into a new one
    const start = (from.slice(0, 4) === to.slice(0, 4) ? shortDay : shortDayYear).format(new Date(`${from}T00:00:00Z`));
    return `${start} – ${shortDayYear.format(new Date(`${to}T00:00:00Z`))}`;
  }, [shortDay, shortDayYear, t]);
  const delta = (a: number | null, b: number | null, unit = '') => {
    if (a == null || b == null) return undefined;
    const d = a - b;
    const sign = d > 0 ? '+' : d < 0 ? '−' : '±';
    return `${sign}${nf.format(Math.abs(d))}${unit}${b ? ` (${pfSigned.format(d / b)})` : ''}`;
  };

  const boardError = useCallback((id: string, error: string) => {
    const board = boardLabel(id);
    if (error === 'no_pat') return t('errNoPat', { board });
    if (error === 'pat_refused') return t('errPatRefused', { board });
    return t('errBoard', { board });
  }, [boardLabel, t]);

  const forceRefresh = useRef({ sprints: false, boards: false, backlog: false });
  const [reloadTick, setReloadTick] = useState(0);

  // ── Sprint lists: one request per selected board ──
  const [sprintLoads, setSprintLoads] = useState<Record<string, Load<SprintInfo[]>>>({});
  const sprintStarted = useRef(new Set<string>());
  const sprintBoardsSig = useMemo(
    () => Array.from(new Set([...sideA.boards, ...(compare ? sideB.boards : [])])).sort().join(','),
    [sideA.boards, sideB.boards, compare],
  );

  useEffect(() => {
    const refresh = forceRefresh.current.sprints;
    forceRefresh.current.sprints = false;
    for (const id of sprintBoardsSig.split(',').filter(Boolean)) {
      if (sprintStarted.current.has(id)) continue;
      sprintStarted.current.add(id);
      setSprintLoads(s => ({ ...s, [id]: { status: 'loading' } }));
      fetch(`${BACKEND}/api/metrics/projects/${id}/sprints${refresh ? '?refresh=1' : ''}`, { credentials: 'include' })
        .then(async res => {
          const body = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
          return (body as { sprints: SprintInfo[] }).sprints;
        })
        .then(data => setSprintLoads(s => ({ ...s, [id]: { status: 'ok', data } })))
        .catch((err: Error) => {
          sprintStarted.current.delete(id);
          setSprintLoads(s => ({ ...s, [id]: { status: 'error', error: err.message } }));
        });
    }
  }, [sprintBoardsSig, reloadTick]);

  const sprintOptionsOf = useCallback((boards: string[]) => {
    const byKey = new Map<string, SprintOption>();
    const errors: string[] = [];
    let loading = false;
    for (const id of boards) {
      const load = sprintLoads[id];
      if (!load || load.status === 'loading') { loading = true; continue; }
      if (load.status === 'error') { errors.push(boardError(id, load.error)); continue; }
      for (const s of load.data) {
        const key = s.id.toLowerCase();
        const known = byKey.get(key);
        if (known) { if (!known.boards.includes(id)) known.boards.push(id); } else byKey.set(key, { ...s, key, boards: [id] });
      }
    }
    return { list: Array.from(byKey.values()).sort(byStartDesc), loading, errors };
  }, [sprintLoads, boardError]);

  const optsA = useMemo(() => sprintOptionsOf(sideA.boards), [sprintOptionsOf, sideA.boards]);
  const optsB = useMemo(() => (compare ? sprintOptionsOf(sideB.boards) : null), [compare, sprintOptionsOf, sideB.boards]);

  /** A's sprints: the ones picked that still exist, else the latest ones. */
  const selA = useMemo(() => {
    const picked = (sideA.sprints ?? []).filter(k => optsA.list.some(o => o.key === k));
    if (picked.length) return picked;
    return optsA.loading ? [] : latestSprints(optsA.list, today, DEFAULT_SPRINTS);
  }, [sideA.sprints, optsA, today]);

  /** B's sprints: the ones picked, else as many as A has, right before A's. */
  const selB = useMemo(() => {
    if (!optsB) return [];
    const picked = (sideB.sprints ?? []).filter(k => optsB.list.some(o => o.key === k));
    if (picked.length) return picked;
    if (optsB.loading || optsA.loading) return [];
    return sprintsBefore(optsB.list, optsA.list.filter(o => selA.includes(o.key)), Math.max(1, selA.length));
  }, [optsB, sideB.sprints, optsA, selA]);

  const sprintLabel = useCallback((selected: string[], options: SprintOption[]) => {
    const chosen = options.filter(o => selected.includes(o.key)).sort((x, y) => -byStartDesc(x, y));
    if (chosen.length === 0) return '–';
    if (chosen.length <= 2) return chosen.map(c => c.name).join(', ');
    return `${chosen[0].name} – ${chosen[chosen.length - 1].name} (${chosen.length})`;
  }, []);

  // ── Board data: one request per board and its sprints, debounced while sprints are picked ──
  const [boardLoads, setBoardLoads] = useState<Record<string, Load<BoardResponse>>>({});
  const started = useRef(new Set<string>());

  const requestSig = useMemo(() => {
    const list = boardRequests(sideA.boards, selA, optsA.list);
    if (optsB) for (const r of boardRequests(sideB.boards, selB, optsB.list)) if (!list.some(x => x.key === r.key)) list.push(r);
    return JSON.stringify(list);
  }, [sideA.boards, selA, optsA.list, optsB, sideB.boards, selB]);
  const debouncedSig = useDebounced(requestSig, 350);

  useEffect(() => {
    const refresh = forceRefresh.current.boards;
    forceRefresh.current.boards = false;
    for (const r of JSON.parse(debouncedSig) as BoardRequest[]) {
      if (started.current.has(r.key)) continue;
      started.current.add(r.key);
      setBoardLoads(s => ({ ...s, [r.key]: { status: 'loading' } }));
      const qs = new URLSearchParams({ sprints: r.sprints.join(',') });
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

  /** One side's items from all its boards; the same ADO item on two boards counts once. */
  const collect = useCallback((boards: string[], selected: string[], options: { list: SprintOption[]; loading: boolean; errors: string[] }) => {
    const byKey = new Map<string, SideItem>();
    const errors = [...options.errors];
    let loading = options.loading;
    let truncated = false;
    for (const r of boardRequests(boards, selected, options.list)) {
      const load = boardLoads[r.key];
      if (!load || load.status === 'loading') { loading = true; continue; }
      if (load.status === 'error') { errors.push(boardError(r.id, load.error)); continue; }
      truncated ||= load.data.truncated;
      const org = (projectById.get(r.id)?.organization ?? r.id).toLowerCase();
      for (const it of load.data.items) {
        const key = `${org}|${it.workItemId}`;
        if (!byKey.has(key)) byKey.set(key, { ...it, key });
      }
    }
    return { items: Array.from(byKey.values()), errors, loading, truncated };
  }, [boardLoads, projectById, boardError]);

  const rawA = useMemo(() => collect(sideA.boards, selA, optsA), [collect, sideA.boards, selA, optsA]);
  const rawB = useMemo(() => (optsB ? collect(sideB.boards, selB, optsB) : null), [collect, optsB, sideB.boards, selB]);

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
  const sameSprints = selA.length === selB.length && selA.every(k => selB.includes(k));
  const sideName = (key: SideKey) => {
    const side = key === 'A' ? sideA : sideB;
    const parts: string[] = [];
    if (!sameBoards) {
      const names = side.boards.map(boardLabel);
      parts.push(names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', '));
    }
    if (!sameSprints) parts.push(key === 'A' ? sprintLabel(selA, optsA.list) : sprintLabel(selB, optsB?.list ?? []));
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

  /** Average points per sprint, oldest first. */
  const trend = useMemo(() => {
    const groups = new Map<string, { label: string; order: string; a: number[]; b: number[] }>();
    const put = (i: SideItem, side: 'a' | 'b') => {
      if (!i.iterationName) return;
      const key = (i.iterationPath ?? i.iterationName).toLowerCase();
      const g = groups.get(key) ?? { label: i.iterationName, order: i.iterationStart ?? `~${i.iterationName}`, a: [], b: [] };
      g[side].push(i.storyPoints);
      groups.set(key, g);
    };
    itemsA.forEach(i => put(i, 'a'));
    itemsB.forEach(i => put(i, 'b'));
    const r2 = (v: number | null) => (v == null ? null : Number(v.toFixed(2)));
    return Array.from(groups.values())
      .sort((x, y) => x.order.localeCompare(y.order))
      .map(g => ({ label: g.label, a: r2(mean(g.a)), b: r2(mean(g.b)), aN: g.a.length, bN: g.b.length }));
  }, [itemsA, itemsB]);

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
    date: day(i.closedDate),
    values: [i.storyPoints],
  }));

  // ── AI vs team (poker): side A's boards for the manager view, the other side's once the section opens ──
  const [pokerLoads, setPokerLoads] = useState<Record<string, Load<EstimationResponse>>>({});
  const pokerStarted = useRef(new Set<string>());
  const pokerKey: SideKey = compare ? pokerSide : 'A';
  const pokerBoards = pokerKey === 'A' ? sideA.boards : sideB.boards;
  const pokerBoardsSig = useMemo(
    () => Array.from(new Set([...sideA.boards, ...(pokerOpen ? pokerBoards : [])])).sort().join(','),
    [sideA.boards, pokerOpen, pokerBoards],
  );
  /** Iteration paths of the poker side's sprints: scored items in them count. */
  const pokerPaths = useMemo(() => {
    const selected = pokerKey === 'A' ? selA : selB;
    const options = pokerKey === 'A' ? optsA.list : optsB?.list ?? [];
    return new Set(options.filter(o => selected.includes(o.key)).map(o => o.path.toLowerCase()));
  }, [pokerKey, selA, selB, optsA.list, optsB]);

  useEffect(() => {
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
  }, [pokerBoardsSig, reloadTick]);

  /** The scored items of some boards; an item scored in several projects counts once, with its latest score. */
  const pokerOf = useCallback((boards: string[]) => {
    const byKey = new Map<string, EstimationItem>();
    const errors: string[] = [];
    const shared = new Map<string, string>();
    let loading = false;
    let notVerified = false;
    for (const id of boards) {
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
    return { items: Array.from(byKey.values()), errors, loading, notVerified, sharedNames: Array.from(shared.values()) };
  }, [pokerLoads, boardLabel, t]);

  const poker = useMemo(() => {
    const all = pokerOf(pokerBoards);
    const items = all.items.filter(i =>
      passes(i.type, i.state) && !!i.iterationPath && pokerPaths.has(i.iterationPath.toLowerCase()));
    return { ...all, items };
  }, [pokerOf, pokerBoards, pokerPaths, passes]);

  // ── Manager view: side A, all types and states ──
  const sprintsA = useMemo(() => optsA.list.filter(o => selA.includes(o.key)), [optsA.list, selA]);
  const pokerA = useMemo(() => {
    const paths = new Set(sprintsA.map(o => o.path.toLowerCase()));
    return pokerOf(sideA.boards).items
      .filter(i => !!i.iterationPath && paths.has(i.iterationPath.toLowerCase()))
      .map(i => ({ teamScore: i.teamScore, aiScore: i.aiScore, type: i.type, iterationPath: i.iterationPath }));
  }, [pokerOf, sideA.boards, sprintsA]);

  /** Done = a state in the Completed category of the item's process (else: it has a closed date). */
  const isDone = useMemo(() => {
    const category = new Map<string, string | null>();
    for (const d of typeDefs) for (const st of d.states) category.set(`${d.name}|${st.name}`, st.category);
    return (type: string, state: string, closedDate: string | null) => {
      const c = category.get(`${type}|${state}`);
      return c ? c === 'Completed' : !!closedDate;
    };
  }, [typeDefs]);

  // Backlog (open story points) per ADO team: two boards on the same team count once
  const [backlogLoads, setBacklogLoads] = useState<Record<string, Load<{ points: number; items: number; truncated: boolean }>>>({});
  const backlogStarted = useRef(new Set<string>());
  const backlogBoards = useMemo(() => {
    const byTeam = new Map<string, string>();
    for (const id of sideA.boards) {
      const p = projectById.get(id);
      const team = p ? [p.organization, p.name, p.team ?? ''].join('|').toLowerCase() : id;
      if (!byTeam.has(team)) byTeam.set(team, id);
    }
    return Array.from(byTeam.values()).sort();
  }, [sideA.boards, projectById]);
  const backlogSig = backlogBoards.join(',');

  useEffect(() => {
    const refresh = forceRefresh.current.backlog;
    forceRefresh.current.backlog = false;
    for (const id of backlogSig.split(',').filter(Boolean)) {
      if (backlogStarted.current.has(id)) continue;
      backlogStarted.current.add(id);
      setBacklogLoads(s => ({ ...s, [id]: { status: 'loading' } }));
      fetch(`${BACKEND}/api/metrics/projects/${id}/backlog${refresh ? '?refresh=1' : ''}`, { credentials: 'include' })
        .then(async res => {
          const body = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
          return body as { points: number; items: number; truncated: boolean };
        })
        .then(data => setBacklogLoads(s => ({ ...s, [id]: { status: 'ok', data } })))
        .catch((err: Error) => {
          backlogStarted.current.delete(id);
          setBacklogLoads(s => ({ ...s, [id]: { status: 'error', error: err.message } }));
        });
    }
  }, [backlogSig, reloadTick]);

  const backlog = useMemo((): MgrBacklog | null => {
    if (backlogBoards.length === 0) return null;
    let points = 0;
    let items = 0;
    let truncated = false;
    for (const id of backlogBoards) {
      const load = backlogLoads[id];
      if (!load || load.status === 'loading') return { status: 'loading' };
      if (load.status === 'error') return { status: 'error' };
      points += load.data.points;
      items += load.data.items;
      truncated ||= load.data.truncated;
    }
    return { status: 'ok', points, items, truncated };
  }, [backlogBoards, backlogLoads]);

  const pokerItemDate = useCallback((i: EstimationItem) => day(i.closedDate), []);

  // ── Actions ──
  const refresh = () => {
    started.current.clear();
    sprintStarted.current.clear();
    pokerStarted.current.clear();
    backlogStarted.current.clear();
    forceRefresh.current = { sprints: true, boards: true, backlog: true };
    setBoardLoads({});
    setSprintLoads({});
    setPokerLoads({});
    setBacklogLoads({});
    setReloadTick(x => x + 1);
  };

  const toggleCompare = () => {
    if (!compare) setSideB({ boards: sideA.boards, sprints: null });
    setCompare(c => !c);
  };

  const boardOptions = projects.map(p => ({
    value: p.id,
    label: p.display_name || p.name,
    hint: [p.organization, p.team].filter(Boolean).join(' · ') + (p.hasPat === false ? ` · ${t('noPat')}` : ''),
    disabled: p.hasPat === false,
  }));

  /** Sprint picker entries: name, then dates (and the board when two boards name a sprint alike). */
  const sprintPickerOptions = (options: SprintOption[]) => {
    const names = new Map<string, number>();
    for (const o of options) names.set(o.name.toLowerCase(), (names.get(o.name.toLowerCase()) ?? 0) + 1);
    return options.map(o => {
      const current = (day(o.startDate) ?? '9999') <= today && today <= (day(o.finishDate) ?? '');
      const hint = [sprintDates(o), current ? t('sprintCurrent') : null, (names.get(o.name.toLowerCase()) ?? 0) > 1 ? boardLabel(o.boards[0]) : null]
        .filter(Boolean).join(' · ');
      return { value: o.key, label: o.name, hint };
    });
  };

  const loading = rawA.loading || !!rawB?.loading;
  const errors = Array.from(new Set([...rawA.errors, ...(rawB?.errors ?? [])]));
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
    const set = key === 'A' ? setSideA : setSideB;
    const options = key === 'A' ? optsA : optsB;
    const selected = key === 'A' ? selA : selB;
    // The days the chosen sprints cover, from the first start to the last finish
    const chosen = (options?.list ?? []).filter(o => selected.includes(o.key));
    const starts = chosen.map(o => day(o.startDate)).filter((d): d is string => !!d).sort();
    const ends = chosen.map(o => day(o.finishDate)).filter((d): d is string => !!d).sort();
    const span = chosen.length && starts.length && ends.length
      ? sprintDates({ id: '', name: '', path: '', startDate: starts[0], finishDate: ends[ends.length - 1] })
      : null;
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
        <Field label={t('sprints')} group>
          <MultiSelect
            options={sprintPickerOptions(options?.list ?? [])}
            selected={selected}
            onChange={sprints => set(s => ({ ...s, sprints }))}
            allLabel={options?.loading ? t('loading') : t('noSprints')}
            selectedLabel={() => sprintLabel(selected, options?.list ?? [])}
            required
            width="w-80"
          />
        </Field>
        {span && <span className="h-[38px] flex items-center text-xs text-gray-500 dark:text-slate-400">{span}</span>}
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
          {loading ? t('loading') : !optsA.loading && optsA.list.length === 0 && optsA.errors.length === 0 ? t('emptyNoSprints') : t('empty')}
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
              legend={compare ? <Legend items={[[nameA, viz.a], [nameB, viz.b]]} shape="line" /> : null}
              tableLabels={[t('showTable'), t('showChart')]}
              table={
                <SimpleTable
                  head={compare
                    ? [t('groupSprint'), `A (${t('sp')})`, `A (${t('items')})`, `B (${t('sp')})`, `B (${t('items')})`]
                    : [t('groupSprint'), t('sp'), t('items')]}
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

      {/* ── Manager view: health, pace and forecast, closing days, points vs duration, work mix ── */}
      {sprintsA.length > 0 && (
        <ManagerView
          items={rawA.items}
          sprints={sprintsA}
          isDone={isDone}
          poker={pokerA}
          backlog={backlog}
          projectId={projectId}
          boardName={sideA.boards.map(boardLabel).join(', ')}
          side={compare ? <SideBadge side="A" viz={viz} /> : undefined}
          viz={viz}
          dark={theme !== 'light'}
          locale={locale}
          fmt={fmt}
          fmt1={fmt1}
          pct={pct}
        />
      )}
    </div>
  );
}
