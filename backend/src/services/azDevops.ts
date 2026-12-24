import { childLogger } from '../utils/logger';

const log = childLogger('azDevops');

/**
 * Azure DevOps work item URL'sini organization, project ve workItemId'ye göre üretir.
 * dev.azure.com ve *.visualstudio.com formatlarını destekler.
 */
export function buildWorkItemUrl(
  organization: string,
  project: string,
  workItemId: number | string,
  opts?: { visualStudio?: boolean }
): string {
  if (opts?.visualStudio) {
    // https://{org}.visualstudio.com/{project}/_workitems/edit/{id}
    return `https://${organization}.visualstudio.com/${encodeURIComponent(project)}/_workitems/edit/${workItemId}`;
  } else {
    // https://dev.azure.com/{org}/{project}/_workitems/edit/{id}
    return `https://dev.azure.com/${encodeURIComponent(organization)}/${encodeURIComponent(project)}/_workitems/edit/${workItemId}`;
  }
}
export interface ParsedSprintUrl {
  organization: string;
  project: string;
  team: string;
  sprint: string;
}

/**
 * Parses an Azure DevOps sprint board or sprint backlog URL.
 *
 * Supported formats:
 *   _sprints: https://dev.azure.com/{org}/{project}/_sprints/{type}/{team}/.../{sprint}
 *   _boards:  https://dev.azure.com/{org}/{project}/_boards/board/t/{team}/Sprint/{sprint}
 */
export function parseSprintUrl(rawUrl: string): ParsedSprintUrl | null {
  let url: URL;
  try {
    url = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  // dev.azure.com veya *.visualstudio.com destekle
  const isDevAzure = url.hostname === 'dev.azure.com';
  const isVisualStudio = url.hostname.endsWith('.visualstudio.com');
  if (!isDevAzure && !isVisualStudio) return null;

  const segments = url.pathname.split('/').map(s => decodeURIComponent(s));

  if (isDevAzure) {
    // dev.azure.com/{org}/{project}/...
    const org     = segments[1];
    const project = segments[2];
    const typeKey = segments[3]; // '_sprints' or '_boards'
    if (!org || !project) return null;

    if (typeKey === '_sprints') {
      // ['', org, project, '_sprints', type, team, ...rest, sprint]
      const team   = segments[5];
      const sprint = segments[segments.length - 1];
      if (!team || !sprint) return null;
      return { organization: org, project, team, sprint };
    }
    if (typeKey === '_boards') {
      // ['', org, project, '_boards', 'board', 't', team, ...]
      const tIdx = segments.indexOf('t', 4);
      if (tIdx === -1 || !segments[tIdx + 1]) return null;
      const team   = segments[tIdx + 1];
      const sprint = segments[segments.length - 1];
      return { organization: org, project, team, sprint };
    }
  }

  if (isVisualStudio) {
    // {org}.visualstudio.com/{project}/_sprints/backlog/{team}/{project}/{iterationPath...}/{sprint}
    // örnek: https://dtalm.visualstudio.com/VDF-FinanceWare/_sprints/backlog/Ninja%20Turtles%20Team/VDF-FinanceWare/Ninja%20Turtles%20Iteration/2026%20Ninja%20Turtles%20Sprints/Sprint_109
    const org = url.hostname.split('.')[0];
    // ['', project, '_sprints', 'backlog', team, ...iterationPath, sprint]
    const project = segments[1];
    const typeKey = segments[2];
    const backlogKey = segments[3];
    if (!org || !project || typeKey !== '_sprints' || backlogKey !== 'backlog') return null;
    const team = segments[4];
    const sprint = segments[segments.length - 1];
    if (!team || !sprint) return null;
    return { organization: org, project, team, sprint };
  }

  return null;
}

export interface AdoSprint {
  id: string;
  name: string;
  path: string;
  startDate?: string;
  finishDate?: string;
}

/**
 * Returns the Basic Authorization header value for a Personal Access Token.
 * ADO expects Basic base64(":{pat}") — the username is intentionally empty.
 */
export function patAuthHeader(pat: string): string {
  return `Basic ${Buffer.from(`:${pat}`).toString('base64')}`;
}

/**
 * Lists iterations (sprints) for a given team via the ADO REST API.
 *
 * @param authHeader - Full Authorization header value from {@link patAuthHeader}.
 */
export async function listSprints(
  organization: string,
  project: string,
  team: string,
  authHeader: string,
): Promise<AdoSprint[]> {
  const url =
    `https://dev.azure.com/${encodeURIComponent(organization)}` +
    `/${encodeURIComponent(project)}` +
    `/${encodeURIComponent(team)}` +
    `/_apis/work/teamsettings/iterations?api-version=7.1`;

  const res = await fetch(url, {
    headers: {
      Authorization: authHeader,
      Accept: 'application/json',
    },
    // Do not follow redirects — ADO auth failures redirect to HTML login pages
    // which would otherwise produce confusing "Unexpected token '<'" parse errors.
    redirect: 'error',
  });

  if (!res.ok) {
    const contentType = res.headers.get('content-type') ?? '';
    if (contentType.includes('application/json')) {
      const body = await res.json() as { message?: string; value?: string };
      const msg = body.message ?? body.value ?? JSON.stringify(body);
      if (res.status === 401 || res.status === 403) {
        throw new Error(
          `Azure DevOps returned ${res.status}: ${msg}. ` +
          'Check that your credentials have the required permissions (vso.work scope).',
        );
      }
      throw new Error(`ADO API error ${res.status}: ${msg}`);
    }
    // Non-JSON error (e.g. plain-text or unexpected HTML)
    const text = (await res.text()).slice(0, 200);
    throw new Error(`ADO API error ${res.status} (non-JSON response): ${text}`);
  }

  const contentType = res.headers.get('content-type') ?? '';
  if (!contentType.includes('application/json')) {
    // Received a 200 but the body is not JSON — most likely an auth redirect was followed
    throw new Error(
      'ADO API returned a non-JSON response. ' +
      'This usually means the access token is invalid or has insufficient scope. ' +
      'Try signing out and back in, or add a Personal Access Token for this project.',
    );
  }

  const data = await res.json() as { value?: any[] };
  const items: any[] = data.value ?? [];

  return items
    .map((item: any) => ({
      id:         item.id ?? '',
      name:       item.name ?? '',
      path:       item.path ?? '',
      startDate:  item.attributes?.startDate  ?? undefined,
      finishDate: item.attributes?.finishDate ?? undefined,
    }))
    .sort((a, b) => {
      if (!a.startDate && !b.startDate) return 0;
      if (!a.startDate) return 1;
      if (!b.startDate) return -1;
      return new Date(a.startDate).getTime() - new Date(b.startDate).getTime();
    });
}

// ─── Work Items ──────────────────────────────────────────────────────────────

export interface AdoWorkItemSummary {
  id: number;
  title: string;
  state: string;
  storyPoints: number | null;
  workItemType: string;
  assignedTo: string | null;
  tags: string[];
}

export interface AdoWorkItem extends AdoWorkItemSummary {
  description: string;
  acceptanceCriteria: string | null;
}

export interface AdoWorkItemDetail extends AdoWorkItem {
  comments: AdoWorkItemComment[];
}

export interface AdoWorkItemComment {
  id: number;
  text: string;
  createdBy: string;
  createdDate: string;
}

/**
 * Strips inline color/background-color/font properties from ADO HTML so the
 * content renders correctly on a dark background without invisible text.
 * Also removes empty style="" attributes left over after stripping.
 * If roomCode is provided, proxies Azure DevOps image URLs through the backend.
 */
function sanitizeAdoHtml(html: string | null, roomCode?: string): string {
  if (!html) return '';
  
  let sanitized = html
    // Remove color, background-color, background, font-family, font-size inline props
    .replace(/\bcolor\s*:[^;"]*(;|(?="))/gi, '')
    .replace(/\bbackground(?:-color)?\s*:[^;"]*(;|(?="))/gi, '')
    .replace(/\bfont-family\s*:[^;"]*(;|(?="))/gi, '')
    .replace(/\bfont-size\s*:[^;"]*(;|(?="))/gi, '')
    // Drop style="" or style=" " that are now empty after stripping
    .replace(/\sstyle="\s*"/gi, '');

  // Proxy Azure DevOps images if roomCode is provided
  if (roomCode) {
    sanitized = sanitized.replace(
      /<img([^>]+)src=["']([^"']+)["']([^>]*)>/gi,
      (match, before, src, after) => {
        // Check if the image URL is from Azure DevOps
        if (src.includes('dev.azure.com') || src.includes('visualstudio.com')) {
          const encodedUrl = encodeURIComponent(src);
          // Use relative path so it works with any backend URL (Docker, ngrok, localhost, etc.)
          const proxyUrl = `/api/rooms/${roomCode}/ado-image-proxy?url=${encodedUrl}`;
          return `<img${before}src="${proxyUrl}"${after}>`;
        }
        return match;
      }
    );
  }

  return sanitized;
}

/**
 * Azure DevOps stores tags as a single semicolon-separated string
 * (e.g. "backend; tech-debt; urgent"). Returns them as a trimmed array.
 */
function parseAdoTags(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw
    .split(';')
    .map((tag) => tag.trim())
    .filter(Boolean);
}

/**
 * Returns all work items for a given team iteration (sprint).
 *
 * Two-step:
 *   1. Fetch work item relations for the iteration to get IDs.
 *   2. Batch-fetch work item fields.
 */
export async function getWorkItemsForIteration(
  organization: string,
  project: string,
  team: string,
  iterationId: string,
  authHeader: string,
  roomCode?: string,
): Promise<AdoWorkItem[]> {
  // Step 1: get work item IDs for the iteration
  const iterUrl =
    `https://dev.azure.com/${encodeURIComponent(organization)}` +
    `/${encodeURIComponent(project)}` +
    `/${encodeURIComponent(team)}` +
    `/_apis/work/teamsettings/iterations/${encodeURIComponent(iterationId)}/workitems?api-version=7.1`;

  const iterRes = await fetch(iterUrl, {
    headers: { Authorization: authHeader, Accept: 'application/json' },
    redirect: 'error',
  });

  if (!iterRes.ok) {
    const text = (await iterRes.text()).slice(0, 200);
    throw new Error(`ADO iteration work items error ${iterRes.status}: ${text}`);
  }

  const iterData = await iterRes.json() as {
    workItemRelations?: Array<{ target?: { id: number } }>;
  };

  const ids = (iterData.workItemRelations ?? [])
    .map((r) => r.target?.id)
    .filter((id): id is number => id !== undefined);

  if (ids.length === 0) return [];

  // Step 2: batch fetch work item fields
  const batchUrl =
    `https://dev.azure.com/${encodeURIComponent(organization)}` +
    `/${encodeURIComponent(project)}` +
    `/_apis/wit/workitemsbatch?api-version=7.1`;

  const batchRes = await fetch(batchUrl, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      ids,
      fields: [
        'System.Id',
        'System.Title',
        'System.Description',
        'System.State',
        'System.WorkItemType',
        'System.AssignedTo',
        'System.Tags',
        'Microsoft.VSTS.Scheduling.StoryPoints',
        'Microsoft.VSTS.Common.AcceptanceCriteria',
      ],
    }),
    redirect: 'error',
  });

  if (!batchRes.ok) {
    const text = (await batchRes.text()).slice(0, 200);
    throw new Error(`ADO batch work items error ${batchRes.status}: ${text}`);
  }

  const batchData = await batchRes.json() as { value?: any[] };
  // Re-order results to match the ADO iteration order captured in `ids`
  const idIndex = new Map(ids.map((id, i) => [id, i]));
  const mapped = (batchData.value ?? []).map((wi: any): AdoWorkItem => ({
    id: wi.id as number,
    title: (wi.fields?.['System.Title'] as string) ?? '',
    description: sanitizeAdoHtml(wi.fields?.['System.Description'] as string | null, roomCode),
    state: (wi.fields?.['System.State'] as string) ?? '',
    storyPoints: (wi.fields?.['Microsoft.VSTS.Scheduling.StoryPoints'] as number | null) ?? null,
    workItemType: (wi.fields?.['System.WorkItemType'] as string) ?? '',
    assignedTo: (wi.fields?.['System.AssignedTo'] as { displayName?: string } | null)?.displayName ?? null,
    tags: parseAdoTags(wi.fields?.['System.Tags']),
    acceptanceCriteria: sanitizeAdoHtml(wi.fields?.['Microsoft.VSTS.Common.AcceptanceCriteria'] as string | null, roomCode),
  }));
  mapped.sort((a, b) => (idIndex.get(a.id) ?? 0) - (idIndex.get(b.id) ?? 0));
  return mapped;
}

/**
 * Returns lightweight work item summaries (no description/acceptanceCriteria) for a given
 * team iteration (sprint). Faster and smaller payload than getWorkItemsForIteration().
 */
export async function getWorkItemListForIteration(
  organization: string,
  project: string,
  team: string,
  iterationId: string,
  authHeader: string,
): Promise<AdoWorkItemSummary[]> {
  // Step 1: get work item IDs for the iteration
  const iterUrl =
    `https://dev.azure.com/${encodeURIComponent(organization)}` +
    `/${encodeURIComponent(project)}` +
    `/${encodeURIComponent(team)}` +
    `/_apis/work/teamsettings/iterations/${encodeURIComponent(iterationId)}/workitems?api-version=7.1`;

  const iterRes = await fetch(iterUrl, {
    headers: { Authorization: authHeader, Accept: 'application/json' },
    redirect: 'error',
  });

  if (!iterRes.ok) {
    const text = (await iterRes.text()).slice(0, 200);
    throw new Error(`ADO iteration work items error ${iterRes.status}: ${text}`);
  }

  const iterData = await iterRes.json() as {
    workItemRelations?: Array<{ target?: { id: number } }>;
  };

  const ids = (iterData.workItemRelations ?? [])
    .map((r) => r.target?.id)
    .filter((id): id is number => id !== undefined);

  if (ids.length === 0) return [];

  // Step 2: batch fetch lightweight fields only
  const batchUrl =
    `https://dev.azure.com/${encodeURIComponent(organization)}` +
    `/${encodeURIComponent(project)}` +
    `/_apis/wit/workitemsbatch?api-version=7.1`;

  const batchRes = await fetch(batchUrl, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({
      ids,
      fields: [
        'System.Id',
        'System.Title',
        'System.State',
        'System.WorkItemType',
        'System.AssignedTo',
        'System.Tags',
        'Microsoft.VSTS.Scheduling.StoryPoints',
      ],
    }),
    redirect: 'error',
  });

  if (!batchRes.ok) {
    const text = (await batchRes.text()).slice(0, 200);
    throw new Error(`ADO batch work items error ${batchRes.status}: ${text}`);
  }

  const batchData = await batchRes.json() as { value?: any[] };
  const idIndex = new Map(ids.map((id, i) => [id, i]));
  const mapped = (batchData.value ?? []).map((wi: any): AdoWorkItemSummary => ({
    id: wi.id as number,
    title: (wi.fields?.['System.Title'] as string) ?? '',
    state: (wi.fields?.['System.State'] as string) ?? '',
    storyPoints: (wi.fields?.['Microsoft.VSTS.Scheduling.StoryPoints'] as number | null) ?? null,
    workItemType: (wi.fields?.['System.WorkItemType'] as string) ?? '',
    assignedTo: (wi.fields?.['System.AssignedTo'] as { displayName?: string } | null)?.displayName ?? null,
    tags: parseAdoTags(wi.fields?.['System.Tags']),
  }));
  mapped.sort((a, b) => (idIndex.get(a.id) ?? 0) - (idIndex.get(b.id) ?? 0));
  return mapped;
}

export interface AdoWorkItemFacts {
  id: number;
  title: string;
  state: string;
  workItemType: string;
  storyPoints: number | null;
  createdDate: string | null;
  /** When it first entered an In Progress state (set by ADO from the state category). */
  activatedDate: string | null;
  closedDate: string | null;
  iterationPath: string | null;
  areaPath: string | null;
}

const WORK_ITEM_FACT_FIELDS = [
  'System.Id',
  'System.Title',
  'System.State',
  'System.WorkItemType',
  'System.CreatedDate',
  'Microsoft.VSTS.Common.ActivatedDate',
  'Microsoft.VSTS.Common.ClosedDate',
  'System.IterationPath',
  'System.AreaPath',
  'Microsoft.VSTS.Scheduling.StoryPoints',
];

/**
 * Batch lookup of the fields the estimation metrics filter and group on, for a
 * set of work item ids wherever they now live. Deleted or unreadable ids are
 * skipped (errorPolicy "omit") instead of failing their whole batch.
 *
 * Throws when ADO rejects the credentials, so the caller can say so; other
 * failures of a batch leave its ids out of the result.
 */
export async function getWorkItemFacts(
  organization: string,
  project: string,
  ids: number[],
  authHeader: string,
): Promise<Map<number, AdoWorkItemFacts>> {
  const result = new Map<number, AdoWorkItemFacts>();
  const unique = Array.from(new Set(ids));
  if (unique.length === 0) return result;

  const batchUrl = `https://dev.azure.com/${encodeURIComponent(organization)}/${encodeURIComponent(project)}/_apis/wit/workitemsbatch?api-version=7.1`;
  const BATCH_SIZE = 200;
  const chunks: number[][] = [];
  for (let i = 0; i < unique.length; i += BATCH_SIZE) chunks.push(unique.slice(i, i + BATCH_SIZE));

  const fetchChunk = async (chunk: number[]) => {
    const res = await fetch(batchUrl, {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ ids: chunk, fields: WORK_ITEM_FACT_FIELDS, errorPolicy: 'omit' }),
      redirect: 'error',
    });
    if (res.status === 401 || res.status === 403) {
      throw new Error(`Azure DevOps returned ${res.status} for work items; check the project's PAT (vso.work scope).`);
    }
    if (!res.ok) {
      log.warn('work item batch failed', { status: res.status, count: chunk.length });
      return;
    }
    const data = await res.json() as { value?: Array<{ id?: number; fields?: Record<string, unknown> } | null> };
    for (const item of data.value ?? []) {
      if (!item?.id) continue; // omitted (deleted or no access)
      const f = item.fields ?? {};
      const sp = f['Microsoft.VSTS.Scheduling.StoryPoints'];
      result.set(item.id, {
        id: item.id,
        title: String(f['System.Title'] ?? ''),
        state: String(f['System.State'] ?? ''),
        workItemType: String(f['System.WorkItemType'] ?? ''),
        storyPoints: typeof sp === 'number' ? sp : null,
        createdDate: (f['System.CreatedDate'] as string | undefined) ?? null,
        activatedDate: (f['Microsoft.VSTS.Common.ActivatedDate'] as string | undefined) ?? null,
        closedDate: (f['Microsoft.VSTS.Common.ClosedDate'] as string | undefined) ?? null,
        iterationPath: (f['System.IterationPath'] as string | undefined) ?? null,
        areaPath: (f['System.AreaPath'] as string | undefined) ?? null,
      });
    }
  };

  // A few batches at a time: fast for a year of data, gentle on ADO rate limits
  for (let i = 0; i < chunks.length; i += 4) {
    await Promise.all(chunks.slice(i, i + 4).map(fetchChunk));
  }
  return result;
}

export interface AdoWorkItemTypeInfo {
  name: string;
  color: string | null;
  states: Array<{ name: string; category: string | null; color: string | null }>;
}

/** Enabled work item types of a project with their states, straight from its process. */
export async function listWorkItemTypes(
  organization: string,
  project: string,
  authHeader: string,
): Promise<AdoWorkItemTypeInfo[]> {
  const url = `https://dev.azure.com/${encodeURIComponent(organization)}/${encodeURIComponent(project)}/_apis/wit/workitemtypes?api-version=7.1`;
  const res = await fetch(url, {
    headers: { Authorization: authHeader, Accept: 'application/json' },
    redirect: 'error',
  });
  if (!res.ok) throw new Error(`ADO work item types error ${res.status}`);
  const data = await res.json() as { value?: any[] };
  return (data.value ?? [])
    .filter((t: any) => t && t.name && !t.isDisabled)
    .map((t: any) => ({
      name: String(t.name),
      color: t.color ? `#${String(t.color).replace(/^#/, '').slice(-6)}` : null,
      states: Array.isArray(t.states)
        ? t.states.map((s: any) => ({
            name: String(s.name),
            category: s.category ? String(s.category) : null,
            color: s.color ? `#${String(s.color).replace(/^#/, '').slice(-6)}` : null,
          }))
        : [],
    }));
}

export interface AdoTeamScope {
  /** Reference name of the team field, normally System.AreaPath. */
  field: string;
  values: Array<{ value: string; includeChildren: boolean }>;
}

/** The area paths (team field values) a team's board shows. */
export async function getTeamFieldValues(
  organization: string,
  project: string,
  team: string,
  authHeader: string,
): Promise<AdoTeamScope> {
  const url = `https://dev.azure.com/${encodeURIComponent(organization)}/${encodeURIComponent(project)}/${encodeURIComponent(team)}/_apis/work/teamsettings/teamfieldvalues?api-version=7.1`;
  const res = await fetch(url, {
    headers: { Authorization: authHeader, Accept: 'application/json' },
    redirect: 'error',
  });
  if (res.status === 401 || res.status === 403) {
    throw new Error(`Azure DevOps returned ${res.status} for the team's areas; check the project's PAT (vso.work scope).`);
  }
  if (!res.ok) throw new Error(`ADO team field values error ${res.status}`);
  const data = await res.json() as { field?: { referenceName?: string }; values?: Array<{ value?: string; includeChildren?: boolean }> };
  return {
    field: data.field?.referenceName || 'System.AreaPath',
    values: (data.values ?? [])
      .filter(v => typeof v.value === 'string' && v.value)
      .map(v => ({ value: v.value as string, includeChildren: !!v.includeChildren })),
  };
}

/** A WIQL string literal: single quotes doubled. */
export function wiqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

/**
 * Runs a flat WIQL query and returns the matching ids, at most `top` of them
 * (ADO refuses queries over 20000 results, so the cap keeps big ranges working).
 */
export async function queryWorkItemIds(
  organization: string,
  project: string,
  query: string,
  authHeader: string,
  top = 20000,
): Promise<number[]> {
  const url = `https://dev.azure.com/${encodeURIComponent(organization)}/${encodeURIComponent(project)}/_apis/wit/wiql?$top=${top}&api-version=7.1`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: authHeader, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ query }),
    redirect: 'error',
  });
  if (res.status === 401 || res.status === 403) {
    throw new Error(`Azure DevOps returned ${res.status} for the work item query; check the project's PAT (vso.work scope).`);
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null) as { message?: string } | null;
    throw new Error(`ADO query error ${res.status}${body?.message ? `: ${body.message}` : ''}`);
  }
  const data = await res.json() as { workItems?: Array<{ id?: number }> };
  return (data.workItems ?? []).map(w => w.id).filter((id): id is number => typeof id === 'number');
}

export interface AdoTeamIdentity {
  projectId: string | null;
  teamId: string | null;
}

const GUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/**
 * Proves that the credentials can read this team's settings and returns the
 * project and team GUIDs, which name the same team under any URL alias of its
 * organization (e.g. {org}.visualstudio.com and dev.azure.com/{org}).
 *
 * Resolves to null when ADO refuses the credentials or the team does not
 * exist; GUIDs it cannot find in the response stay null.
 */
export async function resolveTeamIdentity(
  organization: string,
  project: string,
  team: string,
  authHeader: string,
): Promise<AdoTeamIdentity | null> {
  const base = `https://dev.azure.com/${encodeURIComponent(organization)}/${encodeURIComponent(project)}/${encodeURIComponent(team)}`;
  const get = async (url: string) => {
    const res = await fetch(url, {
      headers: { Authorization: authHeader, Accept: 'application/json' },
      redirect: 'error',
    });
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('application/json')) return null;
    return res.json() as Promise<any>;
  };

  // Team settings: readable with vso.work; its links carry both GUIDs.
  const settings = await get(`${base}/_apis/work/teamsettings?api-version=7.1`);
  if (!settings) return null;

  const identity: AdoTeamIdentity = { projectId: null, teamId: null };
  const teamHref: string = settings?._links?.team?.href ?? '';
  const projectHref: string = settings?._links?.project?.href ?? '';
  const teamMatch = teamHref.match(new RegExp(`projects/(${GUID})/teams/(${GUID})`, 'i'));
  if (teamMatch) {
    identity.projectId = teamMatch[1].toLowerCase();
    identity.teamId = teamMatch[2].toLowerCase();
  } else {
    const projectMatch = projectHref.match(new RegExp(`projects/(${GUID})`, 'i'));
    if (projectMatch) identity.projectId = projectMatch[1].toLowerCase();
  }

  // Iteration URLs are /{org}/{projectGuid}/{teamGuid}/_apis/work/teamsettings/iterations/...
  if (!identity.teamId) {
    const iterations = await get(`${base}/_apis/work/teamsettings/iterations?api-version=7.1`).catch(() => null);
    for (const it of iterations?.value ?? []) {
      const m = String(it?.url ?? '').match(new RegExp(`/(${GUID})/(${GUID})/_apis/work/teamsettings`, 'i'));
      if (m) {
        identity.projectId = m[1].toLowerCase();
        identity.teamId = m[2].toLowerCase();
        break;
      }
    }
  }

  return identity;
}

/**
 * Returns full details (description, acceptanceCriteria, comments) for a single ADO work item.
 */
export async function getWorkItemDetail(
  organization: string,
  project: string,
  workItemId: number,
  authHeader: string,
  roomCode?: string,
): Promise<AdoWorkItemDetail> {
  const fields = [
    'System.Id',
    'System.Title',
    'System.Description',
    'System.State',
    'System.WorkItemType',
    'System.AssignedTo',
    'System.Tags',
    'Microsoft.VSTS.Scheduling.StoryPoints',
    'Microsoft.VSTS.Common.AcceptanceCriteria',
  ].join(',');

  const itemUrl =
    `https://dev.azure.com/${encodeURIComponent(organization)}` +
    `/${encodeURIComponent(project)}` +
    `/_apis/wit/workitems/${workItemId}?fields=${encodeURIComponent(fields)}&api-version=7.1`;

  const [itemRes, comments] = await Promise.all([
    fetch(itemUrl, {
      headers: { Authorization: authHeader, Accept: 'application/json' },
      redirect: 'error',
    }),
    getWorkItemComments(organization, project, workItemId, authHeader, roomCode),
  ]);

  if (!itemRes.ok) {
    const text = (await itemRes.text()).slice(0, 200);
    throw new Error(`ADO work item detail error ${itemRes.status}: ${text}`);
  }

  const wi = await itemRes.json() as any;
  return {
    id: wi.id as number,
    title: (wi.fields?.['System.Title'] as string) ?? '',
    description: sanitizeAdoHtml(wi.fields?.['System.Description'] as string | null, roomCode),
    state: (wi.fields?.['System.State'] as string) ?? '',
    storyPoints: (wi.fields?.['Microsoft.VSTS.Scheduling.StoryPoints'] as number | null) ?? null,
    workItemType: (wi.fields?.['System.WorkItemType'] as string) ?? '',
    assignedTo: (wi.fields?.['System.AssignedTo'] as { displayName?: string } | null)?.displayName ?? null,
    tags: parseAdoTags(wi.fields?.['System.Tags']),
    acceptanceCriteria: sanitizeAdoHtml(wi.fields?.['Microsoft.VSTS.Common.AcceptanceCriteria'] as string | null, roomCode) || null,
    comments,
  };
}

/**
 * Returns comments for a specific ADO work item.
 */
export async function getWorkItemComments(
  organization: string,
  project: string,
  workItemId: number,
  authHeader: string,
  roomCode?: string,
): Promise<AdoWorkItemComment[]> {
  const url =
    `https://dev.azure.com/${encodeURIComponent(organization)}` +
    `/${encodeURIComponent(project)}` +
    `/_apis/wit/workItems/${workItemId}/comments?api-version=7.1-preview.4`;

  const res = await fetch(url, {
    headers: {
      Authorization: authHeader,
      Accept: 'application/json',
    },
    redirect: 'error',
  });

  if (!res.ok) {
    const text = (await res.text()).slice(0, 200);
    throw new Error(`ADO work item comments error ${res.status}: ${text}`);
  }

  const data = await res.json() as { comments?: any[] };
  const comments = data.comments ?? [];

  return comments
    .filter((comment: any) => !comment?.isDeleted)
    .map((comment: any): AdoWorkItemComment => ({
      id: comment.id as number,
      text: sanitizeAdoHtml((comment.text as string) ?? '', roomCode),
      createdBy: (comment.createdBy?.displayName as string) ?? 'Unknown',
      createdDate: (comment.createdDate as string) ?? '',
    }));
}

/**
 * Updates the Story Points field of a single ADO work item and returns its
 * type and title.
 */
export async function updateWorkItemStoryPoints(
  organization: string,
  project: string,
  workItemId: number,
  storyPoints: number,
  authHeader: string,
): Promise<{ workItemType: string | null; title: string | null }> {
  const url =
    `https://dev.azure.com/${encodeURIComponent(organization)}` +
    `/${encodeURIComponent(project)}` +
    `/_apis/wit/workitems/${workItemId}?api-version=7.1`;

  const res = await fetch(url, {
    method: 'PATCH',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/json-patch+json',
      Accept: 'application/json',
    },
    body: JSON.stringify([
      {
        op: 'replace',
        path: '/fields/Microsoft.VSTS.Scheduling.StoryPoints',
        value: storyPoints,
      },
    ]),
    redirect: 'error',
  });

  if (!res.ok) {
    const text = (await res.text()).slice(0, 200);
    throw new Error(`ADO update work item error ${res.status}: ${text}`);
  }

  // The PATCH answers with the updated work item; keep its type and title for metrics.
  const body = await res.json().catch(() => null) as { fields?: Record<string, unknown> } | null;
  return {
    workItemType: (body?.fields?.['System.WorkItemType'] as string | undefined) ?? null,
    title: (body?.fields?.['System.Title'] as string | undefined) ?? null,
  };
}

/**
 * Adds a comment to a specific ADO work item.
 */
export async function addWorkItemComment(
  organization: string,
  project: string,
  workItemId: number,
  text: string,
  authHeader: string,
): Promise<void> {
  const url =
    `https://dev.azure.com/${encodeURIComponent(organization)}` +
    `/${encodeURIComponent(project)}` +
    `/_apis/wit/workItems/${workItemId}/comments?api-version=7.1-preview.4`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: authHeader,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ text }),
    redirect: 'error',
  });

  if (!res.ok) {
    const errText = (await res.text()).slice(0, 200);
    throw new Error(`ADO add comment error ${res.status}: ${errText}`);
  }
}

// ─── PAT Validation ───────────────────────────────────────────────────────────

/**
 * Validates a PAT by calling the ADO profile endpoint.
 * Returns `true` if the token is accepted, `false` otherwise.
 */
export async function validatePat(pat: string): Promise<boolean> {
  const res = await fetch(
    'https://app.vssps.visualstudio.com/_apis/profile/profiles/me?api-version=7.1',
    {
      headers: {
        Authorization: patAuthHeader(pat),
        Accept: 'application/json',
      },
    },
  );
  return res.ok;
}

// ─── Repository Listing ──────────────────────────────────────────────────────

export interface AdoRepository {
  id: string;
  name: string;
  defaultBranch: string | null;
  webUrl: string;
}

/**
 * Build candidate Git API base URLs for an ADO organization.
 * dev.azure.com first; {org}.visualstudio.com as fallback for legacy orgs.
 */
function adoGitBaseUrls(organization: string, project: string): string[] {
  return [
    `https://dev.azure.com/${encodeURIComponent(organization)}/${encodeURIComponent(project)}/_apis/git`,
    `https://${encodeURIComponent(organization)}.visualstudio.com/${encodeURIComponent(project)}/_apis/git`,
  ];
}

/**
 * Lists Git repositories for a given ADO project.
 * Tries dev.azure.com first, falls back to visualstudio.com for legacy orgs.
 */
export async function listRepositories(
  organization: string,
  project: string,
  authHeader: string,
): Promise<AdoRepository[]> {
  const bases = adoGitBaseUrls(organization, project);

  for (let i = 0; i < bases.length; i++) {
    const url = `${bases[i]}/repositories?api-version=7.1`;
    log.info('listRepositories: trying %s', url);

    try {
      const res = await fetch(url, {
        headers: { Authorization: authHeader, Accept: 'application/json' },
        redirect: 'manual',
      });

      // Redirect means this domain doesn't serve the org — try next
      if (res.status >= 300 && res.status < 400) {
        log.info('listRepositories: redirect %d, trying next URL', res.status);
        continue;
      }

      if (!res.ok) {
        const text = (await res.text()).slice(0, 300);
        log.warn('listRepositories: %d from %s: %s', res.status, url, text);
        continue;
      }

      const data = await res.json() as { value?: any[] };
      const items: any[] = data.value ?? [];

      if (items.length > 0 || i === bases.length - 1) {
        log.info('listRepositories: found %d repos', items.length);
        return items.map((item: any) => ({
          id: item.id ?? '',
          name: item.name ?? '',
          defaultBranch: item.defaultBranch ?? null,
          webUrl: item.webUrl ?? '',
        }));
      }

      log.info('listRepositories: empty result, trying next URL');
    } catch (err: any) {
      log.warn('listRepositories: fetch error: %s', err.message);
      continue;
    }
  }

  return [];
}

export interface AdoRepoItem {
  path: string;
  gitObjectType: string;
  url: string;
}

/**
 * Returns the file/folder tree for a given ADO Git repository.
 * Uses recursionLevel=full to get all items. Optional scopePath to filter.
 * Tries dev.azure.com first, falls back to visualstudio.com for legacy orgs.
 */
export async function getRepoFileTree(
  organization: string,
  project: string,
  repoId: string,
  authHeader: string,
  scopePath?: string,
): Promise<AdoRepoItem[]> {
  const bases = adoGitBaseUrls(organization, project);

  for (let i = 0; i < bases.length; i++) {
    let url = `${bases[i]}/repositories/${encodeURIComponent(repoId)}/items?recursionLevel=full&api-version=7.1`;
    if (scopePath) url += `&scopePath=${encodeURIComponent(scopePath)}`;

    try {
      const res = await fetch(url, {
        headers: { Authorization: authHeader, Accept: 'application/json' },
        redirect: 'manual',
      });

      if (res.status >= 300 && res.status < 400) continue;

      if (!res.ok) {
        const text = (await res.text()).slice(0, 300);
        log.warn('getRepoFileTree: %d: %s', res.status, text);
        continue;
      }

      const data = await res.json() as { value?: any[] };
      const items: any[] = data.value ?? [];
      return items.map((item: any) => ({
        path: item.path ?? '',
        gitObjectType: item.gitObjectType ?? 'blob',
        url: item.url ?? '',
      }));
    } catch (err: any) {
      log.warn('getRepoFileTree: fetch error: %s', err.message);
      continue;
    }
  }

  throw new Error('Failed to fetch repo file tree from Azure DevOps');
}
