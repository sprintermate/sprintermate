import { Router, Request, Response, CookieOptions } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { randomUUID, randomInt } from 'crypto';
import { User, PasswordResetCode } from '../db/schema';
import type { UserSession } from '../types/auth';
import { childLogger } from '../utils/logger';
import { sendPasswordResetEmail } from '../services/emailService';
import { Op } from 'sequelize';
import requireAuth from '../middleware/requireAuth';
import {
  entraConfig, buildAuthorizeUrl, createPkce, exchangeCode, verifyIdToken, randomToken,
  isAllowedEmail, publicBaseUrl, EntraClaims,
} from '../services/entraAuth';
import { mergeUserInto, NO_PASSWORD_HASH } from '../services/accountMerge';
import { dgenSsoConfig, buildDgenLoginUrl, verifyDgenToken } from '../services/dgenSso';
import { forgetPatStatus, saveUserPat, userPatStatus } from '../services/userPat';

const log = childLogger('auth');

const router = Router();

const JWT_SECRET = process.env.JWT_SECRET ?? 'dev-jwt-secret-change-me';
const COOKIE_MAX_AGE = 7 * 24 * 60 * 60 * 1000; // 7 days in ms
const JWT_EXPIRES_IN = 7 * 24 * 60 * 60; // 7 days in seconds

function getCookieOptions(): CookieOptions {
  const isSecure = process.env.NODE_ENV === 'production';
  const cookieDomain = process.env.COOKIE_DOMAIN;
  return {
    httpOnly: true,
    secure: isSecure,
    sameSite: 'lax',
    path: '/',
    ...(cookieDomain ? { domain: cookieDomain } : {}),
  };
}

function setAuthCookie(res: Response, payload: UserSession): void {
  const token = jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN });
  res.cookie('token', token, {
    ...getCookieOptions(),
    maxAge: COOKIE_MAX_AGE,
  });
}

/**
 * Password sign-up: on unless Microsoft sign-in is configured, as in DGen.
 * AUTH_PASSWORD_SIGNUP=true|false overrides. Existing password accounts keep
 * signing in either way.
 */
function passwordSignupEnabled(): boolean {
  const v = process.env.AUTH_PASSWORD_SIGNUP?.trim().toLowerCase();
  if (v === 'true') return true;
  if (v === 'false') return false;
  return !microsoftSignInEnabled();
}

/** Microsoft sign-in: directly (Entra app registration) or through DGen. */
function microsoftSignInEnabled(): boolean {
  return !!entraConfig() || !!dgenSsoConfig();
}

/** A bcrypt hash; accounts without a password, or merged away, hold a placeholder instead. */
function hasPassword(hash: string | null | undefined): boolean {
  return !!hash && hash.startsWith('$2');
}

// GET /api/auth/providers — which sign-in methods the login page offers
router.get('/providers', (_req: Request, res: Response) => {
  res.json({ microsoft: microsoftSignInEnabled(), passwordSignup: passwordSignupEnabled() });
});

// POST /api/auth/register
router.post('/register', async (req: Request, res: Response) => {
  if (!passwordSignupEnabled()) {
    return res.status(403).json({ error: 'signup_disabled' });
  }

  const { email, password, displayName } = req.body as {
    email?: string;
    password?: string;
    displayName?: string;
  };

  if (!email || !password || !displayName) {
    return res.status(400).json({ error: 'email, password and displayName are required' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }

  const emailLower = email.toLowerCase().trim();

  try {
    const existing = await User.findOne({ where: { email: emailLower } });
    if (existing) {
      return res.status(409).json({ error: 'Email already registered' });
    }

    const password_hash = await bcrypt.hash(password, 12);
    const user = await User.create({
      id: randomUUID(),
      email: emailLower,
      password_hash,
      display_name: displayName.trim(),
      created_at: new Date().toISOString(),
    });

    const sessionUser: UserSession = {
      id: user.id,
      displayName: user.display_name,
      email: user.email,
    };

    setAuthCookie(res, sessionUser);
    return res.status(201).json(sessionUser);
  } catch (err) {
    log.error('register error', { err });
    return res.status(500).json({ error: 'Registration failed' });
  }
});

// POST /api/auth/login
router.post('/login', async (req: Request, res: Response) => {
  const { email, password } = req.body as { email?: string; password?: string };

  if (!email || !password) {
    return res.status(400).json({ error: 'email and password are required' });
  }

  try {
    const user = await User.findOne({ where: { email: email.toLowerCase().trim() } });
    if (!user || user.merged_into || !hasPassword(user.password_hash)) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    const match = await bcrypt.compare(password, user.password_hash);
    if (!match) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const sessionUser: UserSession = {
      id: user.id,
      displayName: user.display_name,
      email: user.email,
    };

    setAuthCookie(res, sessionUser);
    return res.json(sessionUser);
  } catch (err) {
    log.error('login error', { err });
    return res.status(500).json({ error: 'Login failed' });
  }
});

// GET /api/auth/me
router.get('/me', (req: Request, res: Response) => {
  if (!req.user) {
    return res.status(401).json({ error: 'Not authenticated' });
  }
  res.json(req.user);
});

// ── Azure DevOps PAT ──────────────────────────────────────────────────────────

// GET /api/auth/pat[?refresh=1] — { status: valid | invalid | missing | unknown }
router.get('/pat', requireAuth, async (req: Request, res: Response) => {
  try {
    const status = await userPatStatus(req.user!.id, { refresh: req.query.refresh === '1' });
    res.json({ status });
  } catch (err) {
    log.error('PAT status failed', { err });
    res.status(500).json({ error: 'Could not check the PAT' });
  }
});

// PUT /api/auth/pat { pat } — checked with Azure DevOps, then saved for the user and all their projects
router.put('/pat', requireAuth, async (req: Request, res: Response) => {
  const pat = typeof req.body?.pat === 'string' ? req.body.pat.trim() : '';
  if (!pat || pat.length > 512) return res.status(400).json({ error: 'pat is required', code: 'PAT_REQUIRED' });
  try {
    const result = await saveUserPat(req.user!.id, pat);
    if (!result.saved) {
      // Boards without the HTTP status, for the message
      const boards = result.refused.map(b => b.replace(/ \(\d+\)$/, ''));
      return res.status(400).json({ error: 'pat_invalid', code: 'PAT_INVALID', boards });
    }
    return res.json({ status: result.status });
  } catch (err) {
    log.error('PAT save failed', { err });
    return res.status(500).json({ error: 'Could not save the PAT' });
  }
});

// ── Microsoft Entra ID ────────────────────────────────────────────────────────

const FLOW_COOKIE = 'entra_flow';
const FLOW_COOKIE_PATH = '/api/auth/microsoft';
const FLOW_MAX_AGE_S = 10 * 60;

const DGEN_FLOW_COOKIE = 'dgen_flow';
const DGEN_FLOW_COOKIE_PATH = '/api/auth/dgen';

interface DgenFlow {
  state: string;
  nonce: string;
  returnTo: string;
  locale: string;
}

interface EntraFlow {
  state: string;
  nonce: string;
  verifier: string;
  returnTo: string;
  locale: string;
}

function safeLocale(value: unknown): string {
  return value === 'en' ? 'en' : 'tr';
}

/** Only same-site paths: "/tr/dashboard", never "//evil.com" or "https://…". */
function safeReturnTo(value: unknown, locale: string): string {
  const fallback = `/${locale}/dashboard`;
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return fallback;
  return value;
}

function redirectToLogin(res: Response, locale: string, error: string): void {
  res.redirect(`${publicBaseUrl()}/${locale}/login?error=${encodeURIComponent(error)}`);
}

// GET /api/auth/microsoft/login?locale=tr&returnTo=/tr/dashboard
router.get('/microsoft/login', (req: Request, res: Response) => {
  const locale = safeLocale(req.query.locale);
  const cfg = entraConfig();
  if (!cfg) {
    const dgen = dgenSsoConfig();
    if (!dgen) return redirectToLogin(res, locale, 'microsoft_disabled');
    // No redirect URI of our own on the Entra app: sign in through DGen
    const flow: DgenFlow = {
      state: randomToken(),
      nonce: randomToken(),
      returnTo: safeReturnTo(req.query.returnTo, locale),
      locale,
    };
    res.cookie(DGEN_FLOW_COOKIE, jwt.sign(flow, JWT_SECRET, { expiresIn: FLOW_MAX_AGE_S }), {
      ...getCookieOptions(),
      path: DGEN_FLOW_COOKIE_PATH,
      maxAge: FLOW_MAX_AGE_S * 1000,
    });
    return res.redirect(buildDgenLoginUrl(dgen, flow));
  }

  const { verifier, challenge } = createPkce();
  const flow: EntraFlow = {
    state: randomToken(),
    nonce: randomToken(),
    verifier,
    returnTo: safeReturnTo(req.query.returnTo, locale),
    locale,
  };
  res.cookie(FLOW_COOKIE, jwt.sign(flow, JWT_SECRET, { expiresIn: FLOW_MAX_AGE_S }), {
    ...getCookieOptions(),
    path: FLOW_COOKIE_PATH,
    maxAge: FLOW_MAX_AGE_S * 1000,
  });
  res.redirect(buildAuthorizeUrl(cfg, { state: flow.state, nonce: flow.nonce, challenge }));
});

/**
 * The user for a verified Microsoft sign-in: the one already linked to this
 * Entra object id, else the password account with the same email (linked now,
 * keeping all its projects and rooms), else a new user.
 */
async function findOrCreateEntraUser(claims: EntraClaims & { email: string }): Promise<User> {
  const follow = async (u: User | null): Promise<User | null> =>
    u?.merged_into ? User.findByPk(u.merged_into) : u;

  const linked = await follow(await User.findOne({ where: { entra_oid: claims.oid } }));
  if (linked) return linked;

  const byEmail = await follow(await User.findOne({ where: { email: claims.email } }));
  if (byEmail) {
    if (byEmail.entra_oid && byEmail.entra_oid !== claims.oid) {
      throw Object.assign(new Error('email linked to another Microsoft account'), { code: 'account_conflict' });
    }
    if (!byEmail.entra_oid) await byEmail.update({ entra_oid: claims.oid });
    return byEmail;
  }

  return User.create({
    id: randomUUID(),
    email: claims.email,
    password_hash: NO_PASSWORD_HASH,
    display_name: claims.name ?? claims.email.split('@')[0],
    entra_oid: claims.oid,
    created_at: new Date().toISOString(),
  });
}

// GET /api/auth/microsoft/callback?code=…&state=…  (or ?error=…)
router.get('/microsoft/callback', async (req: Request, res: Response) => {
  const rawFlow = req.cookies?.[FLOW_COOKIE] as string | undefined;
  res.clearCookie(FLOW_COOKIE, { ...getCookieOptions(), path: FLOW_COOKIE_PATH });

  let flow: EntraFlow;
  try {
    flow = jwt.verify(rawFlow ?? '', JWT_SECRET) as EntraFlow;
  } catch {
    return redirectToLogin(res, 'tr', 'microsoft_expired');
  }
  const { locale } = flow;

  if (typeof req.query.error === 'string') {
    log.warn('Microsoft sign-in returned an error', { error: req.query.error, description: req.query.error_description });
    return redirectToLogin(res, locale, req.query.error === 'access_denied' ? 'microsoft_cancelled' : 'microsoft_failed');
  }
  const cfg = entraConfig();
  if (!cfg) return redirectToLogin(res, locale, 'microsoft_disabled');
  if (typeof req.query.code !== 'string' || req.query.state !== flow.state) {
    return redirectToLogin(res, locale, 'microsoft_expired');
  }

  try {
    const idToken = await exchangeCode(cfg, req.query.code, flow.verifier);
    const claims = await verifyIdToken(cfg, idToken, flow.nonce);
    return await finishMicrosoftSignIn(res, claims, flow);
  } catch (err: any) {
    log.error('Microsoft sign-in failed', { err: err?.message ?? err });
    return redirectToLogin(res, locale, err?.code === 'account_conflict' ? 'account_conflict' : 'microsoft_failed');
  }
});

/** Signs in the user of verified Microsoft claims (direct or through DGen) and returns to the app. */
async function finishMicrosoftSignIn(
  res: Response,
  claims: EntraClaims,
  flow: { locale: string; returnTo: string },
): Promise<void> {
  if (!claims.email) return redirectToLogin(res, flow.locale, 'microsoft_no_email');
  if (!isAllowedEmail(claims.email)) {
    log.warn('Microsoft sign-in refused for email domain', { email: claims.email });
    return redirectToLogin(res, flow.locale, 'email_domain_not_allowed');
  }
  const user = await findOrCreateEntraUser({ ...claims, email: claims.email });
  if (!user) return redirectToLogin(res, flow.locale, 'microsoft_failed');
  setAuthCookie(res, { id: user.id, displayName: user.display_name, email: user.email });
  log.info('Microsoft sign-in', { userId: user.id });
  return res.redirect(`${publicBaseUrl()}${flow.returnTo}`);
}

/** DGen's answers that mean "this user cannot sign in this way", by our login error code. */
const DGEN_ERRORS: Record<string, string> = {
  microsoft_account_required: 'dgen_microsoft_required',
  email_required: 'microsoft_no_email',
};

// GET /api/auth/dgen/callback?token=…&state=…  (or ?error=…&state=…)
router.get('/dgen/callback', async (req: Request, res: Response) => {
  const rawFlow = req.cookies?.[DGEN_FLOW_COOKIE] as string | undefined;
  res.clearCookie(DGEN_FLOW_COOKIE, { ...getCookieOptions(), path: DGEN_FLOW_COOKIE_PATH });
  res.set('Referrer-Policy', 'no-referrer');

  let flow: DgenFlow;
  try {
    flow = jwt.verify(rawFlow ?? '', JWT_SECRET) as DgenFlow;
  } catch {
    return redirectToLogin(res, 'tr', 'microsoft_expired');
  }
  const { locale } = flow;
  if (req.query.state !== flow.state) return redirectToLogin(res, locale, 'microsoft_expired');

  if (typeof req.query.error === 'string') {
    log.warn('DGen sign-in returned an error', { error: req.query.error });
    return redirectToLogin(res, locale, DGEN_ERRORS[req.query.error] ?? 'microsoft_failed');
  }
  const cfg = dgenSsoConfig();
  if (!cfg) return redirectToLogin(res, locale, 'microsoft_disabled');
  if (typeof req.query.token !== 'string') return redirectToLogin(res, locale, 'microsoft_expired');

  try {
    const claims = await verifyDgenToken(cfg, req.query.token, flow.nonce);
    return await finishMicrosoftSignIn(res, claims, flow);
  } catch (err: any) {
    log.error('DGen sign-in failed', { err: err?.message ?? err });
    return redirectToLogin(res, locale, err?.code === 'account_conflict' ? 'account_conflict' : 'microsoft_failed');
  }
});

/**
 * POST /api/auth/link-legacy — move an old email/password account into the
 * signed-in account: projects, rooms, retros and their scores carry over.
 */
router.post('/link-legacy', requireAuth, async (req: Request, res: Response) => {
  const { email, password } = req.body as { email?: string; password?: string };
  if (!email || !password) {
    return res.status(400).json({ error: 'email and password are required' });
  }

  try {
    const legacy = await User.findOne({ where: { email: email.toLowerCase().trim() } });
    if (!legacy || legacy.merged_into || !hasPassword(legacy.password_hash)
        || !(await bcrypt.compare(password, legacy.password_hash))) {
      return res.status(401).json({ error: 'invalid_credentials' });
    }
    if (legacy.id === req.user!.id) {
      return res.status(400).json({ error: 'same_account' });
    }
    const moved = await mergeUserInto(legacy.id, req.user!.id);
    forgetPatStatus(req.user!.id); // the moved projects may bring a PAT
    return res.json({ ok: true, ...moved });
  } catch (err) {
    log.error('link-legacy error', { err });
    return res.status(500).json({ error: 'Could not link the account' });
  }
});

// POST /api/auth/logout
router.post('/logout', (_req: Request, res: Response) => {
  res.clearCookie('token', getCookieOptions());
  res.json({ ok: true });
});

// POST /api/auth/forgot-password
router.post('/forgot-password', async (req: Request, res: Response) => {
  const { email } = req.body as { email?: string };

  if (!email) {
    return res.status(400).json({ error: 'Email is required' });
  }

  const emailLower = email.toLowerCase().trim();

  try {
    const user = await User.findOne({ where: { email: emailLower } });

    // Always return 200 to prevent email enumeration
    if (!user) {
      return res.json({ message: 'If the email exists, a reset code has been sent.' });
    }

    // Invalidate any previous unused codes for this email
    await PasswordResetCode.update(
      { used: true },
      { where: { email: emailLower, used: false } },
    );

    // Generate 6-digit code
    const code = String(randomInt(100000, 999999));
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 180 * 1000); // 180 seconds

    await PasswordResetCode.create({
      id: randomUUID(),
      email: emailLower,
      code,
      expires_at: expiresAt.toISOString(),
      attempts: 0,
      used: false,
      created_at: now.toISOString(),
    });

    // Send email (fire-and-forget style, but log errors)
    await sendPasswordResetEmail(emailLower, code);

    return res.json({ message: 'If the email exists, a reset code has been sent.' });
  } catch (err) {
    log.error('forgot-password error', { err });
    return res.status(500).json({ error: 'Failed to process request' });
  }
});

// POST /api/auth/reset-password
router.post('/reset-password', async (req: Request, res: Response) => {
  const { email, code, newPassword } = req.body as {
    email?: string;
    code?: string;
    newPassword?: string;
  };

  if (!email || !code || !newPassword) {
    return res.status(400).json({ error: 'email, code, and newPassword are required' });
  }

  if (newPassword.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }

  const emailLower = email.toLowerCase().trim();

  try {
    // Find the latest unused, non-expired code for this email
    const resetCode = await PasswordResetCode.findOne({
      where: {
        email: emailLower,
        used: false,
        expires_at: { [Op.gt]: new Date().toISOString() },
      },
      order: [['created_at', 'DESC']],
    });

    if (!resetCode) {
      return res.status(400).json({ error: 'expired_or_invalid' });
    }

    const rc = resetCode.get({ plain: true });

    // Check attempt count
    if (rc.attempts >= 5) {
      await PasswordResetCode.update({ used: true }, { where: { id: rc.id } });
      return res.status(400).json({ error: 'too_many_attempts' });
    }

    // Increment attempts
    await PasswordResetCode.update(
      { attempts: rc.attempts + 1 },
      { where: { id: rc.id } },
    );

    // Verify code
    if (rc.code !== code.trim()) {
      return res.status(400).json({ error: 'invalid_code' });
    }

    // Code is correct — update password and mark code as used
    const user = await User.findOne({ where: { email: emailLower } });
    if (!user) {
      return res.status(400).json({ error: 'expired_or_invalid' });
    }

    const password_hash = await bcrypt.hash(newPassword, 12);
    await User.update({ password_hash }, { where: { id: user.id } });
    await PasswordResetCode.update({ used: true }, { where: { id: rc.id } });

    log.info('password reset successful', { email: emailLower });
    return res.json({ message: 'Password updated successfully' });
  } catch (err) {
    log.error('reset-password error', { err });
    return res.status(500).json({ error: 'Failed to reset password' });
  }
});

export default router;
