import type { Metadata } from 'next';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import EstimationMetricsClient, { MetricsProject } from '../../../../../components/EstimationMetricsClient';
import { ThemeToggle } from '../../../../../components/ThemeProvider';

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};
import LogoutButton from '../../../../../components/LogoutButton';

type Props = { 
  params: Promise<{ locale: string; projectId: string }> 
};

interface UserSession {
  id: string;
  displayName: string;
  email: string;
}

async function getUser(cookieHeader: string): Promise<UserSession | null> {
  try {
    const res = await fetch(`${process.env.BACKEND_URL}/api/auth/me`, {
      headers: { Cookie: cookieHeader },
      cache: 'no-store',
    });
    if (!res.ok) return null;
    return res.json() as Promise<UserSession>;
  } catch {
    return null;
  }
}

async function getProjects(cookieHeader: string): Promise<Project[]> {
  try {
    const res = await fetch(`${process.env.BACKEND_URL}/api/projects`, {
      headers: { Cookie: cookieHeader },
      cache: 'no-store',
    });
    if (!res.ok) return [];
    return await res.json() as Project[];
  } catch {
    return [];
  }
}

interface Project {
  id: string;
  name: string;
  display_name: string | null;
  organization: string;
  team: string | null;
  ado_url: string | null;
  hasPat?: boolean;
  created_at: string;
}

export default async function ProjectMetricsPage({ params }: Props) {
  const { locale, projectId } = await params;
  setRequestLocale(locale);

  const cookieStore = await cookies();
  const cookieHeader = cookieStore.toString();
  const user = await getUser(cookieHeader);

  if (!user) {
    redirect(`/${locale}/login`);
  }

  const projects = await getProjects(cookieHeader);
  const project = projects.find((p) => p.id === projectId) || null;
  const t = await getTranslations('metrics');

  if (!project) {
    redirect(`/${locale}/dashboard`);
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-50 via-white to-indigo-50/30 dark:from-slate-950 dark:via-slate-900 dark:to-indigo-950/20">
      {/* Header */}
      <header className="sticky top-0 z-40 border-b border-gray-200/60 bg-white/80 dark:border-slate-800/60 dark:bg-slate-950/80 backdrop-blur-md">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <a
              href={`/${locale}/dashboard`}
              className="flex items-center gap-2 hover:opacity-80 transition-opacity"
            >
              <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-cyan-500 to-indigo-600 dark:from-indigo-500 dark:to-violet-600 flex items-center justify-center shadow-lg">
                <span className="text-white font-bold text-sm">SA</span>
              </div>
              <span className="font-semibold text-gray-900 dark:text-white">Sprintermate AI</span>
            </a>
            
            <div className="hidden sm:flex items-center gap-2 text-sm text-gray-500 dark:text-slate-400">
              <span>/</span>
              <span className="font-medium text-indigo-600 dark:text-indigo-400">{project.display_name || project.name}</span>
              <span>/</span>
              <span className="font-medium text-gray-700 dark:text-slate-300">{t('title')}</span>
            </div>
          </div>

          <div className="flex items-center gap-4">
            <div className="flex items-center gap-2">
              <div className="w-8 h-8 rounded-full bg-gradient-to-br from-cyan-500/30 to-indigo-600/30 border border-cyan-500/40 dark:from-indigo-500/30 dark:to-violet-600/30 dark:border-indigo-500/40 flex items-center justify-center">
                <span className="text-cyan-700 dark:text-indigo-300 text-xs font-medium">
                  {user.displayName.charAt(0).toUpperCase()}
                </span>
              </div>
              <span className="text-gray-700 dark:text-slate-300 text-sm hidden md:block">
                {user.displayName}
              </span>
            </div>

            <ThemeToggle />
            <LogoutButton locale={locale} />
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <EstimationMetricsClient
          projectId={projectId}
          locale={locale}
          projects={projects.map((p): MetricsProject => ({
            id: p.id,
            name: p.name,
            display_name: p.display_name,
            organization: p.organization,
            team: p.team,
            hasPat: p.hasPat,
          }))}
        />
      </main>
    </div>
  );
}
