import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { Link } from '@/i18n/navigation';
import RegisterForm from '@/components/RegisterForm';

type Props = {
  params: Promise<{ locale: string }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  const isEn = locale !== 'tr';
  return {
    title: isEn ? 'Create Account' : 'Hesap Oluştur',
    description: isEn
      ? 'Create a free Sprintermate AI account.'
      : 'Ücretsiz bir Sprintermate AI hesabı oluşturun.',
    robots: { index: false, follow: false },
  };
}

/** Whether password sign-up is open (closed once Microsoft sign-in is configured). */
async function passwordSignupOpen(): Promise<boolean> {
  try {
    const res = await fetch(`${process.env.BACKEND_URL}/api/auth/providers`, { cache: 'no-store' });
    if (res.ok) return ((await res.json()) as { passwordSignup?: boolean }).passwordSignup !== false;
  } catch {
    // Backend unreachable: show the form; the backend still decides.
  }
  return true;
}

export default async function RegisterPage({ params }: Props) {
  const { locale } = await params;
  setRequestLocale(locale);

  // If the user already has a valid session, skip the register screen.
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
    // Backend unreachable — fall through and show the register page.
  }

  const t = await getTranslations('register');
  const signupOpen = await passwordSignupOpen();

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

        {/* Register card */}
        <div className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-800 rounded-2xl p-8 space-y-6 shadow-xl">
          {signupOpen ? (
            <RegisterForm locale={locale} />
          ) : (
            <div className="text-center space-y-4">
              <p className="text-lg font-semibold text-gray-900 dark:text-white">{t('closedTitle')}</p>
              <p className="text-sm text-gray-500 dark:text-slate-400">{t('closedDescription')}</p>
              <Link
                href="/login"
                locale={locale}
                className="inline-block px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white text-sm font-medium transition-colors"
              >
                {t('goToLogin')}
              </Link>
            </div>
          )}
          <p className="text-center text-gray-400 dark:text-slate-500 text-sm">
            {t('hasAccount')}{' '}
            <Link href="/login" locale={locale} className="text-cyan-600 hover:text-cyan-500 dark:text-indigo-400 dark:hover:text-indigo-300 underline underline-offset-2">
              {t('signIn')}
            </Link>
          </p>
        </div>

        <p className="text-center text-gray-400 dark:text-slate-600 text-xs">
          Sprintermate AI — AI-Powered Agile
        </p>
      </div>
    </div>
  );
}
