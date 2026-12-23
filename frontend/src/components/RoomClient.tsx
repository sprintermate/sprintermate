'use client';

import { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { io, Socket } from 'socket.io-client';
import { useTranslations } from 'next-intl';
import confetti from 'canvas-confetti';
import WorkItemList, { type WorkItem, type WorkItemFilters } from './WorkItemList';
import WorkItemDetail, { type VoteInfo, type VoteStats, type AIEstimateResult, SCORE_COFFEE } from './WorkItemDetail';
import { ThemeToggle } from './ThemeProvider';

const BACKEND = process.env.NEXT_PUBLIC_BACKEND_URL ?? '';

// ─── Props ────────────────────────────────────────────────────────────────────

interface Participant {
  userId: string;
  displayName: string;
}

interface RoomInfo {
  id: string;
  code: string;
  moderatorId: string;
  isModerator: boolean;
  projectId?: string | null;
  /** Azure DevOps project name (used for ADO links) */
  projectName: string;
  /** The room owner's label for the project */
  projectDisplayName?: string;
  organization: string;
  sprintName: string;
}

interface UserSession {
  id: string;
  displayName: string;
  email: string;
  isGuest?: true;
}

interface Props {
  room: RoomInfo;
  user: UserSession;
  locale: string;
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function RoomClient({ room, user, locale }: Props) {
  const t = useTranslations('room');
  const tPat = useTranslations('pat');
  const socketRef = useRef<Socket | null>(null);
  // Tracks whether this user is on coffee break — persists across navigations/resets
  const coffeeBreakRef = useRef<boolean>(false);

  // Work items from backend REST
  const [workItems, setWorkItems] = useState<WorkItem[]>([]);
  const [itemsLoading, setItemsLoading] = useState(true);
  const [itemsError, setItemsError] = useState<string | null>(null);

  // Room live state (driven by socket events)
  const [participants, setParticipants] = useState<Participant[]>([]);
  const [currentWorkItem, setCurrentWorkItem] = useState<WorkItem | null>(null);
  const [scoringActive, setScoringActive] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [votes, setVotes] = useState<VoteInfo[]>([]);
  const [stats, setStats] = useState<VoteStats | null>(null);
  const [myScore, setMyScore] = useState<number | null>(null);

  // AI estimation state (session-level, reset on navigate)
  const [aiEstimate, setAiEstimate] = useState<AIEstimateResult | null>(null);
  const [aiLoading, setAiLoading] = useState(false);
  const [aiError, setAiError] = useState<string | null>(null);

  // Batch AI estimation state
  const [estimatingItems, setEstimatingItems] = useState<Set<number>>(new Set());
  const [savedAiEstimates, setSavedAiEstimates] = useState<Map<number, AIEstimateResult>>(new Map());
  const [isEstimatingAll, setIsEstimatingAll] = useState(false);

  // Delegation state
  const [delegatedModerator, setDelegatedModerator] = useState<string | null>(null);
  const delegatedModeratorRef = useRef<string | null>(null);
  useEffect(() => { delegatedModeratorRef.current = delegatedModerator; }, [delegatedModerator]);

  // Moderator promotion/demotion toast
  const [moderatorToast, setModeratorToast] = useState<'granted' | 'revoked' | null>(null);
  useEffect(() => {
    if (!moderatorToast) return;
    const timer = setTimeout(() => setModeratorToast(null), 5000);
    return () => clearTimeout(timer);
  }, [moderatorToast]);

  const [contextMenu, setContextMenu] = useState<{
    x: number; y: number; userId: string; displayName: string;
  } | null>(null);

  // Copy URL state (for moderator)
  const [urlCopied, setUrlCopied] = useState(false);

  // Set when this session is displaced by a newer connection with the same userId
  const [replacedMessage, setReplacedMessage] = useState<string | null>(null);

  // ── Scoring progress: milestone toast + completion celebration ──────────────
  const [milestoneToast, setMilestoneToast] = useState<string | null>(null);
  const [showCelebration, setShowCelebration] = useState(false);
  const [celebrationStats, setCelebrationStats] = useState<{ items: number; points: number } | null>(null);
  const prevScoredCountRef = useRef<number | null>(null);
  const celebratedRef = useRef(false);

  // Effective moderator: when delegation active → only delegate; otherwise main mod
  const isEffectiveModerator = delegatedModerator !== null
    ? user.id === delegatedModerator
    : room.isModerator;

  // ── Work item filter state (persists across detail navigation) ──────────────

  const [workItemFilters, setWorkItemFilters] = useState<WorkItemFilters & { scored?: string }>({
    type: '',
    assignedTo: '',
    state: '',
    scored: '', // '', 'scored', 'unscored'
  });

  const filteredWorkItems = useMemo(
    () =>
      workItems.filter(
        (wi) =>
          (!workItemFilters.type || wi.workItemType === workItemFilters.type) &&
          (!workItemFilters.assignedTo || wi.assignedTo === workItemFilters.assignedTo) &&
          (!workItemFilters.state || wi.state === workItemFilters.state) &&
          (!workItemFilters.scored ||
            (workItemFilters.scored === 'scored' && wi.storyPoints != null) ||
            (workItemFilters.scored === 'unscored' && wi.storyPoints == null)
          ),
      ),
    [workItems, workItemFilters],
  );

  // ── Detail-view navigation order ────────────────────────────────────────────
  // Snapshot of the filtered work item ids used by the detail view's prev/next
  // buttons. It is frozen while an item is open so that scoring the current item
  // — which drops it out of an active filter such as "unscored" — does not strand
  // the moderator with both navigation buttons disabled.
  const [navItemIds, setNavItemIds] = useState<number[]>([]);

  useEffect(() => {
    // Keep the frozen snapshot while navigating inside an open item
    if (currentWorkItem && navItemIds.includes(currentWorkItem.id)) return;
    const ids = filteredWorkItems.map((wi) => wi.id);
    setNavItemIds((prev) =>
      prev.length === ids.length && prev.every((id, i) => id === ids[i]) ? prev : ids,
    );
  }, [filteredWorkItems, currentWorkItem, navItemIds]);

  const navIndex = currentWorkItem ? navItemIds.indexOf(currentWorkItem.id) : -1;
  const hasNextItem = navIndex >= 0 && navIndex < navItemIds.length - 1;
  const hasPrevItem = navIndex > 0;

  // View: 'list' or 'item'
  const view = currentWorkItem ? 'item' : 'list';

  // ── Fetch work items (moderator / authenticated participants only) ─────────
  const loadWorkItems = useCallback(async () => {
    setItemsLoading(true);
    setItemsError(null);
    try {
      const res = await fetch(`${BACKEND}/api/rooms/${room.code}/work-items`, {
        credentials: 'include',
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: 'Unknown error' })) as { error?: string };
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
      const data = await res.json() as WorkItem[];
      setWorkItems(data);
    } catch (err: unknown) {
      setItemsError(err instanceof Error ? err.message : 'Failed to load work items');
    } finally {
      setItemsLoading(false);
    }
  }, [room.code]);

  useEffect(() => {
    // Guests don't fetch the item list unless they've been promoted to co-moderator
    if (user.isGuest && !isEffectiveModerator) {
      setItemsLoading(false);
      return;
    }
    void loadWorkItems();
  }, [loadWorkItems, user.isGuest, isEffectiveModerator]);

  // ── Update the connected project's ADO PAT from the room (moderator only) ──
  const handleUpdatePat = useCallback(async (pat: string): Promise<{ ok: boolean; error?: string }> => {
    if (!room.projectId) {
      return { ok: false, error: t('patUpdateNoProject') };
    }
    try {
      const res = await fetch(`${BACKEND}/api/projects/${room.projectId}/pat`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ pat }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: 'Unknown error' })) as { error?: string; code?: string };
        return { ok: false, error: body.code === 'PAT_INVALID' ? tPat('errorInvalid') : body.error ?? `HTTP ${res.status}` };
      }
      await loadWorkItems();
      return { ok: true };
    } catch (err: unknown) {
      return { ok: false, error: err instanceof Error ? err.message : 'Failed to update PAT' };
    }
  }, [room.projectId, loadWorkItems, t, tPat]);

  // ── Load persisted AI estimates ───────────────────────────────────────────
  useEffect(() => {
    if (user.isGuest) return;
    async function loadSavedEstimates() {
      try {
        const res = await fetch(`${BACKEND}/api/ai/estimates?roomCode=${room.code}`, {
          credentials: 'include',
        });
        if (!res.ok) return;
        const data = await res.json() as Array<{ workItemId: number; estimate: AIEstimateResult }>;
        setSavedAiEstimates(new Map(data.map((d) => [d.workItemId, d.estimate])));
      } catch {
        // Estimates are optional — ignore errors
      }
    }
    void loadSavedEstimates();
  }, [room.code, user.isGuest]);

  // ── Socket connection ──────────────────────────────────────────────────────
  useEffect(() => {
    const socket = io(BACKEND || undefined, { withCredentials: true });
    socketRef.current = socket;

    socket.on('connect', () => {
      socket.emit('room:join', {
        code: room.code,
        userId: user.id,
        displayName: user.displayName,
        moderatorId: room.moderatorId,
      });
    });

    // Full state sync (on join)
    socket.on('room:state', (data: {
      moderatorId: string;
      participants: Participant[];
      currentWorkItem: WorkItem | null;
      scoringActive: boolean;
      votes: VoteInfo[];
      revealed: boolean;
      aiEstimate?: AIEstimateResult | null;
      delegatedModerator?: string | null;
      savedEstimates?: Array<{ workItemId: number; estimate: AIEstimateResult }>;
    }) => {
      setParticipants(data.participants);
      setCurrentWorkItem(data.currentWorkItem);
      setScoringActive(data.scoringActive);
      setVotes(data.votes);
      setRevealed(data.revealed);
      setAiEstimate(data.aiEstimate ?? null);
      setDelegatedModerator(data.delegatedModerator ?? null);
      // Populate saved AI estimates from the join snapshot (covers late joiners and guests)
      if (data.savedEstimates?.length) {
        setSavedAiEstimates(new Map(data.savedEstimates.map((d) => [d.workItemId, d.estimate])));
      }
      // Restore coffee-break state from persisted vote
      const ownVote = data.votes.find((v) => v.userId === user.id);
      if (ownVote?.score === SCORE_COFFEE) {
        coffeeBreakRef.current = true;
        setMyScore(SCORE_COFFEE);
      } else {
        setMyScore(null);
      }
    });

    socket.on('room:participants_changed', (data: { participants: Participant[] }) => {
      setParticipants(data.participants);
    });

    socket.on('session:navigate', (data: { workItem: WorkItem }) => {
      setCurrentWorkItem(data.workItem);
      setScoringActive(false);
      setVotes([]);
      setRevealed(false);
      setStats(null);
      setMyScore(null);
      setAiEstimate(null);
      setAiError(null);
    });

    socket.on('session:start_scoring', (data: { workItem?: WorkItem | null; savedAiEstimate?: AIEstimateResult | null }) => {
      setScoringActive(true);
      setVotes([]);
      setRevealed(false);
      setStats(null);
      setAiError(null);
      // Sync saved AI estimate for current item so all clients (incl. guests / delegated mods) have it
      if (data.savedAiEstimate && data.workItem?.id) {
        setSavedAiEstimates((prev) => new Map(prev).set(data.workItem!.id, data.savedAiEstimate!));
      }
      // Restore coffee-break vote automatically if user was on coffee break
      if (coffeeBreakRef.current) {
        setMyScore(SCORE_COFFEE);
        socket.emit('vote:cast', { code: room.code, score: SCORE_COFFEE });
      } else {
        setMyScore(null);
      }
    });

    socket.on('vote:update', (data: { votes: VoteInfo[] }) => {
      setVotes(data.votes);
    });

    socket.on('vote:revealed', (data: { votes: VoteInfo[]; stats: VoteStats; aiEstimate?: AIEstimateResult | null }) => {
      setVotes(data.votes);
      setStats(data.stats);
      setRevealed(true);
      setAiEstimate(data.aiEstimate ?? null);
    });

    socket.on('session:reset', () => {
      setCurrentWorkItem(null);
      setScoringActive(false);
      setVotes([]);
      setRevealed(false);
      setStats(null);
      setMyScore(null);
      setAiEstimate(null);
      setAiError(null);
    });

    socket.on('round:reset', () => {
      // Keep currentWorkItem — rewind round to pre-scoring state
      setScoringActive(false);
      setVotes([]);
      setRevealed(false);
      setStats(null);
      setMyScore(null);
      setAiEstimate(null);
      setAiError(null);
    });

    socket.on('room:replaced', (data: { message: string }) => {
      setReplacedMessage(data.message);
      socket.disconnect();
    });

    socket.on('moderator:updated', (data: { delegatedModerator: string | null }) => {
      const prev = delegatedModeratorRef.current;
      setDelegatedModerator(data.delegatedModerator);
      if (data.delegatedModerator === user.id) {
        setModeratorToast('granted');
        // Navigate to the list so the newly promoted co-moderator sees all work items
        setCurrentWorkItem(null);
      } else if (prev === user.id) {
        setModeratorToast('revoked');
      }
    });

    // Batch AI estimation events
    socket.on('ai:estimate_start', (data: { workItemId: number }) => {
      setEstimatingItems((prev) => new Set(prev).add(data.workItemId));
    });

    socket.on('ai:estimate_complete', (data: { workItemId: number; estimate: AIEstimateResult }) => {
      setEstimatingItems((prev) => {
        const next = new Set(prev);
        next.delete(data.workItemId);
        return next;
      });
      setSavedAiEstimates((prev) => new Map(prev).set(data.workItemId, data.estimate));
    });

    socket.on('ai:estimate_error', (data: { workItemId: number }) => {
      setEstimatingItems((prev) => {
        const next = new Set(prev);
        next.delete(data.workItemId);
        return next;
      });
    });

    socket.on('ai:estimate_all_complete', () => {
      setEstimatingItems(new Set());
      setIsEstimatingAll(false);
    });

    // Keep every participant's work item list in sync in real time so the
    // progress bar / celebration are consistent for the whole room, not just
    // whoever happened to save the score.
    socket.on('work:score_saved', (data: { workItemId: number; storyPoints: number }) => {
      setWorkItems((prev) => prev.map((wi) => wi.id === data.workItemId ? { ...wi, storyPoints: data.storyPoints } : wi));
      setCurrentWorkItem((cw) => cw && cw.id === data.workItemId ? { ...cw, storyPoints: data.storyPoints } : cw);
    });

    return () => {
      socket.emit('room:leave', { code: room.code });
      socket.disconnect();
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room.code, user.id]);

  // ── Milestone toast (50%) + completion celebration ──────────────────────────
  useEffect(() => {
    if (workItems.length === 0) return;
    const scoredCount = workItems.filter((wi) => wi.storyPoints != null).length;
    const total = workItems.length;
    const prev = prevScoredCountRef.current;
    prevScoredCountRef.current = scoredCount;

    // Only react to forward progress after we have an established baseline —
    // avoids firing on initial load/sync when the room is already mid-way done.
    if (prev === null || scoredCount <= prev) return;

    const prevPct = (prev / total) * 100;
    const pct = (scoredCount / total) * 100;

    if (prevPct < 50 && pct >= 50 && pct < 100) {
      setMilestoneToast(t('halfwayToast'));
    }

    if (pct >= 100 && !celebratedRef.current) {
      celebratedRef.current = true;
      const totalPoints = workItems.reduce((s, wi) => s + (wi.storyPoints ?? 0), 0);
      setCelebrationStats({ items: total, points: totalPoints });
      setShowCelebration(true);
    }
  }, [workItems, t]);

  useEffect(() => {
    if (!milestoneToast) return;
    const timer = setTimeout(() => setMilestoneToast(null), 4000);
    return () => clearTimeout(timer);
  }, [milestoneToast]);

  // ── Confetti burst on completion ─────────────────────────────────────────────
  useEffect(() => {
    if (!showCelebration) return;
    const colors = ['#6366f1', '#8b5cf6', '#10b981', '#f59e0b'];
    confetti({ particleCount: 120, spread: 100, origin: { y: 0.6 }, colors });
    const end = Date.now() + 2200;
    let frameId: number;
    (function frame() {
      confetti({ particleCount: 4, angle: 60, spread: 65, origin: { x: 0 }, colors });
      confetti({ particleCount: 4, angle: 120, spread: 65, origin: { x: 1 }, colors });
      if (Date.now() < end) frameId = requestAnimationFrame(frame);
    })();
    return () => { if (frameId) cancelAnimationFrame(frameId); };
  }, [showCelebration]);

  // ── Socket action handlers ─────────────────────────────────────────────────

  const handleSelectItem = useCallback((item: WorkItem) => {
    if (!isEffectiveModerator) {
      // Non-moderators can open items freely (local only, not broadcasted)
      setCurrentWorkItem(item);
      setScoringActive(false);
      setVotes([]);
      setRevealed(false);
      setStats(null);
      setMyScore(null);
      return;
    }
    // Moderator: broadcast to all participants
    socketRef.current?.emit('session:navigate', {
      code: room.code,
      workItem: item,
    });
  }, [isEffectiveModerator, room.code]);

  // handleAIEstimate defined before handleStartScoring (which depends on it)
  const handleAIEstimate = useCallback(async () => {
    if (!currentWorkItem) return;
    setAiLoading(true);
    setAiError(null);
    try {
      const res = await fetch(`${BACKEND}/api/ai/estimate`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomCode: room.code, workItemId: currentWorkItem.id, locale }),
      });
      const data = await res.json() as AIEstimateResult & { error?: string };
        if (!res.ok) {
          throw new Error(typeof data.error === 'string' ? data.error : `HTTP ${res.status}`);
        }
      const result = data as AIEstimateResult;
      setAiEstimate(result);
      setSavedAiEstimates((prev) => new Map(prev).set(currentWorkItem.id, result));
    } catch (err: unknown) {
      setAiError(err instanceof Error ? err.message : 'AI estimation failed');
    } finally {
      setAiLoading(false);
    }
  }, [currentWorkItem, room.code, locale]);

  const handleEstimateAll = useCallback(async () => {
    setIsEstimatingAll(true);
    try {
      const res = await fetch(`${BACKEND}/api/ai/estimate-all`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomCode: room.code, locale }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({})) as { error?: string };
        console.error('estimate-all failed:', body.error);
        setIsEstimatingAll(false);
      }
      // isEstimatingAll stays true until ai:estimate_all_complete fires
    } catch {
      setIsEstimatingAll(false);
    }
  }, [room.code, locale]);

  const handleCancelEstimateAll = useCallback(async () => {
    // Immediately reset UI state for instant feedback
    setIsEstimatingAll(false);
    setEstimatingItems(new Set());
    try {
      await fetch(`${BACKEND}/api/ai/estimate-all/cancel`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ roomCode: room.code }),
      });
    } catch {
      // fire-and-forget — UI is already reset
    }
  }, [room.code]);

  const handleStartScoring = useCallback(() => {
    socketRef.current?.emit('session:start_scoring', { code: room.code });
    // Trigger AI estimation simultaneously when scoring starts (any moderator)
    if (isEffectiveModerator && currentWorkItem) {
      const saved = savedAiEstimates.get(currentWorkItem.id);
      if (saved) {
        setAiEstimate(saved);
      } else {
        void handleAIEstimate();
      }
    }
  }, [room.code, isEffectiveModerator, currentWorkItem, handleAIEstimate, savedAiEstimates]);

  const handleCastVote = useCallback((score: number) => {
    setMyScore(score);
    coffeeBreakRef.current = (score === SCORE_COFFEE);
    socketRef.current?.emit('vote:cast', { code: room.code, score });
  }, [room.code]);

  const handleReveal = useCallback(() => {
    socketRef.current?.emit('vote:reveal', {
      code: room.code,
      ...(aiEstimate ? { aiEstimate } : {}),
    });
  }, [room.code, aiEstimate]);

  const handleReset = useCallback(() => {
    socketRef.current?.emit('session:reset', { code: room.code });
  }, [room.code]);

  const handleRoundReset = useCallback(() => {
    socketRef.current?.emit('round:reset', { code: room.code });
  }, [room.code]);

  const handleUpdateWorkItem = useCallback(async (score: number, aiScore: number | null) => {
    if (!currentWorkItem) return;

    if (user.isGuest) {
      // Guest users cannot use authenticated HTTP endpoints — use the socket path instead.
      // The server will proceed under the room owner's credentials.
      await new Promise<void>((resolve, reject) => {
        socketRef.current?.emit(
          'work:save_score',
          { code: room.code, workItemId: currentWorkItem.id, storyPoints: score, aiScore },
          (result: { ok: true } | { error: string }) => {
            if ('error' in result) reject(new Error(result.error));
            else resolve();
          },
        );
      });
    } else {
      const res = await fetch(`${BACKEND}/api/rooms/${room.code}/work-items/${currentWorkItem.id}`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ storyPoints: score, aiScore }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: 'Unknown error' })) as { error?: string };
        throw new Error(body.error ?? `HTTP ${res.status}`);
      }
    }

    // Update local state so the UI reflects the new score immediately
    const updated = { ...currentWorkItem, storyPoints: score };
    setCurrentWorkItem(updated);
    setWorkItems((prev) => prev.map((wi) => wi.id === currentWorkItem.id ? updated : wi));
  }, [currentWorkItem, room.code, user.isGuest]);

  // Close context menu on outside click
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [contextMenu]);

  const handleGrantModerator = useCallback((targetUserId: string) => {
    socketRef.current?.emit('moderator:grant', { code: room.code, userId: targetUserId });
    setContextMenu(null);
  }, [room.code]);

  const handleRevokeModerator = useCallback((targetUserId: string) => {
    socketRef.current?.emit('moderator:revoke', { code: room.code, userId: targetUserId });
    setContextMenu(null);
  }, [room.code]);

  const handleBack = useCallback(() => {
    if (isEffectiveModerator) {
      // Moderator going back resets everyone
      socketRef.current?.emit('session:reset', { code: room.code });
    } else {
      // Non-moderator local navigation only
      setCurrentWorkItem(null);
      setScoringActive(false);
      setVotes([]);
      setRevealed(false);
      setStats(null);
      setMyScore(null);
    }
  }, [isEffectiveModerator, room.code]);

  /** Moves to the neighbouring item of the frozen navigation snapshot. */
  const goToNavItem = useCallback((offset: number) => {
    if (!currentWorkItem) return;
    const idx = navItemIds.indexOf(currentWorkItem.id);
    if (idx < 0) return;
    // Walk in the requested direction, skipping ids that vanished from the sprint.
    // Always take the freshest copy of the item (story points may have changed).
    for (let i = idx + offset; i >= 0 && i < navItemIds.length; i += offset) {
      const target = workItems.find((wi) => wi.id === navItemIds[i]);
      if (target) {
        handleSelectItem(target);
        return;
      }
    }
  }, [currentWorkItem, navItemIds, workItems, handleSelectItem]);

  const handleNextItem = useCallback(() => goToNavItem(1), [goToNavItem]);
  const handlePrevItem = useCallback(() => goToNavItem(-1), [goToNavItem]);

  // ── Render ─────────────────────────────────────────────────────────────────

  if (replacedMessage) {
    return (
      <div className="min-h-screen bg-gray-50 dark:bg-slate-950 flex items-center justify-center px-4">
        <div className="w-full max-w-sm bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-2xl p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-amber-100 border border-amber-300 dark:bg-amber-500/20 dark:border-amber-500/40 flex items-center justify-center mx-auto">
            <span className="text-amber-500 dark:text-amber-400 text-xl">⚠</span>
          </div>
          <h2 className="text-gray-900 dark:text-white font-semibold text-lg">{t('sessionReplaced')}</h2>
          <p className="text-gray-500 dark:text-slate-400 text-sm">{replacedMessage}</p>
          <a
            href={`/${locale}/dashboard`}
            className="inline-block mt-2 px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white text-sm font-medium transition-colors"
          >
            {t('backToDashboard')}
          </a>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-slate-950 flex flex-col">
      {/* ── Header ── */}
      <header className="border-b border-gray-200/60 bg-white/80 dark:border-slate-800/60 dark:bg-slate-950/80 backdrop-blur-md sticky top-0 z-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <a href={user.isGuest ? `/${locale}` : `/${locale}/dashboard`} className="flex items-center gap-2 hover:opacity-80 transition-opacity shrink-0">
              <div className="w-8 h-8 rounded-lg bg-cyan-600 dark:bg-indigo-600 flex items-center justify-center">
                <span className="text-white font-bold text-sm">SP</span>
              </div>
            </a>
            <div className="min-w-0 hidden sm:block">
              <div className="text-gray-900 dark:text-white font-semibold text-sm truncate">{room.projectDisplayName || room.projectName}</div>
              <div className="text-gray-400 dark:text-slate-500 text-xs truncate">{room.sprintName}</div>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            {/* Participant count */}
            <div className="hidden sm:flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gray-100 border border-gray-200 dark:bg-slate-900 dark:border-slate-800">
              <svg className="w-3.5 h-3.5 text-gray-400 dark:text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
              </svg>
              <span className="text-gray-500 dark:text-slate-400 text-xs">{participants.length}</span>
            </div>

            {/* Room code + Copy URL (moderator only) */}
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-gray-100 border border-gray-200 dark:bg-slate-900 dark:border-slate-800">
                <span className="text-gray-400 dark:text-slate-500 text-xs hidden sm:inline">{t('roomLabel')}</span>
                <span className="font-mono font-bold text-cyan-600 dark:text-indigo-400 tracking-widest text-sm">{room.code}</span>
              </div>
              {isEffectiveModerator && (
                <button
                  onClick={() => {
                    const url = `${window.location.origin}/${locale}/room/${room.code}`;
                    void navigator.clipboard.writeText(url).then(() => {
                      setUrlCopied(true);
                      setTimeout(() => setUrlCopied(false), 2000);
                    });
                  }}
                  title={t('copyInviteUrl')}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-gray-100 border border-gray-200 hover:border-cyan-400 hover:bg-gray-50 dark:bg-slate-900 dark:border-slate-800 dark:hover:border-indigo-500/50 dark:hover:bg-slate-800 transition text-xs text-gray-500 hover:text-cyan-600 dark:text-slate-400 dark:hover:text-indigo-300 shrink-0"
                >
                  {urlCopied ? (
                    <>
                      <svg className="w-3.5 h-3.5 text-green-500 dark:text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                      </svg>
                      <span className="hidden sm:inline text-green-500 dark:text-emerald-400">{t('copied')}</span>
                    </>
                  ) : (
                    <>
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
                      </svg>
                      <span className="hidden sm:inline">{t('copyUrl')}</span>
                    </>
                  )}
                </button>
              )}
            </div>

            {/* Theme toggle */}
            <ThemeToggle />

            {/* Moderator badge */}
            {room.isModerator && (
              <span className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-cyan-600/20 border border-cyan-500/30 text-cyan-700 dark:bg-indigo-600/20 dark:border-indigo-500/30 dark:text-indigo-300 text-xs font-medium">
                <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 20 20">
                  <path fillRule="evenodd" d="M9.664 1.319a.75.75 0 01.672 0 41.059 41.059 0 018.198 5.424.75.75 0 01-.254 1.285 31.372 31.372 0 00-7.86 3.83.75.75 0 01-.84 0 31.508 31.508 0 00-2.08-1.287V9.48a31.525 31.525 0 00-5.78-2.257.75.75 0 01-.254-1.285A41.059 41.059 0 019.664 1.319zM10 3.017L2.592 7.5c1.43.485 2.797 1.09 4.08 1.8A33.15 33.15 0 0110 7.655a33.15 33.15 0 013.328 1.645 29.944 29.944 0 014.08-1.8L10 3.017zM10 9.23a31.608 31.608 0 00-3.843 2.076 32.024 32.024 0 00-3.843-2.076V16.5A.5.5 0 003 17h14a.5.5 0 00.314-.9L10 9.23z" clipRule="evenodd" />
                </svg>
                {t('moderator')}
               </span>
            )}
            {/* Co-Moderator badge (delegated only) */}
            {!room.isModerator && user.id === delegatedModerator && (
              <span className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-violet-600/20 border border-violet-500/30 text-violet-700 dark:text-violet-300 text-xs font-medium">
                ☆ {t('selfModerator')}
              </span>
            )}
          </div>
        </div>
      </header>

      {/* ── Participants strip ── */}
      {participants.length > 0 && (
        <div className="border-b border-gray-200/40 bg-gray-100/30 dark:border-slate-800/40 dark:bg-slate-900/30">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-2 flex items-center gap-2 overflow-x-auto">
            <span className="text-gray-300 dark:text-slate-600 text-xs shrink-0">{t('online')}</span>
            {participants.map((p) => (
              <span
                key={p.userId}
                className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs border shrink-0 select-none ${
                  p.userId === room.moderatorId
                    ? 'bg-cyan-50 text-cyan-700 border-cyan-200 dark:bg-indigo-500/10 dark:text-indigo-300 dark:border-indigo-500/20'
                    : p.userId === delegatedModerator
                    ? 'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-500/10 dark:text-violet-300 dark:border-violet-500/20'
                    : 'bg-gray-100 text-gray-500 border-gray-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700'
                } ${room.isModerator && p.userId !== room.moderatorId && (delegatedModerator === null || p.userId === delegatedModerator) ? 'cursor-context-menu' : ''}`}
                onContextMenu={(e) => {
                  if (!room.isModerator || p.userId === room.moderatorId) return;
                  if (delegatedModerator !== null && p.userId !== delegatedModerator) return;
                  e.preventDefault();
                  setContextMenu({ x: e.clientX, y: e.clientY, userId: p.userId, displayName: p.displayName });
                }}
              >
                <span className="w-1.5 h-1.5 rounded-full bg-green-500 dark:bg-emerald-400 shrink-0" />
                {p.displayName}
                {p.userId === room.moderatorId && <span className="opacity-60"> ★</span>}
                {p.userId === delegatedModerator && p.userId !== room.moderatorId && <span className="opacity-60"> ☆</span>}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* ── Main content ── */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 flex flex-col">
        {/* ── Scoring progress bar ── */}
        {workItems.length > 0 && (() => {
          const scoredCount = workItems.filter((wi) => wi.storyPoints != null).length;
          const pct = Math.round((scoredCount / workItems.length) * 100);
          const milestones = [25, 50, 75];
          const complete = pct >= 100;
          return (
            <div className="mb-8 group relative">
              <div className="flex items-center justify-between mb-2">
                <span className="text-gray-400 dark:text-slate-500 text-xs font-medium">{t('scoringProgress')}</span>
                <span className={`font-mono text-xs font-bold transition-colors ${complete ? 'text-emerald-500 dark:text-emerald-400' : 'text-gray-500 dark:text-slate-400'}`}>
                  {scoredCount}/{workItems.length} · %{pct}
                </span>
              </div>
              <div className="relative h-3 rounded-full bg-gray-200 dark:bg-slate-800">
                {/* Fill */}
                <div
                  className={`h-full rounded-full transition-all duration-700 ease-out relative overflow-hidden ${
                    complete
                      ? 'bg-gradient-to-r from-emerald-500 to-teal-400'
                      : 'bg-gradient-to-r from-indigo-500 via-violet-500 to-indigo-400'
                  }`}
                  style={{ width: `${pct}%` }}
                >
                  {pct > 0 && (
                    <div className="absolute inset-0 -translate-x-full animate-shimmer bg-gradient-to-r from-transparent via-white/40 to-transparent" />
                  )}
                </div>
                {/* Milestone ticks */}
                {milestones.map((m) => (
                  <div
                    key={m}
                    className={`absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-2 h-2 rounded-full ring-2 transition-all duration-300 ${
                      pct >= m ? 'bg-white ring-emerald-400 scale-100' : 'bg-gray-400 dark:bg-slate-600 ring-transparent scale-75'
                    }`}
                    style={{ left: `${m}%` }}
                  />
                ))}
                {/* Riding marker */}
                {pct > 0 && (
                  <div
                    className="absolute -top-7 -translate-x-1/2 text-lg transition-all duration-700 ease-out animate-bounce-slow"
                    style={{ left: `${Math.min(pct, 100)}%` }}
                  >
                    {complete ? '🏁' : '🚀'}
                  </div>
                )}
              </div>
              {/* Tooltip */}
              <div className="pointer-events-none absolute -top-14 left-1/2 -translate-x-1/2 opacity-0 group-hover:opacity-100 transition-opacity duration-150 whitespace-nowrap">
                <span className="inline-block px-2.5 py-1 rounded-md bg-gray-900 dark:bg-slate-700 text-white text-xs shadow-lg">
                  {t('scoringProgressTooltip', { scored: scoredCount, total: workItems.length, percent: pct })}
                </span>
              </div>
            </div>
          );
        })()}

        {/* ── Milestone toast ── */}
        {milestoneToast && (
          <div className="fixed top-20 left-1/2 -translate-x-1/2 z-50 animate-toast-in">
            <div className="px-4 py-2.5 rounded-xl bg-indigo-600 text-white text-sm font-semibold shadow-lg shadow-indigo-600/30">
              {milestoneToast}
            </div>
          </div>
        )}

        {/* ── Completion celebration modal ── */}
        {showCelebration && celebrationStats && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm"
            onClick={() => setShowCelebration(false)}
          >
            <div
              className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-2xl p-8 w-full max-w-sm mx-4 shadow-2xl text-center animate-modal-pop"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="text-5xl mb-3">🎉</div>
              <h2 className="text-xl font-bold text-gray-900 dark:text-white mb-1">{t('celebrationTitle')}</h2>
              <p className="text-sm text-gray-500 dark:text-slate-400 mb-6">
                {t('celebrationSubtitle', { sprintName: room.sprintName })}
              </p>
              <div className="grid grid-cols-2 gap-3 mb-6">
                <div className="bg-indigo-50 dark:bg-indigo-900/20 border border-indigo-200 dark:border-indigo-800 rounded-xl p-3">
                  <div className="text-2xl font-bold text-indigo-600 dark:text-indigo-400">{celebrationStats.items}</div>
                  <div className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">{t('celebrationStatsItems')}</div>
                </div>
                <div className="bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800 rounded-xl p-3">
                  <div className="text-2xl font-bold text-emerald-600 dark:text-emerald-400">{celebrationStats.points}</div>
                  <div className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">{t('celebrationStatsPoints')}</div>
                </div>
              </div>
              <button
                onClick={() => setShowCelebration(false)}
                className="w-full py-2.5 text-sm rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold transition-colors"
              >
                {t('celebrationClose')}
              </button>
            </div>
          </div>
        )}

        {view === 'list' ? (
          <>
            <div className="flex items-center justify-between mb-5">
              <div>
                <h1 className="text-lg font-bold text-gray-900 dark:text-white">{room.sprintName}</h1>
                <p className="text-gray-400 dark:text-slate-500 text-sm">{room.organization} · {room.projectName}</p>
              </div>
              {!isEffectiveModerator && !user.isGuest && (
                <span className="text-gray-400 dark:text-slate-500 text-xs">{t('clickItemHint')}</span>
              )}
              {isEffectiveModerator && (
                <span className="text-gray-400 dark:text-slate-500 text-xs">{t('clickItemModeratorHint')}</span>
              )}
            </div>
            {user.isGuest && !isEffectiveModerator ? (
              <div className="flex-1 flex flex-col items-center justify-center text-center py-20">
                <div className="w-12 h-12 rounded-full bg-gray-100 border border-gray-200 dark:bg-slate-800 dark:border-slate-700 flex items-center justify-center mb-4">
                  <svg className="w-5 h-5 text-gray-400 dark:text-slate-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 6v6l4 2m6-2a10 10 0 11-20 0 10 10 0 0120 0z" />
                  </svg>
                </div>
                <p className="text-gray-600 dark:text-slate-400 font-medium">{t('waitingForModerator')}</p>
                <p className="text-gray-400 dark:text-slate-600 text-sm mt-1">{t('waitingForModeratorDesc')}</p>
              </div>
            ) : (
              <WorkItemList
                items={workItems}
                loading={itemsLoading}
                error={itemsError}
                canUpdatePat={isEffectiveModerator && !!room.projectId}
                onUpdatePat={handleUpdatePat}
                onSelectItem={handleSelectItem}
                isModerator={isEffectiveModerator}
                onEstimateAll={isEffectiveModerator ? handleEstimateAll : undefined}
                onCancelEstimateAll={handleCancelEstimateAll}
                estimatingItems={estimatingItems}
                isEstimatingAll={isEstimatingAll}
                savedAiEstimates={savedAiEstimates}
                adoOrg={room.organization}
                adoProject={room.projectName}
                filters={workItemFilters}
                onFiltersChange={setWorkItemFilters}
                showScoredFilter
              />
            )}
          </>
        ) : currentWorkItem ? (
          <WorkItemDetail
            workItem={currentWorkItem}
            roomCode={room.code}
            adoOrg={room.organization}
            adoProject={room.projectName}
            isModerator={isEffectiveModerator}
            userId={user.id}
            scoringActive={scoringActive}
            revealed={revealed}
            votes={
              scoringActive && !revealed
                ? participants.map((p) => {
                    const v = votes.find((vt) => vt.userId === p.userId);
                    return v ?? { userId: p.userId, displayName: p.displayName, hasVoted: false, score: null };
                  })
                : votes
            }
            stats={stats}
            myScore={myScore}
            onStartScoring={handleStartScoring}
            onCastVote={handleCastVote}
            onReveal={handleReveal}
            onReset={handleReset}
            onRoundReset={handleRoundReset}
            onBack={handleBack}
            onNextItem={isEffectiveModerator ? handleNextItem : undefined}
            onPrevItem={isEffectiveModerator ? handlePrevItem : undefined}
            hasNext={isEffectiveModerator ? hasNextItem : undefined}
            hasPrev={isEffectiveModerator ? hasPrevItem : undefined}
            onUpdateWorkItem={isEffectiveModerator ? handleUpdateWorkItem : undefined}
            aiEstimate={isEffectiveModerator ? aiEstimate : revealed ? aiEstimate : null}
            aiLoading={aiLoading}
            aiError={aiError}
            savedAiEstimate={savedAiEstimates.get(currentWorkItem.id) ?? null}
            isBeingBatchEstimated={estimatingItems.has(currentWorkItem.id)}
            onReanalyze={isEffectiveModerator ? handleAIEstimate : undefined}
          />
        ) : null}
      </main>

      {/* ── Moderator promotion/demotion toast ── */}
      {moderatorToast && (
        <div className={`fixed top-6 left-1/2 -translate-x-1/2 z-50 px-5 py-3 rounded-xl shadow-xl font-medium text-sm flex items-center gap-2 transition-all ${
          moderatorToast === 'granted'
            ? 'bg-violet-600 text-white'
            : 'bg-slate-700 text-slate-300'
        }`}>
          {moderatorToast === 'granted' ? '☆ ' : ''}
          {t(moderatorToast === 'granted' ? 'moderatorGranted' : 'moderatorRevoked')}
        </div>
      )}

      {/* ── Context menu (right-click on participant pill) ── */}
      {contextMenu && (
        <div
          className="fixed z-50 bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-lg shadow-lg py-1 min-w-[160px]"
          style={{ top: contextMenu.y, left: contextMenu.x }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="px-3 py-1.5 text-xs text-gray-400 dark:text-slate-500 font-medium border-b border-gray-100 dark:border-slate-700">
            {contextMenu.displayName}
          </div>
          {contextMenu.userId === delegatedModerator ? (
            <button
              onClick={() => handleRevokeModerator(contextMenu.userId)}
              className="w-full text-left px-3 py-2 text-sm text-red-600 dark:text-red-400 hover:bg-gray-50 dark:hover:bg-slate-700 transition-colors"
            >
              {t('revokeModerator')}
            </button>
          ) : (
            <button
              onClick={() => handleGrantModerator(contextMenu.userId)}
              className="w-full text-left px-3 py-2 text-sm text-violet-600 dark:text-violet-400 hover:bg-gray-50 dark:hover:bg-slate-700 transition-colors"
            >
              {t('grantModerator')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
