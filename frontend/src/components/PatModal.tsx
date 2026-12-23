'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';

const BACKEND = process.env.NEXT_PUBLIC_BACKEND_URL ?? '';

export type PatStatus = 'valid' | 'invalid' | 'missing' | 'unknown';

interface Props {
  status: PatStatus | null;
  /** An organization of the user's boards, for the "create a PAT" link. */
  organization?: string | null;
  onSaved: (status: PatStatus) => void;
  onClose: () => void;
}

/** Asks for the user's Azure DevOps PAT; the backend checks it with Azure DevOps before saving. */
export default function PatModal({ status, organization, onSaved, onClose }: Props) {
  const t = useTranslations('pat');
  const [pat, setPat] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  async function save() {
    if (!pat.trim()) return;
    setSaving(true);
    setError('');
    try {
      const res = await fetch(`${BACKEND}/api/auth/pat`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ pat: pat.trim() }),
      });
      const data = await res.json().catch(() => ({})) as { status?: PatStatus; code?: string; boards?: string[] };
      if (!res.ok) {
        if (data.code !== 'PAT_INVALID') { setError(t('errorSave')); return; }
        // Name the organizations/projects tried: a PAT made for another organization fails here
        const tried = (data.boards ?? []).slice(0, 5);
        setError(tried.length ? `${t('errorInvalid')} ${t('triedBoards', { boards: tried.join(', ') })}` : t('errorInvalid'));
        return;
      }
      setPat('');
      onSaved(data.status ?? 'unknown');
    } catch {
      setError(t('errorSave'));
    } finally {
      setSaving(false);
    }
  }

  const tokensUrl = organization
    ? `https://dev.azure.com/${encodeURIComponent(organization)}/_usersSettings/tokens`
    : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm"
      onClick={() => !saving && onClose()}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pat-title"
        className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-2xl p-6 w-full max-w-md mx-4 shadow-2xl"
        onClick={e => e.stopPropagation()}
      >
        <h2 id="pat-title" className="text-lg font-bold text-gray-900 dark:text-white mb-2">{t('title')}</h2>
        <p className="text-sm text-gray-500 dark:text-slate-400 mb-5">
          {status === 'invalid' ? t('descInvalid') : status === 'valid' || status === 'unknown' ? t('descChange') : t('descMissing')}
        </p>
        <form onSubmit={e => { e.preventDefault(); save(); }} className="space-y-3">
          <div>
            <label htmlFor="pat-input" className="block text-xs text-gray-500 dark:text-slate-500 mb-1">{t('label')}</label>
            <input
              id="pat-input"
              type="password"
              required
              autoFocus
              autoComplete="off"
              spellCheck={false}
              value={pat}
              onChange={e => setPat(e.target.value)}
              className="w-full bg-gray-100 border border-gray-300 dark:bg-slate-800 dark:border-slate-700 rounded-lg px-3 py-2 text-sm text-gray-900 dark:text-white focus:outline-none focus:border-cyan-500 dark:focus:border-indigo-500 font-mono"
            />
            <p className="text-xs text-gray-400 dark:text-slate-500 mt-1.5">
              {t('scope')}
              {tokensUrl && (
                <>
                  {' · '}
                  <a href={tokensUrl} target="_blank" rel="noopener noreferrer" className="text-cyan-600 dark:text-indigo-400 hover:underline">
                    {t('create')}
                  </a>
                </>
              )}
            </p>
          </div>
          {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
          <div className="flex gap-2 justify-end pt-2">
            <button
              type="button"
              onClick={onClose}
              disabled={saving}
              className="px-3 py-1.5 rounded-lg border border-gray-300 dark:border-slate-700 text-gray-500 hover:text-gray-900 dark:text-slate-400 dark:hover:text-white text-sm transition-colors"
            >
              {t('later')}
            </button>
            <button
              type="submit"
              disabled={saving || !pat.trim()}
              className="px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white text-sm font-medium disabled:opacity-50 transition-colors"
            >
              {saving ? t('checking') : t('save')}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

/** Small status button for the dashboard: opens the PAT modal. */
export function PatStatusButton({ status, onClick }: { status: PatStatus | null; onClick: () => void }) {
  const t = useTranslations('pat');
  if (!status) return null;
  const ok = status === 'valid';
  const label = ok ? t('statusValid') : status === 'unknown' ? t('statusUnknown') : status === 'invalid' ? t('statusInvalid') : t('statusMissing');
  return (
    <button
      type="button"
      onClick={onClick}
      title={label}
      className={`ml-auto self-center mb-1 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors ${
        ok || status === 'unknown'
          ? 'border-gray-200 text-gray-500 hover:text-gray-900 dark:border-slate-700 dark:text-slate-400 dark:hover:text-white'
          : 'border-red-300 text-red-700 bg-red-50 hover:bg-red-100 dark:border-red-800/60 dark:text-red-300 dark:bg-red-900/20'
      }`}
    >
      <span aria-hidden="true" className={`w-1.5 h-1.5 rounded-full ${ok ? 'bg-emerald-500' : status === 'unknown' ? 'bg-amber-500' : 'bg-red-500'}`} />
      {t('button')}
      <span className="sr-only">: {label}</span>
    </button>
  );
}
