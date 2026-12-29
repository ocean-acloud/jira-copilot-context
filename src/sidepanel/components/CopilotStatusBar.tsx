import { Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Spinner } from './Spinner';
import type { CopilotStatus } from '../../shared/types';

interface CopilotStatusBarProps {
  status: CopilotStatus;
  isLocked: boolean;
  hasActiveJob: boolean;
  onRecheck: () => void;
  onConnect: () => void;
  onReloadCopilot: () => void;
  onFocusCopilot: () => void;
  onNewChat: () => void;
  onDeleteChat: () => void;
}

export function CopilotStatusBar({
  status,
  isLocked,
  hasActiveJob,
  onRecheck,
  onConnect,
  onReloadCopilot,
  onFocusCopilot,
  onNewChat,
  onDeleteChat,
}: CopilotStatusBarProps) {
  const isBusyChecking = status.state === 'checking';

  const dotClass =
    status.state === 'connected'
      ? 'bg-emerald-500 dark:bg-emerald-400'
      : status.state === 'signed_out'
        ? 'bg-amber-500 dark:bg-amber-400'
        : status.state === 'error'
          ? 'bg-rose-500 dark:bg-rose-400'
          : 'bg-slate-400 dark:bg-slate-500';

  const containerClass =
    status.state === 'connected'
      ? 'border-emerald-200/80 bg-emerald-50/70 text-emerald-900 dark:border-emerald-800/70 dark:bg-emerald-950/50 dark:text-emerald-200'
      : status.state === 'signed_out'
        ? 'border-amber-200 bg-amber-50/80 text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/50 dark:text-amber-200'
        : status.state === 'error'
          ? 'border-rose-200 bg-rose-50/80 text-rose-900 dark:border-rose-800/70 dark:bg-rose-950/50 dark:text-rose-200'
          : 'border-slate-200 bg-white text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200';

  const label =
    status.state === 'connected'
      ? 'Copilot: Signed in'
      : status.state === 'signed_out'
        ? 'Copilot: Not signed in'
        : status.state === 'not_open'
          ? 'Copilot: Not open'
          : status.state === 'checking'
            ? 'Copilot: Checking...'
            : status.state === 'loading'
              ? 'Copilot: Loading...'
              : 'Copilot: Disconnected';

  return (
    <div
      className={`flex shrink-0 items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-[11px] ${containerClass}`}
    >
      <div className="flex min-w-0 items-center gap-1.5">
        {status.state === 'checking' || status.state === 'loading' ? (
          <Spinner className="h-3 w-3 text-blue-600 dark:text-blue-400" />
        ) : (
          <span className={`h-2 w-2 shrink-0 rounded-full ${dotClass}`} />
        )}
        <span
          className="truncate font-medium"
          title={
            status.chatTurnCount
              ? `${status.message} • ${status.chatTurnCount} message(s) in current chat`
              : status.message
          }
        >
          {label}
        </span>
      </div>

      <div className="flex shrink-0 items-center gap-1">
        {status.state === 'connected' && (
          <>
            <button
              type="button"
              disabled={isLocked}
              onClick={onNewChat}
              title="Start a fresh Copilot chat"
              className="inline-flex items-center gap-0.5 rounded border border-emerald-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800 transition hover:bg-emerald-100/60 disabled:opacity-50 dark:border-emerald-700 dark:bg-slate-900 dark:text-emerald-300 dark:hover:bg-emerald-950"
            >
              <Plus className="h-2.5 w-2.5" />
              New chat
            </button>
            <button
              type="button"
              disabled={isLocked}
              onClick={onDeleteChat}
              aria-label="Delete current Copilot chat"
              title="Delete current Copilot chat"
              className="inline-flex h-5 w-5 items-center justify-center rounded border border-emerald-300 bg-white text-slate-600 transition hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50 dark:border-emerald-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-rose-800 dark:hover:bg-rose-950/60 dark:hover:text-rose-300"
            >
              <Trash2 className="h-2.5 w-2.5" />
            </button>
          </>
        )}

        {status.state === 'not_open' && (
          <button
            type="button"
            disabled={isLocked}
            onClick={onConnect}
            className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            Connect
          </button>
        )}

        {status.state === 'signed_out' && (
          <button
            type="button"
            disabled={isLocked}
            onClick={onFocusCopilot}
            className="rounded bg-amber-600 px-2 py-0.5 text-[10px] font-semibold text-white transition hover:bg-amber-700 disabled:opacity-50 dark:bg-amber-500 dark:text-slate-950 dark:hover:bg-amber-400"
          >
            Sign in
          </button>
        )}

        {(status.state === 'error' || status.state === 'loading') && (
          <button
            type="button"
            disabled={hasActiveJob || isBusyChecking}
            onClick={onReloadCopilot}
            title="Reload background Copilot tab"
            className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            Reload
          </button>
        )}

        {status.state === 'error' && (
          <button
            type="button"
            disabled={hasActiveJob || isBusyChecking}
            onClick={onFocusCopilot}
            className="rounded bg-rose-600 px-2 py-0.5 text-[10px] font-semibold text-white transition hover:bg-rose-700 disabled:opacity-50 dark:bg-rose-500 dark:text-white dark:hover:bg-rose-400"
          >
            Open
          </button>
        )}

        <button
          type="button"
          disabled={hasActiveJob || isBusyChecking}
          onClick={onRecheck}
          aria-label="Recheck Copilot connection"
          title="Recheck Copilot connection"
          className="inline-flex h-5 w-5 items-center justify-center rounded text-slate-600 transition hover:bg-black/5 hover:text-slate-900 disabled:opacity-40 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-white"
        >
          <RefreshCw className={`h-3 w-3 ${isBusyChecking ? 'animate-spin' : ''}`} />
        </button>
      </div>
    </div>
  );
}
