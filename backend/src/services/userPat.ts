/**
 * The user's Azure DevOps Personal Access Token: one per user, asked for after
 * sign-in when it is missing or no longer accepted.
 *
 * Every ADO call still reads the PAT of the project it works on, so saving the
 * user's PAT also writes it to all of the user's projects, and new projects
 * start with it.
 */
import { createHash } from 'crypto';
import { Project, User } from '../db/schema';
import { encrypt, decrypt } from '../utils/crypto';
import { patAuthHeader } from './azDevops';
import { forgetTeamAccess, verifyTeamAccess } from './teamGroup';
import { childLogger } from '../utils/logger';

const log = childLogger('user-pat');

/** missing: none saved. invalid: ADO refuses it. unknown: ADO could not be asked. */
export type PatStatus = 'valid' | 'invalid' | 'missing' | 'unknown';

export interface PatTarget {
  organization: string;
  name: string;
}

const CHECK_TIMEOUT_MS = 10_000;

/** One ADO answer for this PAT on this project: valid, refused, or no verdict (with the HTTP status). */
async function checkOne(header: string, target: PatTarget): Promise<{ verdict: 'valid' | 'invalid' | 'unknown'; status: number | null }> {
  const url =
    `https://dev.azure.com/${encodeURIComponent(target.organization)}/${encodeURIComponent(target.name)}` +
    '/_apis/wit/fields/System.Id?api-version=7.1';
  try {
    const res = await fetch(url, {
      headers: { Authorization: header, Accept: 'application/json' },
      // ADO answers a refused PAT with a redirect to its sign-in page
      redirect: 'manual',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    const json = (res.headers.get('content-type') ?? '').includes('application/json');
    const refused = res.status === 401 || res.status === 403 || res.status === 203 || (res.status >= 300 && res.status < 400);
    return { verdict: res.status === 200 && json ? 'valid' : refused ? 'invalid' : 'unknown', status: res.status };
  } catch {
    return { verdict: 'unknown', status: null };
  }
}

export interface PatCheck {
  status: 'valid' | 'invalid' | 'unknown';
  /** Boards that refused the PAT, as "organization/project (HTTP status)". */
  refused: string[];
}

/** At most this many boards are asked, all at once. */
const MAX_CHECKED_BOARDS = 10;

/**
 * Whether ADO accepts the PAT for the user's boards: valid when one of them
 * answers, invalid when they refuse it. Without boards, the profile service
 * can only confirm a PAT for all organizations; anything else stays unknown.
 */
export async function checkPat(pat: string, targets: PatTarget[]): Promise<PatCheck> {
  const header = patAuthHeader(pat);
  const distinct = [...new Map(targets.map(t => [`${t.organization}\n${t.name}`.toLowerCase(), t])).values()].slice(0, MAX_CHECKED_BOARDS);
  if (distinct.length === 0) {
    try {
      const res = await fetch('https://app.vssps.visualstudio.com/_apis/profile/profiles/me?api-version=7.1', {
        headers: { Authorization: header, Accept: 'application/json' },
        redirect: 'manual',
        signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      });
      return { status: res.status === 200 ? 'valid' : 'unknown', refused: [] };
    } catch {
      return { status: 'unknown', refused: [] };
    }
  }
  const answers = await Promise.all(distinct.map(t => checkOne(header, t)));
  const refused = distinct
    .map((t, i) => (answers[i].verdict === 'invalid' ? `${t.organization}/${t.name} (${answers[i].status})` : null))
    .filter((x): x is string => x != null);
  const verdicts = answers.map(a => a.verdict);
  const status = verdicts.includes('valid') ? 'valid' : verdicts.includes('invalid') ? 'invalid' : 'unknown';
  return { status, refused };
}

// ── Status cache ────────────────────────────────────────────────────────────

const STATUS_TTL_MS = 10 * 60 * 1000;
const UNKNOWN_TTL_MS = 60 * 1000;
const statusCache = new Map<string, { fingerprint: string; status: PatStatus; at: number }>();

const fingerprintOf = (encrypted: string) => createHash('sha256').update(encrypted).digest('hex');

export function forgetPatStatus(userId: string): void {
  statusCache.delete(userId);
}

async function targetsOf(userId: string): Promise<PatTarget[]> {
  const rows = await Project.findAll({ where: { user_id: userId }, order: [['created_at', 'DESC']] });
  return rows.map(p => ({ organization: p.organization, name: p.name }));
}

/**
 * Writes the encrypted PAT to the user's projects (all, or only those without
 * one) and re-checks their team identity with it.
 */
async function applyToProjects(userId: string, encrypted: string, onlyMissing: boolean): Promise<void> {
  const rows = await Project.findAll({ where: { user_id: userId } });
  for (const project of rows) {
    if (onlyMissing && project.encrypted_pat) continue;
    if (project.encrypted_pat === encrypted) continue;
    project.encrypted_pat = encrypted;
    await project.save();
    forgetTeamAccess(project.id);
    verifyTeamAccess(project).catch(err => log.warn('team identity lookup failed', { err, projectId: project.id }));
  }
}

/**
 * The user's PAT status. A user without one, whose projects carry a PAT from
 * before (password accounts, merged accounts), takes the newest of those.
 */
export async function userPatStatus(userId: string, opts: { refresh?: boolean } = {}): Promise<PatStatus> {
  const user = await User.findByPk(userId);
  if (!user) return 'missing';

  if (!user.encrypted_pat) {
    const projects = await Project.findAll({ where: { user_id: userId }, order: [['created_at', 'DESC']] });
    const inherited = projects.find(p => p.encrypted_pat);
    if (!inherited?.encrypted_pat) return 'missing';
    user.encrypted_pat = inherited.encrypted_pat;
    await user.save();
    await applyToProjects(userId, inherited.encrypted_pat, true);
  }

  const encrypted = user.encrypted_pat!;
  const fingerprint = fingerprintOf(encrypted);
  const cached = statusCache.get(userId);
  const ttl = cached?.status === 'unknown' ? UNKNOWN_TTL_MS : STATUS_TTL_MS;
  if (!opts.refresh && cached && cached.fingerprint === fingerprint && Date.now() - cached.at < ttl) return cached.status;

  let pat: string;
  try {
    pat = decrypt(encrypted);
  } catch {
    // Encrypted with another key (ENCRYPTION_KEY changed): it has to be entered again
    statusCache.set(userId, { fingerprint, status: 'invalid', at: Date.now() });
    return 'invalid';
  }
  const { status } = await checkPat(pat, await targetsOf(userId));
  statusCache.set(userId, { fingerprint, status, at: Date.now() });
  return status;
}

/**
 * Checks and saves the user's PAT, for the user and all their projects. A PAT
 * ADO refuses is not saved. `target` checks it on that project first.
 */
export async function saveUserPat(
  userId: string,
  pat: string,
  target?: PatTarget,
): Promise<{ saved: boolean; status: PatStatus; refused: string[] }> {
  const targets = target ? [target, ...(await targetsOf(userId))] : await targetsOf(userId);
  const { status, refused } = await checkPat(pat, targets);
  if (status === 'invalid') {
    log.warn('PAT refused by Azure DevOps on every board', { userId, refused });
    return { saved: false, status, refused };
  }

  const encrypted = encrypt(pat);
  await User.update({ encrypted_pat: encrypted }, { where: { id: userId } });
  await applyToProjects(userId, encrypted, false);
  statusCache.set(userId, { fingerprint: fingerprintOf(encrypted), status, at: Date.now() });
  return { saved: true, status, refused };
}

/** The user's encrypted PAT, for a new project. */
export async function userEncryptedPat(userId: string): Promise<string | null> {
  const user = await User.findByPk(userId, { attributes: ['id', 'encrypted_pat'] });
  return user?.encrypted_pat ?? null;
}
