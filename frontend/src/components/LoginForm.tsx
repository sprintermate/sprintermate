'use client';

import { useState, FormEvent } from 'react';
import { useTranslations } from 'next-intl';

const BACKEND = process.env.NEXT_PUBLIC_BACKEND_URL ?? '';

/** Errors the Microsoft sign-in redirects back with (?error=…). */
const MICROSOFT_ERRORS = [
  'microsoft_disabled', 'microsoft_cancelled', 'microsoft_expired', 'microsoft_failed',
  'microsoft_no_email', 'email_domain_not_allowed', 'account_conflict',
  'dgen_microsoft_required',
] as const;

interface Props {
  locale: string;
  /** Show "Sign in with Microsoft" (the backend has Entra ID configured). */
  microsoft?: boolean;
  initialError?: string | null;
}

export default function LoginForm({ locale, microsoft = false, initialError = null }: Props) {
  const t = useTranslations('login');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(() => {
    if (!initialError) return null;
    const known = (MICROSOFT_ERRORS as readonly string[]).includes(initialError);
    return known ? t(`error.${initialError}` as 'error.microsoft_failed') : t('error.unknown');
  });

  // Same origin as the page: nginx (or the dev rewrite) sends /api to the backend,
  // and the callback comes back to this origin.
  const microsoftHref = `/api/auth/microsoft/login?locale=${encodeURIComponent(locale)}&returnTo=${encodeURIComponent(`/${locale}/dashboard`)}`;
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      const res = await fetch(`${BACKEND}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ email, password }),
      });

      if (res.ok) {
        window.location.href = `/${locale}/dashboard`;
        return;
      }

      if (res.status === 401) {
        setError(t('error.invalid_credentials'));
      } else {
        setError(t('error.unknown'));
      }
    } catch {
      setError(t('error.network_error'));
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-5">
      {microsoft && (
        <>
          <a
            href={microsoftHref}
            className="w-full flex items-center justify-center gap-3 py-2.5 rounded-lg border border-gray-300 bg-white hover:bg-gray-50 text-gray-900 dark:border-slate-600 dark:bg-slate-800 dark:hover:bg-slate-700 dark:text-white text-sm font-medium transition-colors"
          >
            <svg aria-hidden width="18" height="18" viewBox="0 0 21 21">
              <rect x="1" y="1" width="9" height="9" fill="#f25022" />
              <rect x="11" y="1" width="9" height="9" fill="#7fba00" />
              <rect x="1" y="11" width="9" height="9" fill="#00a4ef" />
              <rect x="11" y="11" width="9" height="9" fill="#ffb900" />
            </svg>
            {t('signInWithMicrosoft')}
          </a>
          <div className="flex items-center gap-3 text-xs text-gray-400 dark:text-slate-500">
            <span className="flex-1 h-px bg-gray-200 dark:bg-slate-700" />
            {t('orWithEmail')}
            <span className="flex-1 h-px bg-gray-200 dark:bg-slate-700" />
          </div>
        </>
      )}
      <form onSubmit={handleSubmit} className="space-y-5">
        <div className="space-y-2">
          <label htmlFor="email" className="block text-sm font-medium text-gray-700 dark:text-slate-300">
            {t('emailLabel')}
          </label>
          <input
            id="email"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder={t('emailPlaceholder')}
            className="w-full px-4 py-2.5 rounded-lg bg-gray-100 border border-gray-300 text-gray-900 placeholder-gray-400 dark:bg-slate-800 dark:border-slate-700 dark:text-white dark:placeholder-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500 dark:focus:ring-indigo-500 focus:border-transparent transition"
          />
        </div>

        <div className="space-y-2">
          <label htmlFor="password" className="block text-sm font-medium text-gray-700 dark:text-slate-300">
            {t('passwordLabel')}
          </label>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder={t('passwordPlaceholder')}
            className="w-full px-4 py-2.5 rounded-lg bg-gray-100 border border-gray-300 text-gray-900 placeholder-gray-400 dark:bg-slate-800 dark:border-slate-700 dark:text-white dark:placeholder-slate-500 text-sm focus:outline-none focus:ring-2 focus:ring-cyan-500 dark:focus:ring-indigo-500 focus:border-transparent transition"
          />
          <div className="flex justify-end">
            <a
              href={`/${locale}/forgot-password`}
              className="text-xs text-cyan-600 hover:text-cyan-500 dark:text-indigo-400 dark:hover:text-indigo-300 underline underline-offset-2"
            >
              {t('forgotPassword')}
            </a>
          </div>
        </div>

        {error && (
          <p className="text-sm text-red-600 bg-red-50 border border-red-200 dark:text-red-400 dark:bg-red-900/20 dark:border-red-800/40 rounded-lg px-4 py-2.5">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={loading}
          className="w-full py-2.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 dark:bg-indigo-600 dark:hover:bg-indigo-500 disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-medium transition-colors"
        >
          {loading ? t('signingIn') : t('signIn')}
        </button>
      </form>
    </div>
  );
}
