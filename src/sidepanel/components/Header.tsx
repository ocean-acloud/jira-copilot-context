import { useState } from 'react';
import { Bug, Check, Lock, Monitor, Moon, Settings, Sparkles, Sun } from 'lucide-react';
import type { ThemeMode } from '../../shared/types';

interface HeaderProps {
  issueKey: string | null;
  isLocked: boolean;
  theme: ThemeMode;
  onCycleTheme: () => void;
  onOpenSettings: () => void;
  onCopyLogs: () => Promise<boolean>;
}

const THEME_LABELS: Record<ThemeMode, string> = {
  system: 'Theme: System (click for Light)',
  light: 'Theme: Light (click for Dark)',
  dark: 'Theme: Dark (click for System)',
};

export function Header({
  issueKey,
  isLocked,
  theme,
  onCycleTheme,
  onOpenSettings,
  onCopyLogs,
}: HeaderProps) {
  const [copiedLogs, setCopiedLogs] = useState(false);

  const handleCopyLogs = async () => {
    const ok = await onCopyLogs();
    if (ok) {
      setCopiedLogs(true);
      setTimeout(() => setCopiedLogs(false), 1500);
    }
  };

  const ThemeIcon = theme === 'dark' ? Moon : theme === 'light' ? Sun : Monitor;

  return (
    <header className="sticky top-0 z-20 flex shrink-0 items-center justify-between gap-2 border-b border-slate-200 bg-white/95 px-3 py-2.5 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95">
      <div className="flex min-w-0 items-center gap-2">
        <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br from-blue-600 to-indigo-600 text-white shadow-xs">
          <Sparkles className="h-4 w-4" />
        </div>
        <div className="flex min-w-0 items-center gap-1.5">
          <h1 className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
            Jira Copilot
          </h1>
          {issueKey ? (
            <span className="inline-flex shrink-0 items-center rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold tracking-wide text-blue-700 ring-1 ring-inset ring-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-800">
              {issueKey}
            </span>
          ) : (
            <span className="truncate text-[11px] text-slate-500 dark:text-slate-400">
              Open a ticket
            </span>
          )}
          {isLocked && (
            <span className="inline-flex shrink-0 items-center gap-0.5 rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 ring-1 ring-inset ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:ring-amber-800">
              <Lock className="h-2.5 w-2.5" />
              Busy
            </span>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          onClick={onCycleTheme}
          aria-label={THEME_LABELS[theme]}
          title={THEME_LABELS[theme]}
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700 dark:hover:text-white"
        >
          <ThemeIcon className="h-4 w-4" />
        </button>

        <button
          type="button"
          onClick={() => void handleCopyLogs()}
          aria-label="Copy diagnostic logs"
          title="Copy diagnostic logs (works even while busy)"
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700 dark:hover:text-white"
        >
          {copiedLogs ? (
            <Check className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          ) : (
            <Bug className="h-4 w-4" />
          )}
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          disabled={isLocked}
          aria-label="Settings"
          title="Settings"
          className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-100 hover:text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/40 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700 dark:hover:text-white"
        >
          <Settings className="h-4 w-4" />
        </button>
      </div>
    </header>
  );
}
