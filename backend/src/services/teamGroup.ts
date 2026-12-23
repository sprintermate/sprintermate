/**
 * One Azure DevOps team, many Sprintermate projects.
 *
 * Every user adds their own project row (own PAT, own display name), so the
 * same ADO team can appear several times — added by different people, or
 * reached through an organization alias such as {org}.visualstudio.com. The
 * team's poker scores and AI estimates belong to the team: the metrics page
 * merges the rows of every project in the team's group.
 *
 * Two project rows are the same team when
 *   - their ADO team GUIDs match (resolved with each row's own PAT), or
 *   - organization, ADO project name and team name match, ignoring case
 *     (organization names are unique in Azure DevOps).
 *
 * A viewer sees the merged data only after their own PAT proves it can read
 * that team (verifyTeamAccess); otherwise only their own project's rows.
 */
import { Op, fn, col, where as sqlWhere, Transaction } from 'sequelize';
import { sequelize, Project, Sprint, WorkItemScoreRecord, WorkItemAIEstimate } from '../db/schema';
import { decrypt } from '../utils/crypto';
import { patAuthHeader, resolveTeamIdentity } from './azDevops';
import { childLogger } from '../utils/logger';

const log = childLogger('teamGroup');

export interface ProjectRow {
  id: string;
  user_id: string;
  name: string;
  display_name: string | null;
  organization: string;
  team: string | null;
  encrypted_pat: string | null;
  ado_project_id: string | null;
  ado_team_id: string | null;
  created_at: string;
}

function plain(row: any): ProjectRow {
  return (row?.get ? row.get({ plain: true }) : row) as ProjectRow;
}

const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

/** ADO team of a project: `team`, or the project's default team, which carries the project's name. */
export function teamNameOf(p: Pick<ProjectRow, 'name' | 'team'>): string {
  return p.team?.trim() || p.name;
}

export function teamNameKey(p: Pick<ProjectRow, 'organization' | 'name' | 'team'>): string {
  return `${norm(p.organization)}/${norm(p.name)}/${norm(teamNameOf(p))}`;
}

/** The Authorization header for a project's own PAT, or null when it has none or it cannot be decrypted. */
export function projectAuthHeader(p: Pick<ProjectRow, 'encrypted_pat'>): string | null {
  if (!p.encrypted_pat) return null;
  try {
    return patAuthHeader(decrypt(p.encrypted_pat));
  } catch (err) {
    log.warn('could not decrypt project PAT', { err });
    return null;
  }
}

// ── Access verification ─────────────────────────────────────────────────────

interface AccessResult {
  verified: boolean;
  /** Why the team could not be verified, for the page to show. */
  reason?: 'no_pat' | 'ado_refused' | 'ado_unreachable';
}

const ACCESS_TTL_MS = 10 * 60 * 1000;
const accessCache = new Map<string, { at: number; result: AccessResult; patFingerprint: string }>();

/**
 * Checks with the project's own PAT that it can read the team, and stores the
 * team's GUIDs on the project. Cached for ten minutes per project and PAT.
 */
export async function verifyTeamAccess(projectRow: any): Promise<AccessResult> {
  const p = plain(projectRow);
  const header = projectAuthHeader(p);
  if (!header) return { verified: false, reason: 'no_pat' };

  const fingerprint = p.encrypted_pat ?? '';
  const cached = accessCache.get(p.id);
  if (cached && cached.patFingerprint === fingerprint && Date.now() - cached.at < ACCESS_TTL_MS) {
    return cached.result;
  }

  let result: AccessResult;
  try {
    const identity = await resolveTeamIdentity(p.organization, p.name, teamNameOf(p), header);
    if (!identity) {
      result = { verified: false, reason: 'ado_refused' };
    } else {
      result = { verified: true };
      const changes: Partial<ProjectRow> = {};
      if (identity.projectId && identity.projectId !== p.ado_project_id) changes.ado_project_id = identity.projectId;
      if (identity.teamId && identity.teamId !== p.ado_team_id) changes.ado_team_id = identity.teamId;
      if (Object.keys(changes).length > 0) {
        await Project.update(changes, { where: { id: p.id } });
      }
    }
  } catch (err) {
    log.warn('team access check failed', { err, projectId: p.id });
    // Do not cache a network failure: the next request tries again.
    return { verified: false, reason: 'ado_unreachable' };
  }

  accessCache.set(p.id, { at: Date.now(), result, patFingerprint: fingerprint });
  return result;
}

/** Forget a cached verification, e.g. after the PAT or the team changed. */
export function forgetTeamAccess(projectId: string): void {
  accessCache.delete(projectId);
}

// ── Group lookup ────────────────────────────────────────────────────────────

/**
 * Every project row of the same ADO team as `projectRow`, itself included.
 * Matches are followed transitively: a row reached through an organization
 * alias (same GUID) brings in the rows that share its names, and vice versa.
 */
export async function findTeamGroup(projectRow: any, transaction?: Transaction): Promise<ProjectRow[]> {
  const start = plain(projectRow);
  const group = new Map<string, ProjectRow>([[start.id, start]]);
  const keys = new Set([teamNameKey(start)]);
  const teamIds = new Set(start.ado_team_id ? [start.ado_team_id] : []);
  const names = new Set([norm(start.name)]);

  for (let round = 0; round < 5; round++) {
    const or: any[] = [sqlWhere(fn('lower', col('name')), { [Op.in]: Array.from(names) })];
    if (teamIds.size > 0) or.push({ ado_team_id: { [Op.in]: Array.from(teamIds) } });
    const candidates = (await Project.findAll({ where: { [Op.or]: or }, transaction })).map(plain);

    let grew = false;
    for (const c of candidates) {
      if (group.has(c.id)) continue;
      if (keys.has(teamNameKey(c)) || (!!c.ado_team_id && teamIds.has(c.ado_team_id))) {
        group.set(c.id, c);
        keys.add(teamNameKey(c));
        names.add(norm(c.name));
        if (c.ado_team_id) teamIds.add(c.ado_team_id);
        grew = true;
      }
    }
    if (!grew) break;
  }
  return Array.from(group.values());
}

// ── Keeping shared history when a project is deleted ───────────────────────

/**
 * Before a project is deleted, hands its score records and AI estimates to
 * another verified project of the same team, so one person removing their
 * project does not erase the team's history. Where both hold a row for the
 * same work item, the more recently updated one wins. Without such a project
 * nothing moves and the rows are deleted with the project, as before.
 */
export async function handOverTeamData(projectRow: any): Promise<{ movedTo: string | null; records: number }> {
  const p = plain(projectRow);
  return sequelize.transaction(async (transaction) => {
    const heirs = (await findTeamGroup(p, transaction))
      .filter(c => c.id !== p.id && !!c.ado_team_id)
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
    const heir = heirs[0];
    if (!heir) return { movedTo: null, records: 0 };

    const [mySprints, heirSprints] = await Promise.all([
      Sprint.findAll({ where: { project_id: p.id }, transaction }),
      Sprint.findAll({ where: { project_id: heir.id }, transaction }),
    ]);
    const myAdoSprint = new Map(mySprints.map((s: any) => [s.get('id') as string, s.get('ado_sprint_id') as string | null]));
    const heirSprintByAdo = new Map(heirSprints.map((s: any) => [s.get('ado_sprint_id') as string, s.get('id') as string]));
    const mapSprint = (sprintId: string | null) => {
      if (!sprintId) return null;
      const ado = myAdoSprint.get(sprintId);
      return (ado && heirSprintByAdo.get(ado)) ?? null;
    };

    let moved = 0;
    const records = await WorkItemScoreRecord.findAll({ where: { project_id: p.id }, transaction });
    for (const rec of records) {
      const r = rec.get({ plain: true }) as any;
      const existing = await WorkItemScoreRecord.findOne({
        where: { project_id: heir.id, work_item_id: r.work_item_id }, transaction,
      });
      if (existing) {
        const e = existing.get({ plain: true }) as any;
        if (r.updated_at > e.updated_at) {
          await existing.update({
            ai_score: r.ai_score ?? e.ai_score,
            user_avg_score: r.user_avg_score,
            sprint_id: mapSprint(r.sprint_id) ?? e.sprint_id,
            work_item_type: r.work_item_type ?? e.work_item_type,
            title: r.title ?? e.title,
            updated_at: r.updated_at,
          }, { transaction });
        }
        await rec.destroy({ transaction });
      } else {
        await rec.update({ project_id: heir.id, sprint_id: mapSprint(r.sprint_id) }, { transaction });
      }
      moved++;
    }

    const estimates = await WorkItemAIEstimate.findAll({ where: { project_id: p.id }, transaction });
    for (const est of estimates) {
      const e = est.get({ plain: true }) as any;
      const existing = await WorkItemAIEstimate.findOne({
        where: { project_id: heir.id, work_item_id: e.work_item_id }, transaction,
      });
      if (existing) {
        if (e.updated_at > (existing.get('updated_at') as string)) {
          await existing.update({
            story_point: e.story_point,
            confidence: e.confidence,
            analysis: e.analysis,
            similar_items: e.similar_items,
            updated_at: e.updated_at,
          }, { transaction });
        }
        await est.destroy({ transaction });
      } else {
        await est.update({ project_id: heir.id }, { transaction });
      }
    }

    log.info('handed team data to another project before delete', { from: p.id, to: heir.id, records: moved });
    return { movedTo: heir.id, records: moved };
  });
}
