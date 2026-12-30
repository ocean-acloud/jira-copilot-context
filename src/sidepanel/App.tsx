import { Suspense, lazy, useState } from 'react';
import { useExtensionState } from './useExtensionState';
import { Spinner } from './components/Spinner';
import { useTheme } from './useTheme';
import { Header } from './components/Header';
import { CopilotStatusBar } from './components/CopilotStatusBar';
import { LockStatusBar } from './components/LockStatusBar';
import { ActionPanel } from './components/ActionPanel';
import { ResponsePanel } from './components/ResponsePanel';
import type { ThemeMode } from '../shared/types';

const SettingsDialog = lazy(() =>
  import('./components/SettingsDialog').then((m) => ({ default: m.SettingsDialog }))
);

const NEXT_THEME: Record<ThemeMode, ThemeMode> = {
  system: 'light',
  light: 'dark',
  dark: 'system',
};

export function App() {
  const {
    loading,
    isLocked,
    lock,
    activeIssueKey,
    isJiraTab,
    copilotStatus,
    lastResult,
    settings,
    localError,
    runPreset,
    cancelJob,
    focusCopilotTab,
    startNewCopilotChat,
    deleteCopilotChat,
    checkCopilotStatus,
    clearStatus,
    clearResults,
    copyLogs,
    updateSettings,
  } = useExtensionState();

  const [settingsOpen, setSettingsOpen] = useState(false);

  // Sync dark/light/system class with html root element
  useTheme(settings.theme);

  const handleCycleTheme = () => {
    const next = NEXT_THEME[settings.theme] ?? 'system';
    void updateSettings({ ...settings, theme: next });
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 p-4 text-slate-600 dark:bg-slate-950 dark:text-slate-300">
        <Spinner className="mr-2 h-4 w-4 text-blue-600 dark:text-blue-400" />
        <span className="text-xs font-medium">Loading...</span>
      </div>
    );
  }

  const isBusy =
    isLocked ||
    copilotStatus.state === 'checking' ||
    copilotStatus.state === 'loading';
  const isCopilotConnected =
    copilotStatus.state === 'connected' || copilotStatus.state === 'not_open';

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <Header
        issueKey={activeIssueKey}
        isLocked={isBusy}
        theme={settings.theme}
        onCycleTheme={handleCycleTheme}
        onOpenSettings={() => setSettingsOpen(true)}
        onCopyLogs={copyLogs}
      />

      <main className="flex min-h-0 flex-1 flex-col gap-3 overflow-hidden p-3">
        <CopilotStatusBar
          status={copilotStatus}
          isLocked={isBusy}
          hasActiveJob={isLocked}
          onRecheck={() => void checkCopilotStatus(false)}
          onConnect={() => void checkCopilotStatus(true)}
          onReloadCopilot={() => void checkCopilotStatus(true, true)}
          onFocusCopilot={() => void focusCopilotTab()}
          onNewChat={() => void startNewCopilotChat()}
          onDeleteChat={() => void deleteCopilotChat()}
        />

        <LockStatusBar
          lock={lock}
          localError={localError}
          onCancel={() => void cancelJob()}
          onFocusCopilot={() => void focusCopilotTab()}
          onDismiss={() => void clearStatus()}
        />

        <ActionPanel
          isLocked={isBusy}
          hasIssueKey={Boolean(activeIssueKey)}
          isJiraTab={isJiraTab}
          isCopilotConnected={isCopilotConnected}
          lastResult={lastResult}
          onRunPreset={(presetId, customQuestion, templateId, includeProbing, timeframe, routingTeam) =>
            void runPreset(presetId, customQuestion, templateId, includeProbing, timeframe, routingTeam)
          }
        />

        <ResponsePanel
          result={lastResult}
          isLocked={isBusy}
          onClear={() => void clearResults()}
        />
      </main>

      {settingsOpen && (
        <Suspense fallback={null}>
          <SettingsDialog
            open={settingsOpen}
            onOpenChange={setSettingsOpen}
            settings={settings}
            isLocked={isBusy}
            onSave={updateSettings}
          />
        </Suspense>
      )}
    </div>
  );
}
