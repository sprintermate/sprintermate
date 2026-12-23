import { createHash } from 'crypto';
import { Router } from 'express';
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

type BoardBasis = 'iteration' | 'closed' | 'created';
const BOARD_BASES: ReadonlySet<string> = new Set<BoardBasis>(['iteration', 'closed', 'created']);
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const BOARD_TOP = 20000;
const BOARD_MAX_DAYS = 3700; // about ten years
const BOARD_TTL_MS = 5 * 60_000;
const boardCache = new Map<string, { at: number; body: unknown }>();

/** A real calendar day as YYYY-MM-DD (2025-02-30 is not one). */
function isDay(s: string): boolean {
  if (!DAY.test(s)) return false;
  const t = Date.parse(`${s}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === s;
}

/**
 * GET /api/metrics/projects/:projectId/board?from=YYYY-MM-DD&to=YYYY-MM-DD&basis=iteration|closed|created
 *
 * Every work item on the team's board (its area paths) with story points whose
 * date falls in the range, whether or not it was scored in Sprintermate:
 * - iteration: the item sits in a team sprint that starts in the range
 * - closed / created: the item's closed or created date is in the range
 * Removed items are left out. Read with the project's own PAT; answers are
 * cached for five minutes (refresh=1 skips the cache).
 */
router.get('/projects/:projectId/board', async (req, res) => {
  const userId = req.user!.id;
  const from = String(req.query.from ?? '');
  const to = String(req.query.to ?? '');
  const basis = String(req.query.basis ?? 'iteration') as BoardBasis;
  if (!isDay(from) || !isDay(to) || from > to || !BOARD_BASES.has(basis)) {
    res.status(400).json({ error: 'invalid_range' });
    return;
  }
  if ((Date.parse(to) - Date.parse(from)) / 864e5 > BOARD_MAX_DAYS) {
    res.status(400).json({ error: 'range_too_long' });
    return;
  }

  try {
    const projectRow = await Project.findOne({ where: { id: req.params.projectId, user_id: userId } });
    if (!projectRow) {
      res.status(404).json({ error: 'Project not found' });
      return;
    }
    const project = projectRow.get({ plain: true }) as ProjectRow;
    const authHeader = projectAuthHeader(project);
    if (!authHeader) {
      res.status(400).json({ error: 'no_pat' });
      return;
    }

    // A changed PAT or ADO target must not be answered from the cache
    const settings = createHash('sha256')
      .update([project.organization, project.name, teamNameOf(project), project.encrypted_pat ?? ''].join('\n'))
      .digest('hex')
      .slice(0, 16);
    const cacheKey = [project.id, settings, basis, from, to].join('|');
    const cached = boardCache.get(cacheKey);
    if (cached && req.query.refresh !== '1' && Date.now() - cached.at < BOARD_TTL_MS) {
      res.json(cached.body);
      return;
    }

    const org = project.organization;
    const adoProject = project.name;
    const team = teamNameOf(project);

    let scope: Awaited<ReturnType<typeof getTeamFieldValues>>;
    let sprints: Awaited<ReturnType<typeof listSprints>>;
    let types: AdoWorkItemTypeInfo[];
    try {
      [scope, sprints, types] = await Promise.all([
        getTeamFieldValues(org, adoProject, team, authHeader),
        listSprints(org, adoProject, team, authHeader),
        listWorkItemTypes(org, adoProject, authHeader),
      ]);
    } catch (err: any) {
      res.status(502).json({ error: 'ado_error', message: String(err?.message ?? err) });
      return;
    }

    const iterationByPath = new Map(sprints.map(s => [s.path.toLowerCase(), s]));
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

    let dateClause: string | null;
    if (basis === 'iteration') {
      const paths = sprints
        .filter(s => s.startDate && s.startDate.slice(0, 10) >= from && s.startDate.slice(0, 10) <= to)
        .map(s => s.path);
      dateClause = paths.length ? `[System.IterationPath] IN (${paths.map(wiqlString).join(', ')})` : null;
    } else {
      const dateField = basis === 'closed' ? 'Microsoft.VSTS.Common.ClosedDate' : 'System.CreatedDate';
      dateClause = `[${dateField}] >= ${wiqlString(from)} AND [${dateField}] <= ${wiqlString(to)}`;
    }

    let ids: number[] = [];
    if (scopeClause && dateClause) {
      const query = [
        'SELECT [System.Id] FROM WorkItems',
        'WHERE [System.TeamProject] = @project',
        `AND (${scopeClause})`,
        'AND [Microsoft.VSTS.Scheduling.StoryPoints] > 0',
        removedStates.length ? `AND [System.State] NOT IN (${removedStates.map(wiqlString).join(', ')})` : '',
        `AND ${dateClause}`,
        'ORDER BY [System.Id]',
      ].filter(Boolean).join(' ');
      try {
        ids = await queryWorkItemIds(org, adoProject, query, authHeader, BOARD_TOP);
      } catch (err: any) {
        res.status(502).json({ error: 'ado_error', message: String(err?.message ?? err) });
        return;
      }
    }

    const facts = await getWorkItemFacts(org, adoProject, ids, authHeader);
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
      range: { from, to, basis },
      items,
      truncated: ids.length >= BOARD_TOP,
      excludedStates: removedStates,
      scope: { field, values: scope.values.map(v => v.value) },
      options: { workItemTypes: types },
    };
    boardCache.set(cacheKey, { at: Date.now(), body });
    if (boardCache.size > 100) boardCache.delete(boardCache.keys().next().value as string);
    res.json(body);
  } catch (err: any) {
    log.error('Error building board metrics', { err });
    res.status(500).json({ error: err.message ?? 'Failed to load board metrics' });
  }
});

export default router;
