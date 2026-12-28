import type {
  ChatSessionState,
  ExtensionSettings,
  JiraTicketContext,
  JobResult,
  LockState,
  LogEntry,
  ThemeMode,
} from './types';

const VALID_THEMES = new Set<ThemeMode>(['system', 'light', 'dark']);

function normalizeTheme(value: unknown): ThemeMode {
  return typeof value === 'string' && VALID_THEMES.has(value as ThemeMode)
    ? (value as ThemeMode)
    : 'system';
}

export const DEFAULT_CHAT_SESSION: ChatSessionState = {
  turnCount: 0,
  lastLatencyMs: null,
  lastFailed: false,
  sentScopes: [],
  copilotTabId: null,
};

export const DEFAULT_LOCK_STATE: LockState = {
  isLocked: false,
  activeJobId: null,
  activeFeature: null,
  phase: 'idle',
  statusMessage: 'Ready',
  startedAt: null,
  updatedAt: Date.now(),
  error: null,
  copilotTabId: null,
  requiresCopilotLogin: false,
};

export const DEFAULT_SETTINGS: ExtensionSettings = {
  copilotUrl: 'https://m365.cloud.microsoft/chat',
  includeRawHttp: true,
  maxContextChars: 24000,
  autoFillEmail: false,
  emailTemplatePrompt:
    'Draft a professional, accurate email response using the full Jira ticket context, comments, HTTP data, and all attached screenshots. Keep tone polite, concise, and actionable.',
  emailFieldMappings: [
    { key: 'to', label: 'To Email', selector: '', mode: 'auto' },
    { key: 'cc', label: 'CC Email', selector: '', mode: 'auto' },
    { key: 'subject', label: 'Subject', selector: '', mode: 'auto' },
    { key: 'body', label: 'Email Body', selector: '', mode: 'auto' },
  ],
  theme: 'system',
};

const STORAGE_KEYS = {
  settings: 'jira_copilot_settings',
  lock: 'jira_copilot_lock',
  context: 'jira_copilot_context',
  lastResult: 'jira_copilot_last_result',
  chatSession: 'jira_copilot_chat_session',
  logs: 'jira_copilot_logs',
} as const;

export async function getSettings(): Promise<ExtensionSettings> {
  const data = await chrome.storage.local.get(STORAGE_KEYS.settings);
  const stored = data[STORAGE_KEYS.settings] as Partial<ExtensionSettings> | undefined;
  if (!stored) return { ...DEFAULT_SETTINGS };
  return {
    ...DEFAULT_SETTINGS,
    ...stored,
    theme: normalizeTheme(stored.theme),
    emailFieldMappings:
      Array.isArray(stored.emailFieldMappings) && stored.emailFieldMappings.length > 0
        ? stored.emailFieldMappings
        : DEFAULT_SETTINGS.emailFieldMappings,
  };
}

export async function saveSettings(settings: ExtensionSettings): Promise<ExtensionSettings> {
  const normalized: ExtensionSettings = {
    ...DEFAULT_SETTINGS,
    ...settings,
    theme: normalizeTheme(settings.theme),
    maxContextChars: Math.max(4000, Math.min(100000, Number(settings.maxContextChars) || 24000)),
  };
  await chrome.storage.local.set({ [STORAGE_KEYS.settings]: normalized });
  return normalized;
}

export async function getSessionLock(): Promise<LockState> {
  const data = await chrome.storage.session.get(STORAGE_KEYS.lock);
  return (data[STORAGE_KEYS.lock] as LockState | undefined) ?? { ...DEFAULT_LOCK_STATE };
}

export async function saveSessionLock(lock: LockState): Promise<void> {
  await chrome.storage.session.set({ [STORAGE_KEYS.lock]: lock });
}

export async function getSessionContext(): Promise<JiraTicketContext | null> {
  const data = await chrome.storage.session.get(STORAGE_KEYS.context);
  return (data[STORAGE_KEYS.context] as JiraTicketContext | undefined) ?? null;
}

export async function saveSessionContext(context: JiraTicketContext | null): Promise<void> {
  await chrome.storage.session.set({ [STORAGE_KEYS.context]: context });
}

export async function getSessionLastResult(): Promise<JobResult | null> {
  const data = await chrome.storage.session.get(STORAGE_KEYS.lastResult);
  return (data[STORAGE_KEYS.lastResult] as JobResult | undefined) ?? null;
}

export async function saveSessionLastResult(result: JobResult | null): Promise<void> {
  await chrome.storage.session.set({ [STORAGE_KEYS.lastResult]: result });
}

export async function getSessionChat(): Promise<ChatSessionState> {
  const data = await chrome.storage.session.get(STORAGE_KEYS.chatSession);
  const stored = data[STORAGE_KEYS.chatSession] as Partial<ChatSessionState> | undefined;
  if (!stored) return { ...DEFAULT_CHAT_SESSION };
  return {
    ...DEFAULT_CHAT_SESSION,
    ...stored,
    sentScopes: Array.isArray(stored.sentScopes) ? stored.sentScopes : [],
  };
}

export async function saveSessionChat(session: ChatSessionState): Promise<void> {
  await chrome.storage.session.set({ [STORAGE_KEYS.chatSession]: session });
}

export async function getSessionLogs(): Promise<LogEntry[]> {
  const data = await chrome.storage.session.get(STORAGE_KEYS.logs);
  const stored = data[STORAGE_KEYS.logs];
  return Array.isArray(stored) ? (stored as LogEntry[]) : [];
}

export async function saveSessionLogs(logs: LogEntry[]): Promise<void> {
  await chrome.storage.session.set({ [STORAGE_KEYS.logs]: logs });
}

export { STORAGE_KEYS };
