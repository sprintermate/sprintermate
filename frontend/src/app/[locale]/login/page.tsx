import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { Link } from '@/i18n/navigation';
import LoginForm from '@/components/LoginForm';

type Props = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ error?: string }>;
};

interface AuthProviders {
  microsoft: boolean;
  passwordSignup: boolean;
}

async function getProviders(): Promise<AuthProviders> {
  try {
    const res = await fetch(`${process.env.BACKEND_URL}/api/auth/providers`, { cache: 'no-store' });
    if (res.ok) return await res.json() as AuthProviders;
  } catch {
    // Backend unreachable: offer the password form only.
  }
  return { microsoft: false, passwordSignup: true };
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  const isEn = locale !== 'tr';
  return {
    title: isEn ? 'Sign In' : 'Giriş Yap',
    description: isEn
      ? 'Sign in to your Sprintermate AI account.'
      : 'Sprintermate AI hesabınıza giriş yapın.',
    robots: { index: false, follow: false },
  };
}

export default async function LoginPage({ params, searchParams }: Props) {
  const { locale } = await params;
  const { error } = await searchParams;
  setRequestLocale(locale);

  // If the user already has a valid session, skip the login screen.
  try {
    const cookieStore = await cookies();
    const res = await fetch(`${process.env.BACKEND_URL}/api/auth/me`, {
      headers: { Cookie: cookieStore.toString() },
      cache: 'no-store',
    });
    if (res.ok) {
      redirect(`/${locale}/dashboard`);
    }
  } catch {
    // Backend unreachable — fall through and show the login page.
  }

  const t = await getTranslations('login');
  const providers = await getProviders();

  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50 dark:bg-slate-950 px-4">
      <div className="w-full max-w-md space-y-8">

        {/* Logo + heading */}
        <div className="text-center space-y-4">
          <div className="flex justify-center">
            <div className="w-14 h-14 rounded-2xl bg-cyan-600/20 border border-cyan-500/30 dark:bg-indigo-600/20 dark:border-indigo-500/30 flex items-center justify-center">
              <div className="w-7 h-7 rounded-md bg-cyan-600 dark:bg-indigo-600 flex items-center justify-center">
                <span className="text-white font-bold text-xs">SP</span>
              </div>
            </div>
          </div>
          <h1 className="text-3xl font-bold text-gray-900 dark:text-white">{t('title')}</h1>
          <p className="text-gray-500 dark:text-slate-400 text-sm leading-relaxed max-w-sm mx-auto">
            {t('description')}
          </p>
        </div>

        {/* Sign-in card */}
        <div className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-2xl p-8 space-y-6 shadow-xl">
          <LoginForm locale={locale} microsoft={providers.microsoft} initialError={error ?? null} />
          {providers.passwordSignup && (
            <p className="text-center text-gray-400 dark:text-slate-500 text-sm">
              {t('noAccount')}{' '}
              <Link href="/register" locale={locale} className="text-cyan-600 hover:text-cyan-500 dark:text-indigo-400 dark:hover:text-indigo-300 underline underline-offset-2">
                {t('register')}
              </Link>
            </p>
          )}
        </div>

        <p className="text-center text-gray-400 dark:text-slate-600 text-xs">
          Sprintermate AI — AI-Powered Agile
        </p>
      </div>
    </div>
  );
}
