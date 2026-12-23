import { createHash } from 'crypto';
import { Router, Request, Response } from 'express';
import { Op } from 'sequelize';
import requireAuth from '../middleware/requireAuth';
import { Project, Sprint, User, WorkItemScoreRecord, WorkItemAIEstimate } from '../db/schema';
import {
  buildWorkItemUrl,
  getTeamFieldValues,
  getWorkItemFacts,
  listSprints,
  listWorkItemTypes,
  queryWorkItemIds,
  wiqlString,
  AdoSprint,
  AdoWorkItemFacts,
  AdoWorkItemTypeInfo,
} from '../services/azDevops';
import { findTeamGroup, projectAuthHeader, teamNameOf, verifyTeamAccess, ProjectRow } from '../services/teamGroup';
import { childLogger } from '../utils/logger';

const log = childLogger('metrics');
const router = Router();

router.use(requireAuth);

/** One scored work item of the team, after merging every project's records. */
interface EstimationItem {
  workItemId: number;
  title: string | null;
  url: string;
  type: string | null;
  state: string | null;
  /** The team's final story points from the poker room. */
  teamScore: number;
  aiScore: number | null;
  /** Story points on the board now (may differ if edited after the session). */
  boardStoryPoints: number | null;
  /** When the team last scored it, and when first. */
  scoredAt: string;
  firstScoredAt: string;
  createdDate: string | null;
  closedDate: string | null;
  iterationPath: string | null;
  iterationName: string | null;
  iterationStart: string | null;
  iterationFinish: string | null;
  areaPath: string | null;
  /** False when ADO did not return the item; fields then come from the saved snapshot. */
  live: boolean;
  /** How many project records were merged into this item (>1: scored by several people). */
  mergedRecords: number;
}

/**
 * GET /api/metrics/projects/:projectId/estimation
 *
 * AI vs team scores of every work item the team scored in Sprintermate. The
 * page filters and aggregates the items itself; the filter options (work item
 * types and their states) come from the project's Azure DevOps process.
 */
router.get('/projects/:projectId/estimation', async (req, res) => {
  const userId = req.user!.id;
  try {
    const projectRow = await Project.findOne({ where: { id: req.params.projectId, user_id: userId } });
    if (!projectRow) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const project = projectRow.get({ plain: true }) as ProjectRow;
    const authHeader = projectAuthHeader(project);

    // Shared team data only for a viewer whose own PAT can read the team
    const access = await verifyTeamAccess(projectRow);
    const refreshed = (await Project.findByPk(project.id))?.get({ plain: true }) as ProjectRow ?? project;
    const group = access.verified ? await findTeamGroup(refreshed) : [refreshed];
    const groupIds = group.map(g => g.id);

    const [records, estimates] = await Promise.all([
      WorkItemScoreRecord.findAll({ where: { project_id: { [Op.in]: groupIds } } }),
      WorkItemAIEstimate.findAll({
        where: { project_id: { [Op.in]: groupIds } },
        attributes: ['work_item_id', 'story_point', 'updated_at'],
      }),
    ]);
    const rows = records.map(r => r.get({ plain: true }) as any);

    // One item per work item id: the most recent scoring wins (the same item
    // scored by two people, or twice in one sprint, counts once).
    const byItem = new Map<number, any[]>();
    for (const r of rows) {
      const list = byItem.get(r.work_item_id) ?? [];
      list.push(r);
      byItem.set(r.work_item_id, list);
    }
    const latestEstimate = new Map<number, number>();
    for (const e of estimates.map(x => x.get({ plain: true }) as any).sort((a, b) => a.updated_at.localeCompare(b.updated_at))) {
      if (Number.isFinite(e.story_point)) latestEstimate.set(e.work_item_id, e.story_point);
    }

    const sprintIds = Array.from(new Set(rows.map(r => r.sprint_id).filter(Boolean)));
    const sprintRows = sprintIds.length
      ? (await Sprint.findAll({ where: { id: { [Op.in]: sprintIds } } })).map(s => s.get({ plain: true }) as any)
      : [];
    const sprintById = new Map(sprintRows.map(s => [s.id, s]));

    // Live work item facts and the team's iterations, read with the viewer's own PAT
    let facts = new Map<number, AdoWorkItemFacts>();
    let types: AdoWorkItemTypeInfo[] = [];
    const iterationByPath = new Map<string, { name: string; start: string | null; finish: string | null }>();
    let adoError: string | null = null;
    if (authHeader) {
      const [factsResult, typesResult, sprintsResult] = await Promise.allSettled([
        getWorkItemFacts(project.organization, project.name, Array.from(byItem.keys()), authHeader),
        listWorkItemTypes(project.organization, project.name, authHeader),
        listSprints(project.organization, project.name, teamNameOf(project), authHeader),
      ]);
      if (factsResult.status === 'fulfilled') facts = factsResult.value;
      else adoError = String(factsResult.reason?.message ?? factsResult.reason);
      if (typesResult.status === 'fulfilled') types = typesResult.value;
      else adoError ??= String(typesResult.reason?.message ?? typesResult.reason);
      if (sprintsResult.status === 'fulfilled') {
        for (const s of sprintsResult.value) {
          iterationByPath.set(s.path.toLowerCase(), { name: s.name, start: s.startDate ?? null, finish: s.finishDate ?? null });
        }
      }
    } else {
      adoError = 'no_pat';
    }

    const items: EstimationItem[] = [];
    const snapshotUpdates: Array<{ id: string; work_item_type: string; title: string }> = [];
    for (const [workItemId, list] of byItem) {
      list.sort((a, b) => b.updated_at.localeCompare(a.updated_at));
      const winner = list[0];
      const ai = list.find(r => r.ai_score != null)?.ai_score ?? latestEstimate.get(workItemId) ?? null;
      const f = facts.get(workItemId);
      const sprint = winner.sprint_id ? sprintById.get(winner.sprint_id) : undefined;
      const iteration = f?.iterationPath ? iterationByPath.get(f.iterationPath.toLowerCase()) : undefined;

      for (const r of list) {
        if (f && f.workItemType && (r.work_item_type !== f.workItemType || r.title !== f.title)) {
          snapshotUpdates.push({ id: r.id, work_item_type: f.workItemType, title: f.title });
        }
      }

      items.push({
        workItemId,
        title: f?.title ?? list.find(r => r.title)?.title ?? null,
        url: buildWorkItemUrl(project.organization, project.name, workItemId),
        type: f?.workItemType || list.find(r => r.work_item_type)?.work_item_type || null,
        state: f?.state ?? null,
        teamScore: Number(winner.user_avg_score),
        aiScore: ai == null ? null : Number(ai),
        boardStoryPoints: f?.storyPoints ?? null,
        scoredAt: winner.updated_at,
        firstScoredAt: list.reduce((min: string, r: any) => (r.created_at < min ? r.created_at : min), winner.created_at),
        createdDate: f?.createdDate ?? null,
        closedDate: f?.closedDate ?? null,
        iterationPath: f?.iterationPath ?? sprint?.path ?? null,
        iterationName: iteration?.name ?? sprint?.name ?? null,
        iterationStart: iteration?.start ?? sprint?.start_date ?? null,
        iterationFinish: iteration?.finish ?? sprint?.finish_date ?? null,
        areaPath: f?.areaPath ?? null,
        live: !!f,
        mergedRecords: list.length,
      });
    }
    items.sort((a, b) => b.scoredAt.localeCompare(a.scoredAt));

    // Keep the saved snapshot current, so filters still work if ADO is unreachable later
    if (snapshotUpdates.length > 0) {
      Promise.all(snapshotUpdates.map(u =>
        WorkItemScoreRecord.update({ work_item_type: u.work_item_type, title: u.title }, { where: { id: u.id } }),
      )).catch(err => log.warn('could not refresh score record snapshots', { err }));
    }

    const owners = await User.findAll({
      where: { id: { [Op.in]: Array.from(new Set(group.map(g => g.user_id))) } },
      attributes: ['id', 'display_name'],
    });
    const ownerName = new Map(owners.map(o => [o.get('id') as string, o.get('display_name') as string]));
    const recordsByProject = new Map<string, number>();
    for (const r of rows) recordsByProject.set(r.project_id, (recordsByProject.get(r.project_id) ?? 0) + 1);

    res.json({
      project: {
        id: project.id,
        displayName: project.display_name || project.name,
        organization: project.organization,
        adoProject: project.name,
        team: teamNameOf(project),
      },
      sharing: {
        verified: access.verified,
        reason: access.reason ?? null,
        projects: group.map(g => ({
          id: g.id,
          label: g.display_name || g.name,
          organization: g.organization,
          ownerName: ownerName.get(g.user_id) ?? null,
          isMine: g.user_id === userId,
          records: recordsByProject.get(g.id) ?? 0,
        })),
        records: rows.length,
        items: items.length,
      },
      ado: { ok: adoError == null, error: adoError },
      options: { workItemTypes: types },
      items,
    });
  } catch (err: any) {
    log.error('Error building estimation metrics', { err });
    res.status(500).json({ error: err.message ?? 'Failed to load estimation metrics' });
  }
});

/** One work item on the team's board that has story points. */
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

const SPRINT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_SPRINTS = 60;
const BOARD_TOP = 20000;
const ADO_TTL_MS = 5 * 60_000;
const boardCache = new Map<string, { at: number; body: unknown }>();
const sprintCache = new Map<string, { at: number; sprints: AdoSprint[] }>();

function remember<T>(cache: Map<string, T>, key: string, value: T): void {
  cache.set(key, value);
  if (cache.size > 100) cache.delete(cache.keys().next().value as string);
}

/** ADO refused the PAT (expired, revoked, no access), or another ADO failure. */
function adoError(err: any): { error: string; message: string } {
  const message = String(err?.message ?? err);
  return { error: /\b(401|403)\b|non-JSON response/.test(message) ? 'pat_refused' : 'ado_error', message };
}

/** The user's project with its ADO auth, and a fingerprint of its ADO settings for cache keys. */
async function boardContext(req: Request, res: Response) {
  const projectRow = await Project.findOne({ where: { id: req.params.projectId, user_id: req.user!.id } });
  if (!projectRow) {
    res.status(404).json({ error: 'Project not found' });
    return null;
  }
  const project = projectRow.get({ plain: true }) as ProjectRow;
  const authHeader = projectAuthHeader(project);
  if (!authHeader) {
    res.status(400).json({ error: 'no_pat' });
    return null;
  }
  // A changed PAT or ADO target must not be answered from a cache
  const settings = createHash('sha256')
    .update([project.organization, project.name, teamNameOf(project), project.encrypted_pat ?? ''].join('\n'))
    .digest('hex')
    .slice(0, 16);
  return { project, authHeader, settings, team: teamNameOf(project) };
}

/** The team's sprints, newest first (undated ones last); cached for five minutes. */
async function teamSprints(ctx: NonNullable<Awaited<ReturnType<typeof boardContext>>>, refresh: boolean): Promise<AdoSprint[]> {
  const key = `${ctx.project.id}|${ctx.settings}`;
  const cached = sprintCache.get(key);
  if (cached && !refresh && Date.now() - cached.at < ADO_TTL_MS) return cached.sprints;
  const sprints = (await listSprints(ctx.project.organization, ctx.project.name, ctx.team, ctx.authHeader))
    .sort((a, b) => (b.startDate ?? '').localeCompare(a.startDate ?? ''));
  remember(sprintCache, key, { at: Date.now(), sprints });
  return sprints;
}

/**
 * GET /api/metrics/projects/:projectId/sprints[?refresh=1]
 *
 * The team's sprints in Azure DevOps (id, name, path, start and finish dates),
 * newest first: what the metrics page offers to pick from.
 */
router.get('/projects/:projectId/sprints', async (req, res) => {
  try {
    const ctx = await boardContext(req, res);
    if (!ctx) return;
    try {
      const sprints = await teamSprints(ctx, req.query.refresh === '1');
      res.json({
        sprints: sprints.map(s => ({ id: s.id, name: s.name, path: s.path, startDate: s.startDate ?? null, finishDate: s.finishDate ?? null })),
      });
    } catch (err) {
      res.status(502).json(adoError(err));
    }
  } catch (err: any) {
    log.error('Error listing sprints for metrics', { err });
    res.status(500).json({ error: err.message ?? 'Failed to list sprints' });
  }
});

/**
 * GET /api/metrics/projects/:projectId/board?sprints=<id>,<id>[&refresh=1]
 *
 * Every work item on the team's board (its area paths) with story points in
 * the given team sprints (ADO iteration ids), whether or not it was scored in
 * Sprintermate. Removed items are left out. Read with the project's own PAT;
 * answers are cached for five minutes (refresh=1 skips the cache).
 */
router.get('/projects/:projectId/board', async (req, res) => {
  const requested = Array.from(new Set(String(req.query.sprints ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean)));
  if (requested.length === 0 || requested.length > MAX_SPRINTS || !requested.every(id => SPRINT_ID.test(id))) {
    res.status(400).json({ error: 'invalid_sprints' });
    return;
  }
  requested.sort();
  const refresh = req.query.refresh === '1';

  try {
    const ctx = await boardContext(req, res);
    if (!ctx) return;
    const cacheKey = [ctx.project.id, ctx.settings, requested.join(',')].join('|');
    const cached = boardCache.get(cacheKey);
    if (cached && !refresh && Date.now() - cached.at < ADO_TTL_MS) {
      res.json(cached.body);
      return;
    }

    const org = ctx.project.organization;
    const adoProject = ctx.project.name;

    let scope: Awaited<ReturnType<typeof getTeamFieldValues>>;
    let sprints: AdoSprint[];
    let types: AdoWorkItemTypeInfo[];
    try {
      [scope, sprints, types] = await Promise.all([
        getTeamFieldValues(org, adoProject, ctx.team, ctx.authHeader),
        teamSprints(ctx, refresh),
        listWorkItemTypes(org, adoProject, ctx.authHeader),
      ]);
    } catch (err) {
      res.status(502).json(adoError(err));
      return;
    }

    const iterationByPath = new Map(sprints.map(s => [s.path.toLowerCase(), s]));
    const selected = sprints.filter(s => requested.includes(s.id.toLowerCase()));
    const removedStates = Array.from(new Set(
      types.flatMap(t => t.states.filter(st => st.category === 'Removed').map(st => st.name)),
    ));

    // The team's board: its team field values (area paths, usually with children)
    const field = /^[\w.]+$/.test(scope.field) ? scope.field : 'System.AreaPath';
    const scopeClause = scope.values
      .map(v => (field === 'System.AreaPath' && v.includeChildren
        ? `[${field}] UNDER ${wiqlString(v.value)}`
        : `[${field}] = ${wiqlString(v.value)}`))
      .join(' OR ');

    let ids: number[] = [];
    if (scopeClause && selected.length > 0) {
      const query = [
        'SELECT [System.Id] FROM WorkItems',
        'WHERE [System.TeamProject] = @project',
        `AND (${scopeClause})`,
        'AND [Microsoft.VSTS.Scheduling.StoryPoints] > 0',
        removedStates.length ? `AND [System.State] NOT IN (${removedStates.map(wiqlString).join(', ')})` : '',
        `AND [System.IterationPath] IN (${selected.map(s => wiqlString(s.path)).join(', ')})`,
        'ORDER BY [System.Id]',
      ].filter(Boolean).join(' ');
      try {
        ids = await queryWorkItemIds(org, adoProject, query, ctx.authHeader, BOARD_TOP);
      } catch (err) {
        res.status(502).json(adoError(err));
        return;
      }
    }

    const facts = await getWorkItemFacts(org, adoProject, ids, ctx.authHeader);
    const items: BoardItem[] = [];
    for (const id of ids) {
      const f = facts.get(id);
      if (!f || f.storyPoints == null || !(f.storyPoints > 0)) continue;
      const iteration = f.iterationPath ? iterationByPath.get(f.iterationPath.toLowerCase()) : undefined;
      items.push({
        workItemId: id,
        title: f.title,
        url: buildWorkItemUrl(org, adoProject, id),
        type: f.workItemType,
        state: f.state,
        storyPoints: f.storyPoints,
        createdDate: f.createdDate,
        closedDate: f.closedDate,
        iterationPath: f.iterationPath,
        iterationName: iteration?.name ?? f.iterationPath?.split('\\').pop() ?? null,
        iterationStart: iteration?.startDate ?? null,
      });
    }

    const body = {
      sprints: selected.map(s => s.id),
      items,
      truncated: ids.length >= BOARD_TOP,
      excludedStates: removedStates,
      scope: { field, values: scope.values.map(v => v.value) },
      options: { workItemTypes: types },
    };
    remember(boardCache, cacheKey, { at: Date.now(), body });
    res.json(body);
  } catch (err: any) {
    log.error('Error building board metrics', { err });
    res.status(500).json({ error: err.message ?? 'Failed to load board metrics' });
  }
});

export default router;
