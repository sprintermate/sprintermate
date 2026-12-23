/**
 * Microsoft sign-in through DGen, for servers without their own redirect URI
 * on the Entra App Registration (see DGen's README, "Sprintermate Sign-in").
 *
 *   1. /api/auth/microsoft/login sends the browser to
 *      <DGEN_SSO_URL>/api/sso/sprintermate with this server's callback URL,
 *      a state and a nonce (kept in a signed cookie).
 *   2. DGen signs the user in with Microsoft if needed and redirects back to
 *      /api/auth/dgen/callback with a token valid for two minutes.
 *   3. The token is verified against DGen's published keys: signature, issuer,
 *      audience (this callback URL), expiry, purpose, nonce, single use. It
 *      carries the Entra object id and email, as the direct sign-in's ID token.
 *
 * Configuration:
 *   DGEN_SSO_URL   DGen's public URL (its AUTH_URL). Unset: off.
 *   DGEN_SSO_JWKS  optional: DGen's /api/auth/jwks document, pasted, for a server
 *                  that cannot reach DGen; it is then not fetched.
 */
import { createPublicKey, verify as verifySignature, constants, KeyObject } from 'crypto';
import { childLogger } from '../utils/logger';
import { publicBaseUrl, EntraClaims } from './entraAuth';

const log = childLogger('dgen-sso');

export const DGEN_CALLBACK_PATH = '/api/auth/dgen/callback';
const TOKEN_USE = 'sprintermate_sso';
const CLOCK_TOLERANCE_S = 60;
const MAX_LIFETIME_S = 10 * 60;
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface DgenSsoConfig {
  /** DGen's origin and issuer of its tokens, e.g. https://dgen.example.com */
  issuer: string;
  /** This server's callback URL; the token's audience. */
  callbackUrl: string;
  jwksUrl: string;
}

function isLocalHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '::1' || /^127\./.test(host);
}

let warnedMisconfigured = false;

/** The DGen sign-in configuration, or null when it is off. */
export function dgenSsoConfig(): DgenSsoConfig | null {
  const raw = process.env.DGEN_SSO_URL?.trim();
  if (!raw) return null;
  let url: URL | null = null;
  try {
    url = new URL(raw);
  } catch { /* reported below */ }
  if (!url || !(url.protocol === 'https:' || (url.protocol === 'http:' && isLocalHost(url.hostname)))) {
    if (!warnedMisconfigured) {
      log.error('DGEN_SSO_URL must be an https:// URL (http only on localhost); sign-in through DGen is off');
      warnedMisconfigured = true;
    }
    return null;
  }
  const issuer = `${url.origin}${url.pathname}`.replace(/\/+$/, '');
  return { issuer, callbackUrl: `${publicBaseUrl()}${DGEN_CALLBACK_PATH}`, jwksUrl: `${issuer}/api/auth/jwks` };
}

export function buildDgenLoginUrl(cfg: DgenSsoConfig, p: { state: string; nonce: string }): string {
  const url = new URL(`${cfg.issuer}/api/sso/sprintermate`);
  url.search = new URLSearchParams({ redirect_uri: cfg.callbackUrl, state: p.state, nonce: p.nonce }).toString();
  return url.toString();
}

// ── Signing keys ────────────────────────────────────────────────────────────

interface StoredKey {
  key: KeyObject;
  alg: string | undefined;
}

const JWKS_TTL_MS = 60 * 60 * 1000;
/** An unknown key id reloads the keys, at most this often. */
const JWKS_RELOAD_MIN_MS = 30 * 1000;
let jwksCache: { source: string; at: number; keys: Map<string, StoredKey> } | null = null;

function readJwks(doc: unknown): Map<string, StoredKey> {
  const keys = new Map<string, StoredKey>();
  const list = (doc as { keys?: unknown })?.keys;
  if (!Array.isArray(list)) throw new Error('JWKS without keys');
  for (const jwk of list as Array<Record<string, unknown>>) {
    if (typeof jwk?.kid !== 'string' || (jwk.use !== undefined && jwk.use !== 'sig')) continue;
    try {
      keys.set(jwk.kid, { key: createPublicKey({ key: jwk as any, format: 'jwk' }), alg: typeof jwk.alg === 'string' ? jwk.alg : undefined });
    } catch (err) {
      log.warn('skipping unreadable DGen key', { kid: jwk.kid, err });
    }
  }
  return keys;
}

async function loadKeys(cfg: DgenSsoConfig): Promise<Map<string, StoredKey>> {
  const inline = process.env.DGEN_SSO_JWKS?.trim();
  if (inline) {
    if (jwksCache?.source !== 'inline') jwksCache = { source: 'inline', at: Date.now(), keys: readJwks(JSON.parse(inline)) };
    return jwksCache.keys;
  }
  const res = await fetch(cfg.jwksUrl, { headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`DGen keys ${res.status}`);
  const keys = readJwks(await res.json());
  jwksCache = { source: cfg.jwksUrl, at: Date.now(), keys };
  return keys;
}

async function signingKey(cfg: DgenSsoConfig, kid: string): Promise<StoredKey> {
  const usable = jwksCache && (jwksCache.source === 'inline' || jwksCache.source === cfg.jwksUrl);
  const fresh = usable && Date.now() - jwksCache!.at < JWKS_TTL_MS;
  let key = usable ? jwksCache!.keys.get(kid) : undefined;
  if (!key && (!fresh || Date.now() - jwksCache!.at > JWKS_RELOAD_MIN_MS)) {
    key = (await loadKeys(cfg)).get(kid); // keys rotate: reload
  } else if (key && !fresh) {
    key = (await loadKeys(cfg)).get(kid) ?? key;
  }
  if (!key) throw new Error(`unknown DGen signing key ${kid}`);
  return key;
}

function checkSignature(alg: string, key: KeyObject, data: Buffer, signature: Buffer): boolean {
  switch (alg) {
    case 'EdDSA':
      return key.asymmetricKeyType === 'ed25519' && verifySignature(null, data, key, signature);
    case 'ES256':
      return key.asymmetricKeyType === 'ec' && verifySignature('sha256', data, { key, dsaEncoding: 'ieee-p1363' }, signature);
    case 'RS256':
      return key.asymmetricKeyType === 'rsa' && verifySignature('sha256', data, key, signature);
    case 'PS256':
      return (key.asymmetricKeyType === 'rsa' || key.asymmetricKeyType === 'rsa-pss')
        && verifySignature('sha256', data, { key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32 }, signature);
    default:
      return false;
  }
}

// ── Replay ──────────────────────────────────────────────────────────────────

/** Token ids already used, until they expire (one server instance). */
const usedTokenIds = new Map<string, number>();

function markUsed(jti: string, exp: number): boolean {
  const now = Date.now() / 1000;
  for (const [id, until] of usedTokenIds) if (until + CLOCK_TOLERANCE_S < now) usedTokenIds.delete(id);
  if (usedTokenIds.has(jti)) return false;
  usedTokenIds.set(jti, exp);
  return true;
}

// ── Verification ────────────────────────────────────────────────────────────

function decodeSegment(segment: string): Record<string, unknown> {
  const value = JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('malformed token');
  return value;
}

/** Verifies DGen's sign-in token for this server and nonce; returns the user's claims. Throws when it is not valid. */
export async function verifyDgenToken(cfg: DgenSsoConfig, token: string, nonce: string): Promise<EntraClaims> {
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some(p => !/^[A-Za-z0-9_-]*$/.test(p))) throw new Error('malformed token');
  const header = decodeSegment(parts[0]);
  const claims = decodeSegment(parts[1]);

  const alg = typeof header.alg === 'string' ? header.alg : '';
  const kid = typeof header.kid === 'string' ? header.kid : '';
  if (!kid) throw new Error('token without a key id');
  const stored = await signingKey(cfg, kid);
  if (stored.alg && stored.alg !== alg) throw new Error(`token algorithm ${alg} does not match its key`);
  if (!checkSignature(alg, stored.key, Buffer.from(`${parts[0]}.${parts[1]}`), Buffer.from(parts[2], 'base64url'))) {
    throw new Error('bad token signature');
  }

  const now = Math.floor(Date.now() / 1000);
  const exp = typeof claims.exp === 'number' ? claims.exp : NaN;
  const iat = typeof claims.iat === 'number' ? claims.iat : NaN;
  if (claims.iss !== cfg.issuer) throw new Error(`token issuer ${String(claims.iss)} refused`);
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(cfg.callbackUrl)) throw new Error('token for another audience');
  if (!(exp + CLOCK_TOLERANCE_S >= now)) throw new Error('token expired');
  if (!(iat - CLOCK_TOLERANCE_S <= now) || exp - iat > MAX_LIFETIME_S) throw new Error('token lifetime refused');
  if (claims.token_use !== TOKEN_USE) throw new Error('not a sign-in token');
  if (claims.nonce !== nonce) throw new Error('token nonce mismatch');
  const oid = typeof claims.oid === 'string' && GUID.test(claims.oid) ? claims.oid.toLowerCase() : null;
  if (!oid) throw new Error('token without an Entra object id');
  if (typeof claims.jti !== 'string' || !claims.jti) throw new Error('token without an id');
  if (!markUsed(claims.jti, exp)) throw new Error('token already used');

  const email = typeof claims.email === 'string' && claims.email.includes('@') ? claims.email.trim().toLowerCase() : null;
  const name = typeof claims.name === 'string' && claims.name.trim() ? claims.name.trim() : null;
  return { oid, email, name };
}

/** For tests: forget cached keys and used token ids. */
export function resetDgenSsoState(): void {
  jwksCache = null;
  usedTokenIds.clear();
}
