/**
 * Microsoft Entra ID sign-in (OpenID Connect, authorization code + PKCE).
 *
 * Pinned to one tenant, as in DGen: AUTH_MICROSOFT_ENTRA_ID_ISSUER names it
 * (https://login.microsoftonline.com/<tenant-guid>/v2.0). The ID token comes
 * straight from the token endpoint and is still verified against the tenant's
 * signing keys: signature, issuer, audience, tenant and nonce.
 *
 * Configuration (all optional; without the first two, Microsoft sign-in is off):
 *   AUTH_MICROSOFT_ENTRA_ID_ID      Application (client) ID
 *   AUTH_MICROSOFT_ENTRA_ID_SECRET  client secret
 *   AUTH_MICROSOFT_ENTRA_ID_ISSUER  https://login.microsoftonline.com/<tenant-guid>/v2.0
 *   AUTH_URL                        public URL of the app (default: first FRONTEND_URL);
 *                                   the redirect URI is <AUTH_URL>/api/auth/microsoft/callback
 *   AUTH_ALLOWED_EMAIL_DOMAINS      comma-separated; when set, only these domains sign in
 */
import { createHash, createPublicKey, randomBytes, KeyObject } from 'crypto';
import jwt from 'jsonwebtoken';
import { childLogger } from '../utils/logger';

const log = childLogger('entra');

export const MICROSOFT_CALLBACK_PATH = '/api/auth/microsoft/callback';

export interface EntraConfig {
  clientId: string;
  clientSecret: string;
  tenantId: string;
  redirectUri: string;
}

export interface EntraClaims {
  oid: string;
  email: string | null;
  name: string | null;
}

/** Public base URL of the app, without a trailing slash. */
export function publicBaseUrl(): string {
  const explicit = process.env.AUTH_URL?.trim();
  const fromFrontend = (process.env.FRONTEND_URL ?? '').split(',').map(s => s.trim()).find(Boolean);
  return (explicit || fromFrontend || 'http://localhost:3000').replace(/\/+$/, '');
}

const TENANT_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Tenant GUID from AUTH_MICROSOFT_ENTRA_ID_ISSUER, or undefined. */
export function entraTenantId(issuer = process.env.AUTH_MICROSOFT_ENTRA_ID_ISSUER): string | undefined {
  const tenant = issuer?.match(/microsoftonline\.com\/([^/]+)/)?.[1]?.toLowerCase();
  return tenant && TENANT_GUID.test(tenant) ? tenant : undefined;
}

let warnedMisconfigured = false;

/**
 * The Microsoft sign-in configuration, or null when it is off. A client ID
 * and secret without a tenant GUID leave it off: there is no "common" tenant,
 * since the email claim of another tenant cannot be trusted.
 */
export function entraConfig(): EntraConfig | null {
  const clientId = process.env.AUTH_MICROSOFT_ENTRA_ID_ID?.trim();
  const clientSecret = process.env.AUTH_MICROSOFT_ENTRA_ID_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  const tenantId = entraTenantId();
  if (!tenantId) {
    if (!warnedMisconfigured) {
      log.error('AUTH_MICROSOFT_ENTRA_ID_ISSUER must be https://login.microsoftonline.com/<tenant-guid>/v2.0; Microsoft sign-in is off');
      warnedMisconfigured = true;
    }
    return null;
  }
  return { clientId, clientSecret, tenantId, redirectUri: `${publicBaseUrl()}${MICROSOFT_CALLBACK_PATH}` };
}

export function allowedEmailDomains(value = process.env.AUTH_ALLOWED_EMAIL_DOMAINS): string[] {
  return (value ?? '').split(',').map(d => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
}

/** True when no domains are configured, or the email's domain is one of them (subdomains not included). */
export function isAllowedEmail(email: string | null | undefined, domains = allowedEmailDomains()): boolean {
  if (domains.length === 0) return true;
  if (!email) return false;
  const at = email.lastIndexOf('@');
  if (at <= 0) return false;
  return domains.includes(email.slice(at + 1).trim().toLowerCase());
}

const base64url = (buf: Buffer) => buf.toString('base64url');

export function randomToken(): string {
  return base64url(randomBytes(32));
}

/** PKCE verifier and its S256 challenge. */
export function createPkce(): { verifier: string; challenge: string } {
  const verifier = randomToken();
  const challenge = base64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge };
}

export function buildAuthorizeUrl(cfg: EntraConfig, p: { state: string; nonce: string; challenge: string }): string {
  const url = new URL(`https://login.microsoftonline.com/${cfg.tenantId}/oauth2/v2.0/authorize`);
  url.search = new URLSearchParams({
    client_id: cfg.clientId,
    response_type: 'code',
    redirect_uri: cfg.redirectUri,
    response_mode: 'query',
    scope: 'openid profile email',
    state: p.state,
    nonce: p.nonce,
    code_challenge: p.challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
  }).toString();
  return url.toString();
}

/** Redeems the authorization code; returns the ID token. */
export async function exchangeCode(cfg: EntraConfig, code: string, verifier: string): Promise<string> {
  const res = await fetch(`https://login.microsoftonline.com/${cfg.tenantId}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      client_id: cfg.clientId,
      client_secret: cfg.clientSecret,
      grant_type: 'authorization_code',
      code,
      redirect_uri: cfg.redirectUri,
      code_verifier: verifier,
      scope: 'openid profile email',
    }).toString(),
  });
  const body = await res.json().catch(() => ({})) as { id_token?: string; error?: string; error_description?: string };
  if (!res.ok || !body.id_token) {
    // error_description names the AADSTS code (e.g. a wrong secret or redirect URI)
    throw new Error(`token endpoint ${res.status}: ${body.error ?? 'no id_token'} ${body.error_description ?? ''}`.trim());
  }
  return body.id_token;
}

// ── Signing keys ────────────────────────────────────────────────────────────

const JWKS_TTL_MS = 60 * 60 * 1000;
let jwksCache: { tenantId: string; at: number; keys: Map<string, KeyObject> } | null = null;

async function loadSigningKeys(tenantId: string): Promise<Map<string, KeyObject>> {
  const res = await fetch(`https://login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`);
  if (!res.ok) throw new Error(`signing keys ${res.status}`);
  const data = await res.json() as { keys?: Array<Record<string, unknown>> };
  const keys = new Map<string, KeyObject>();
  for (const jwk of data.keys ?? []) {
    if (jwk.kty !== 'RSA' || typeof jwk.kid !== 'string') continue;
    try {
      keys.set(jwk.kid, createPublicKey({ key: jwk as any, format: 'jwk' }));
    } catch (err) {
      log.warn('skipping unreadable signing key', { kid: jwk.kid, err });
    }
  }
  jwksCache = { tenantId, at: Date.now(), keys };
  return keys;
}

async function signingKey(tenantId: string, kid: string): Promise<KeyObject> {
  const fresh = jwksCache && jwksCache.tenantId === tenantId && Date.now() - jwksCache.at < JWKS_TTL_MS;
  let key = fresh ? jwksCache!.keys.get(kid) : undefined;
  if (!key) key = (await loadSigningKeys(tenantId)).get(kid); // keys rotate: reload once
  if (!key) throw new Error(`unknown signing key ${kid}`);
  return key;
}

/** Verifies the ID token of this tenant and client and returns its user claims. */
export async function verifyIdToken(cfg: EntraConfig, idToken: string, nonce: string): Promise<EntraClaims> {
  const decoded = jwt.decode(idToken, { complete: true });
  const kid = decoded && typeof decoded === 'object' ? (decoded.header as { kid?: string }).kid : undefined;
  if (!kid) throw new Error('ID token without a key id');

  const key = await signingKey(cfg.tenantId, kid);
  const claims = jwt.verify(idToken, key, {
    algorithms: ['RS256'],
    audience: cfg.clientId,
    issuer: `https://login.microsoftonline.com/${cfg.tenantId}/v2.0`,
    clockTolerance: 60,
  }) as Record<string, unknown>;

  if (String(claims.tid ?? '').toLowerCase() !== cfg.tenantId) {
    throw new Error(`ID token from tenant ${String(claims.tid ?? '(none)')} refused`);
  }
  if (claims.nonce !== nonce) throw new Error('ID token nonce mismatch');
  const oid = typeof claims.oid === 'string' ? claims.oid : null;
  if (!oid) throw new Error('ID token without oid');

  // Work accounts often carry the address only in preferred_username
  const emailClaim = [claims.email, claims.preferred_username, claims.upn].find(
    (v): v is string => typeof v === 'string' && v.includes('@'),
  );
  return {
    oid,
    email: emailClaim ? emailClaim.trim().toLowerCase() : null,
    name: typeof claims.name === 'string' && claims.name.trim() ? claims.name.trim() : null,
  };
}
