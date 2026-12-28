import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, ExternalLink, Lock, X } from 'lucide-react';
import { Spinner } from './Spinner';
import type { FeatureId, LockState } from '../../shared/types';

interface LockStatusBarProps {
  lock: LockState;
  localError: string | null;
  onCancel: () => void;
  onFocusCopilot: () => void;
  onDismiss: () => void;
}

const FEATURE_LABELS: Record<FeatureId, string> = {
  'extract-context': 'Capturing Context',
  'fill-template-email': 'Generating Template Email',
  'internal-note': 'Generating Internal Note',
  'ask-question': 'Asking Copilot',
  'my-tickets': 'Asking Across My Tickets',
  'fill-page': 'Filling Page Elements',
};

export function LockStatusBar({
  lock,
  localError,
  onCancel,
  onFocusCopilot,
  onDismiss,
}: LockStatusBarProps) {
  const [elapsedSec, setElapsedSec] = useState(0);

  useEffect(() => {
    if (!lock.isLocked || !lock.startedAt) {
      setElapsedSec(0);
      return;
    }
    const update = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - (lock.startedAt ?? Date.now())) / 1000)));
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [lock.isLocked, lock.startedAt]);

  if (lock.isLocked) {
    const label = lock.activeFeature ? FEATURE_LABELS[lock.activeFeature] : 'Processing';
    return (
      <div
        role="status"
        aria-live="polite"
        aria-busy="true"
        className="shrink-0 rounded-xl border border-amber-200 bg-amber-50 p-3 shadow-xs dark:border-amber-800/70 dark:bg-amber-950/50"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-start gap-2">
            <Spinner className="mt-0.5 h-4 w-4 text-amber-600 dark:text-amber-400" />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                  {label}
                </span>
                <span className="inline-flex items-center gap-0.5 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:bg-amber-900/60 dark:text-amber-200">
                  <Lock className="h-2.5 w-2.5" />
                  {elapsedSec}s
                </span>
              </div>
              <p className="mt-0.5 break-words text-[11px] leading-snug text-amber-800 dark:text-amber-300">
                {lock.statusMessage}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="shrink-0 rounded-md border border-amber-300 bg-white px-2 py-1 text-[11px] font-medium text-amber-900 transition hover:bg-amber-100 focus:outline-none focus:ring-2 focus:ring-amber-500/40 dark:border-amber-700 dark:bg-slate-900 dark:text-amber-200 dark:hover:bg-amber-900/50"
          >
            Cancel
          </button>
        </div>
        <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-amber-200/70 dark:bg-amber-900/60">
          <div className="h-full w-1/2 animate-pulse rounded-full bg-amber-500 dark:bg-amber-400" />
        </div>
      </div>
    );
  }

  const displayError = lock.error || localError;
  if (displayError) {
    return (
      <div
        role="alert"
        className="shrink-0 rounded-xl border border-rose-200 bg-rose-50 p-3 text-rose-900 dark:border-rose-800/70 dark:bg-rose-950/50 dark:text-rose-200"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-start gap-2">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
            <div className="min-w-0">
              <p className="break-words text-xs font-medium leading-snug">{displayError}</p>
              {lock.requiresCopilotLogin && (
                <button
                  type="button"
                  onClick={onFocusCopilot}
                  className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-rose-600 px-2.5 py-1 text-[11px] font-medium text-white transition hover:bg-rose-700 dark:bg-rose-500 dark:hover:bg-rose-400"
                >
                  <ExternalLink className="h-3 w-3" />
                  Open Copilot Tab to Sign In
                </button>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss error"
            className="shrink-0 rounded p-0.5 text-rose-600 hover:bg-rose-100 hover:text-rose-900 dark:text-rose-400 dark:hover:bg-rose-900/60 dark:hover:text-rose-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  }

  if (lock.phase === 'completed' || lock.phase === 'cancelled') {
    const isCompleted = lock.phase === 'completed';
    return (
      <div
        className={`flex shrink-0 items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
          isCompleted
            ? 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-200'
            : 'border-slate-200 bg-slate-100 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200'
        }`}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {isCompleted && (
            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
          )}
          <span className="truncate font-medium">{lock.statusMessage}</span>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss status"
          className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    );
  }

  return null;
}
