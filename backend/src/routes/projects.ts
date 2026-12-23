import { Router } from 'express';
import { randomUUID } from 'crypto';
import requireAuth from '../middleware/requireAuth';
import { Project, Sprint, ReferenceScore } from '../db/schema';
import { parseSprintUrl, listSprints, validatePat, patAuthHeader, listRepositories } from '../services/azDevops';
import { encrypt, decrypt } from '../utils/crypto';
import { forgetTeamAccess, handOverTeamData, verifyTeamAccess } from '../services/teamGroup';
import { childLogger } from '../utils/logger';
import { saveUserPat, userEncryptedPat } from '../services/userPat';

const log = childLogger('projects');

const router = Router();

// All project routes require authentication
router.use(requireAuth);

/** Strip sensitive fields before sending a project row to the client */
function sanitizeProject(row: any) {
  const plain = row.get ? row.get({ plain: true }) : row;
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { encrypted_pat, ado_project_id, ado_team_id, ...rest } = plain;
  return { ...rest, hasPat: !!plain.encrypted_pat };
}

/** A display label: trimmed, at most 80 characters, null when blank. */
function cleanDisplayName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim().slice(0, 80);
  return trimmed || null;
}

/** Resolve the project's ADO team GUIDs in the background; failures only mean no sharing yet. */
function resolveTeamInBackground(project: Project): void {
  verifyTeamAccess(project).catch(err => log.warn('team identity lookup failed', { err, projectId: project.id }));
}

/** GET /api/projects — list the authenticated user's saved projects */
router.get('/', async (req, res) => {
  const userId = req.user!.id;
  const rows = await Project.findAll({
    where: { user_id: userId },
    order: [['created_at', 'DESC']],
  });
  res.json(rows.map(sanitizeProject));
});

/** POST /api/projects/parse-url — parse an ADO board/sprint URL */
router.post('/parse-url', (req, res) => {
  const { url } = req.body as { url?: string };
  if (!url) {
    res.status(400).json({ valid: false, error: 'url is required' });
    return;
  }

  const parsed = parseSprintUrl(url);
  if (!parsed) {
    res.status(422).json({ valid: false, error: 'Could not parse Azure DevOps URL. Make sure it is a sprint backlog or board URL from dev.azure.com.' });
    return;
  }

  res.json({ valid: true, ...parsed });
});

/** POST /api/projects/validate-pat — validate an ADO Personal Access Token */
router.post('/validate-pat', async (req, res) => {
  const { pat } = req.body as { pat?: string };
  if (!pat) {
    res.status(400).json({ valid: false, error: 'pat is required' });
    return;
  }

  try {
    const valid = await validatePat(pat);
    res.json({ valid });
  } catch (err: any) {
    res.status(502).json({ valid: false, error: err.message ?? 'PAT validation failed' });
  }
});

/** POST /api/projects — save a project for the current user */
router.post('/', async (req, res) => {
  const { name, displayName, organization, team, adoUrl, pat } = req.body as {
    name?: string;
    displayName?: string;
    organization?: string;
    team?: string;
    adoUrl?: string;
    pat?: string;
  };

  if (!name || !organization) {
    res.status(400).json({ error: 'name and organization are required' });
    return;
  }

  const userId = req.user!.id;
  const id = randomUUID();
  const now = new Date().toISOString();

  // Without a PAT of its own, the project uses the user's
  let encryptedPat: string | null = await userEncryptedPat(userId);
  if (pat) {
    try {
      encryptedPat = encrypt(pat);
    } catch (err: any) {
      res.status(500).json({ error: `Failed to encrypt PAT: ${err.message}` });
      return;
    }
  }

  const project = await Project.create({
    id,
    user_id: userId,
    name,
    display_name: cleanDisplayName(displayName),
    organization,
    team: team ?? null,
    ado_url: adoUrl ?? null,
    encrypted_pat: encryptedPat,
    created_at: now,
  });

  if (encryptedPat) resolveTeamInBackground(project);
  res.status(201).json(sanitizeProject(project));
});

/** PUT /api/projects/:id — update project details */
router.put('/:id', async (req, res) => {
  const userId = req.user!.id;
  const project = await Project.findOne({ where: { id: req.params.id, user_id: userId } });

  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const { name, displayName, organization, team, adoUrl } = req.body as {
    name?: string;
    displayName?: string | null;
    organization?: string;
    team?: string;
    adoUrl?: string;
  };

  const before = { name: project.name, organization: project.organization, team: project.team };
  if (name !== undefined) project.name = name;
  if (displayName !== undefined) project.display_name = cleanDisplayName(displayName);
  if (organization !== undefined) project.organization = organization;
  if (team !== undefined) project.team = team ?? null;
  if (adoUrl !== undefined) project.ado_url = adoUrl ?? null;

  // Pointing the project at another ADO team drops the old team's identity
  const adoTargetChanged =
    before.name !== project.name || before.organization !== project.organization || (before.team ?? null) !== (project.team ?? null);
  if (adoTargetChanged) {
    project.ado_project_id = null;
    project.ado_team_id = null;
    forgetTeamAccess(project.id);
  }

  await project.save();
  if (adoTargetChanged) resolveTeamInBackground(project);
  res.json(sanitizeProject(project));
});

/** DELETE /api/projects/:id — delete a project and all its related data */
router.delete('/:id', async (req, res) => {
  const userId = req.user!.id;
  const project = await Project.findOne({ where: { id: req.params.id, user_id: userId } });

  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  // The team's scores stay with the team: hand them to another member's project first
  try {
    await handOverTeamData(project);
  } catch (err) {
    log.error('could not hand over team data; project kept', { err, projectId: project.id });
    res.status(500).json({ error: 'Could not keep the team history; the project was not deleted.' });
    return;
  }

  await project.destroy();
  forgetTeamAccess(project.id);
  res.status(204).send();
});

/** PUT /api/projects/:id/pat — set or update the PAT for an existing project */
router.put('/:id/pat', async (req, res) => {
  const userId = req.user!.id;
  const project = await Project.findOne({ where: { id: req.params.id, user_id: userId } });

  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const { pat } = req.body as { pat?: string };

  if (!pat) {
    project.encrypted_pat = null;
    await project.save();
    forgetTeamAccess(project.id);
    res.json({ message: 'PAT removed' });
    return;
  }

  // One PAT per user: it becomes the user's PAT, for this and every other project
  try {
    const result = await saveUserPat(userId, pat.trim(), { organization: project.organization, name: project.name });
    if (!result.saved) {
      res.status(400).json({
        error: 'Azure DevOps refused this PAT: it is expired, revoked, or lacks Work Items access to this project.',
        code: 'PAT_INVALID',
        boards: result.refused.map(b => b.replace(/ \(\d+\)$/, '')),
      });
      return;
    }
  } catch (err: any) {
    res.status(500).json({ error: `Failed to save PAT: ${err.message}` });
    return;
  }
  res.json({ message: 'PAT updated', hasPat: true });
});

function sortSprints(rows: any[]) {
  return rows.map((s: any) => (s.get ? s.get({ plain: true }) : s)).sort((a: any, b: any) => {
    if (!a.start_date && !b.start_date) return a.name.localeCompare(b.name);
    if (!a.start_date) return 1;
    if (!b.start_date) return -1;
    return new Date(b.start_date).getTime() - new Date(a.start_date).getTime();
  });
}

/** GET /api/projects/:id/sprints — always fetch live from ADO REST API, upsert into DB cache */
router.get('/:id/sprints', async (req, res) => {
  const userId = req.user!.id;
  const project = await Project.findOne({ where: { id: req.params.id, user_id: userId } });

  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  if (!project.team) {
    res.status(422).json({ error: 'Project has no team; cannot fetch sprints' });
    return;
  }

  const authResult = await resolveAdoAuthHeader(project);
  if ('error' in authResult) {
    res.status(authResult.status).json({ error: authResult.error, code: authResult.code });
    return;
  }

  try {
    const sprints = await listSprints(project.organization, project.name, project.team, authResult.header);

    const now = new Date().toISOString();
    const existing = await Sprint.findAll({ where: { project_id: project.id } });
    const existingByAdoId = new Map(existing.map((s: any) => [s.get('ado_sprint_id'), s]));

    for (const s of sprints) {
      const row = existingByAdoId.get(s.id);
      if (row) {
        await row.update({
          name: s.name,
          path: s.path ?? null,
          start_date: s.startDate ?? null,
          finish_date: s.finishDate ?? null,
        });
      } else {
        await Sprint.create({
          id: randomUUID(),
          ado_sprint_id: s.id,
          project_id: project.id,
          name: s.name,
          path: s.path ?? null,
          start_date: s.startDate ?? null,
          finish_date: s.finishDate ?? null,
          created_at: now,
        });
      }
    }

    const rows = await Sprint.findAll({ where: { project_id: project.id } });
    res.json(sortSprints(rows));
  } catch (err: any) {
    // ADO unreachable/erroring — fall back to whatever we have cached rather than failing outright
    const cached = await Sprint.findAll({ where: { project_id: project.id } });
    if (cached.length > 0) {
      res.json(sortSprints(cached));
      return;
    }

    const msg: string = err?.message ?? '';
    const isAuthErr =
      err instanceof TypeError ||
      msg.includes('redirect') ||
      msg.includes('non-JSON response') ||
      msg.includes('fetch failed') ||
      msg.includes('401') ||
      msg.includes('403');

    if (isAuthErr) {
      res.status(502).json({
        error:
          'Azure DevOps rejected the credentials. ' +
          'Please provide a Personal Access Token (PAT) with vso.work scope.',
        code: 'ADO_AUTH_REQUIRED',
      });
    } else {
      res.status(502).json({ error: msg || 'Failed to fetch sprints from Azure DevOps' });
    }
  }
});

/** GET /api/projects/:id/sprints/:sprintId — read a single sprint from the local DB cache */
router.get('/:id/sprints/:sprintId', async (req, res) => {
  const userId = req.user!.id;
  const project = await Project.findOne({ where: { id: req.params.id, user_id: userId } });

  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const sprint = await Sprint.findOne({ where: { id: req.params.sprintId, project_id: project.id } });
  if (!sprint) {
    res.status(404).json({ error: 'Sprint not found' });
    return;
  }

  res.json(sprint.get({ plain: true }));
});

/** GET /api/projects/:id/reference-scores — get reference scores for a project */
router.get('/:id/reference-scores', async (req, res) => {
  const userId = req.user!.id;
  const project = await Project.findOne({ where: { id: req.params.id, user_id: userId } });

  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const scores = await ReferenceScore.findAll({
    where: { project_id: project.id },
    order: [['story_points', 'ASC']],
  });

  res.json(scores.map(s => s.get({ plain: true })));
});

/** POST /api/projects/:id/reference-scores — replace all reference scores for a project */
router.post('/:id/reference-scores', async (req, res) => {
  const userId = req.user!.id;
  const project = await Project.findOne({ where: { id: req.params.id, user_id: userId } });

  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const scores = req.body as Array<{ title: string; description?: string; story_points: number }>;
  if (!Array.isArray(scores)) {
    res.status(400).json({ error: 'Body must be an array of reference scores' });
    return;
  }

  const now = new Date().toISOString();

  // Replace all existing scores for this project
  await ReferenceScore.destroy({ where: { project_id: project.id } });

  const created = await ReferenceScore.bulkCreate(
    scores.map(s => ({
      id: randomUUID(),
      project_id: project.id,
      title: s.title,
      description: s.description ?? null,
      story_points: s.story_points,
      created_at: now,
    })),
  );

  res.status(201).json(created.map(s => s.get({ plain: true })));
});

/** GET /api/projects/:id/repositories — list ADO Git repositories for a project */
router.get('/:id/repositories', async (req, res) => {
  const userId = req.user!.id;
  const project = await Project.findOne({ where: { id: req.params.id, user_id: userId } });
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const plain = project.get({ plain: true }) as any;
  if (!plain.encrypted_pat) {
    res.status(400).json({ error: 'Project has no PAT configured. Please add a Personal Access Token first.' });
    return;
  }

  try {
    const pat = decrypt(plain.encrypted_pat);
    const authHeader = patAuthHeader(pat);
    const repos = await listRepositories(plain.organization, plain.name, authHeader);
    res.json(repos);
  } catch (err: any) {
    res.status(502).json({ error: err.message ?? 'Failed to list repositories' });
  }
});

export default router;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function resolveAdoAuthHeader(
  project: Project,
): Promise<{ header: string } | { error: string; status: number; code?: string }> {
  if (project.encrypted_pat) {
    let pat: string;
    try {
      pat = decrypt(project.encrypted_pat as string);
    } catch (err: any) {
      return { error: `Failed to decrypt PAT: ${err.message}`, status: 500 };
    }
    return { header: patAuthHeader(pat) };
  }

  return {
    error:
      'No ADO credentials available for this project. ' +
      'Please provide a Personal Access Token (PAT) with vso.work scope.',
    status: 422,
    code: 'ADO_AUTH_REQUIRED',
  };
}
