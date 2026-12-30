import {
  FULL_CONTEXT_MAX_CHARS,
  INLINE_CONTEXT_LIMIT,
  cleanCopilotResponseText,
  extractJiraIssueKey,
  extractMediaFileUuid,
  formatTicketContextForPrompt,
  hasCompleteJsonObject,
  markdownToProseMirrorHtml,
  parseStructuredEmailResponse,
} from '../shared/context-formatter';
import {
  buildEmailTemplatePrompt,
  extractRecipientOverride,
  getActiveDynamicFields,
  getEmailTemplate,
  renderEmailTemplate,
  resolveRequestedRecipientFromPrompt,
  resolveTargetRecipientFromOverride,
} from '../shared/email-templates';
import {
  buildFollowUpPrompt,
  buildInternalNotePrompt,
  buildPromptForMyTickets,
  buildPromptForPreset,
} from '../shared/presets';
import {
  DEFAULT_CHAT_SESSION,
  DEFAULT_LOCK_STATE,
  getSessionChat,
  getSessionContext,
  getSessionLastResult,
  getSessionLock,
  getSessionLogs,
  getSettings,
  saveSessionChat,
  saveSessionContext,
  saveSessionLastResult,
  saveSessionLock,
  saveSessionLogs,
  saveSettings,
} from '../shared/storage';
import type {
  ApiErrorResponse,
  ChatSessionState,
  ContextFileAttachment,
  CopilotAskResponse,
  CopilotPingResponse,
  CopilotPollResponse,
  CopilotStatus,
  CopilotSubmitResponse,
  ExportedImageFile,
  ExtensionStateSnapshot,
  FeatureId,
  JiraCollectContextResponse,
  JiraCollectMyTicketsResponse,
  JiraFillCustomerReplyResponse,
  JiraTicketContext,
  JiraUserInfo,
  JobResult,
  LockState,
  LogEntry,
  LogLevel,
  LogSource,
  MyTicketImageTask,
  PanelToBackgroundMessage,
  ProcessPhase,
  StateUpdatedMessage,
  TicketImageMeta,
  TicketImagePayload,
} from '../shared/types';

const MAX_LOG_ENTRIES = 250;
let logBuffer: LogEntry[] = [];
let logsLoaded = false;

function compactForLog(value: unknown, maxStr = 320): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value.length > maxStr ? `${value.slice(0, maxStr)}…(${value.length}c)` : value;
  }
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    return value.slice(0, 40).map((item) => compactForLog(item, maxStr));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k === 'dataUrl' || k === 'thumbnailDataUrl') {
        out[k] = typeof v === 'string' ? `[dataUrl ${v.length}c]` : v;
      } else {
        out[k] = compactForLog(v, maxStr);
      }
    }
    return out;
  }
  return String(value);
}

async function ensureLogsLoaded(): Promise<void> {
  if (logsLoaded) return;
  logsLoaded = true;
  try {
    logBuffer = await getSessionLogs();
  } catch {
    logBuffer = [];
  }
}

let logFlushTimer: ReturnType<typeof setTimeout> | null = null;

function flushLogsNow(): void {
  if (logFlushTimer) {
    clearTimeout(logFlushTimer);
    logFlushTimer = null;
  }
  void saveSessionLogs(logBuffer).catch(() => {});
}

function addLog(
  source: LogSource,
  level: LogLevel,
  event: string,
  data?: unknown
): void {
  const entry: LogEntry = {
    ts: new Date().toISOString(),
    level,
    source,
    event,
    ...(data !== undefined ? { data: compactForLog(data) } : {}),
  };
  logBuffer.push(entry);
  if (logBuffer.length > MAX_LOG_ENTRIES) {
    logBuffer = logBuffer.slice(-MAX_LOG_ENTRIES);
  }
  if (level === 'error') {
    flushLogsNow();
  } else if (!logFlushTimer) {
    logFlushTimer = setTimeout(flushLogsNow, 1000);
  }
}

function formatLogsAsText(entries: LogEntry[]): string {
  const header = [
    `=== Jira Copilot Context Diagnostic Log ===`,
    `Exported: ${new Date().toISOString()}`,
    `Entries: ${entries.length}`,
    `Copilot Status: ${currentCopilotStatus.state} (${currentCopilotStatus.message})`,
    `Lock: isLocked=${currentLock.isLocked} phase=${currentLock.phase} msg="${currentLock.statusMessage}"`,
    `ChatSession: turns=${chatSession.turnCount} sentScopes=${JSON.stringify(chatSession.sentScopes)} copilotTabId=${chatSession.copilotTabId}`,
    `===========================================`,
  ].join('\n');

  const lines = entries.map((e) => {
    const time = e.ts.slice(11, 23); // HH:MM:SS.mmm
    const dataStr = e.data !== undefined ? ` | ${JSON.stringify(e.data)}` : '';
    return `[${time}] [${e.level.toUpperCase()}] [${e.source}] ${e.event}${dataStr}`;
  });

  return `${header}\n${lines.join('\n')}`;
}

const WATCHDOG_TIMEOUT_MS = 140_000;
const COPILOT_HOSTS = ['m365.cloud.microsoft', 'copilot.cloud.microsoft', 'copilot.microsoft.com'];
const LOGIN_HOSTS = ['login.microsoftonline.com', 'login.live.com', 'login.microsoft.com'];
const RETRY_DELAYS_MS = [150, 250, 400, 600, 800];
const MAX_CHAT_TURNS = 12;
const SLOW_RESPONSE_MS = 90_000;

let chatSession: ChatSessionState = { ...DEFAULT_CHAT_SESSION };

async function loadAndVerifyChatSession(): Promise<ChatSessionState> {
  const stored = await getSessionChat();
  chatSession = { ...stored };

  if (chatSession.copilotTabId !== null) {
    try {
      const existing = await chrome.tabs.get(chatSession.copilotTabId);
      if (!existing || !isCopilotUrl(existing.url)) {
        await resetChatSession();
      }
    } catch {
      // Copilot tab was closed while service worker was suspended
      await resetChatSession();
    }
  } else if (chatSession.turnCount > 0) {
    // Session had turns without a tracked tab — reset defensively
    await resetChatSession();
  }

  return chatSession;
}

async function resetChatSession(): Promise<void> {
  chatSession = { ...DEFAULT_CHAT_SESSION };
  await saveSessionChat(chatSession);
  if (currentCopilotStatus.chatTurnCount) {
    setCopilotStatus({
      ...currentCopilotStatus,
      chatTurnCount: 0,
    });
  }
}

function shouldRotateChat(session: ChatSessionState): boolean {
  if (session.turnCount >= MAX_CHAT_TURNS) return true;
  // Never rotate right after Turn 1/2 — Turn 1 uploads all images and naturally takes longer
  if (
    session.turnCount >= 3 &&
    session.lastLatencyMs !== null &&
    session.lastLatencyMs >= SLOW_RESPONSE_MS
  ) {
    return true;
  }
  if (session.lastFailed) return true;
  return false;
}

let currentLock: LockState = { ...DEFAULT_LOCK_STATE };
let currentCopilotStatus: CopilotStatus = {
  state: 'not_open',
  message: 'Copilot tab not open',
  tabId: null,
  url: null,
  checkedAt: 0,
};
let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
let activeAbortController: AbortController | null = null;

// In-memory full-resolution image cache keyed by issueKey (or tab URL fallback)
// Avoids overflowing chrome.storage.session's 10MB quota while keeping ALL images ready for Copilot.
const imagePayloadCache = new Map<string, TicketImagePayload[]>();

function cacheKeyForContext(ctx: JiraTicketContext): string {
  return ctx.issueKey ?? ctx.pageUrl;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      cleanup();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const cleanup = () => signal?.removeEventListener('abort', onAbort);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function broadcastState(
  lock: LockState,
  extras?: {
    context?: JiraTicketContext | null;
    lastResult?: JobResult | null;
    activeTabIssueKey?: string | null;
    isJiraTab?: boolean;
    copilotStatus?: CopilotStatus;
  }
): void {
  const msg: StateUpdatedMessage = {
    type: 'STATE_UPDATED',
    lock,
    ...extras,
  };
  chrome.runtime.sendMessage(msg).catch(() => {
    // Side panel may be closed; state is persisted in storage.session
  });
}

function setCopilotStatus(status: CopilotStatus): CopilotStatus {
  currentCopilotStatus = status;
  broadcastState(currentLock, { copilotStatus: status });
  return status;
}

function clearWatchdog(): void {
  if (watchdogTimer) {
    clearTimeout(watchdogTimer);
    watchdogTimer = null;
  }
}

async function getActiveTabInfo(): Promise<{ issueKey: string | null; isJiraTab: boolean }> {
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    const url = tab?.url ?? '';
    return {
      issueKey: url ? extractJiraIssueKey(url) : null,
      isJiraTab: isJiraUrl(url),
    };
  } catch {
    return { issueKey: null, isJiraTab: false };
  }
}

async function acquireLock(
  feature: FeatureId,
  phase: ProcessPhase,
  statusMessage: string
): Promise<{ ok: true; jobId: string; signal: AbortSignal } | ApiErrorResponse> {
  if (currentLock.isLocked) {
    return {
      ok: false,
      code: 'LOCKED',
      error: `Another operation is in progress: ${currentLock.statusMessage}`,
      lock: currentLock,
    };
  }

  const jobId = `job-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const now = Date.now();
  const controller = new AbortController();
  activeAbortController = controller;

  currentLock = {
    isLocked: true,
    activeJobId: jobId,
    activeFeature: feature,
    phase,
    statusMessage,
    startedAt: now,
    updatedAt: now,
    error: null,
    copilotTabId: currentLock.copilotTabId ?? null,
    requiresCopilotLogin: false,
  };

  await saveSessionLock(currentLock);
  broadcastState(currentLock);

  clearWatchdog();
  watchdogTimer = setTimeout(() => {
    if (currentLock.isLocked && currentLock.activeJobId === jobId) {
      activeAbortController?.abort();
      void releaseLock(
        'error',
        'Operation timed out and lock was released.',
        'The operation exceeded the maximum timeout (140s). Please try again.'
      );
    }
  }, WATCHDOG_TIMEOUT_MS);

  return { ok: true, jobId, signal: controller.signal };
}

async function updateLock(patch: Partial<LockState>): Promise<void> {
  currentLock = {
    ...currentLock,
    ...patch,
    updatedAt: Date.now(),
  };
  await saveSessionLock(currentLock);
  broadcastState(currentLock);
}

async function releaseLock(
  finalPhase: ProcessPhase,
  statusMessage: string,
  error: string | null = null,
  extras?: {
    context?: JiraTicketContext | null;
    lastResult?: JobResult | null;
    requiresCopilotLogin?: boolean;
    copilotTabId?: number | null;
  }
): Promise<void> {
  clearWatchdog();
  activeAbortController = null;
  currentLock = {
    isLocked: false,
    activeJobId: null,
    activeFeature: null,
    phase: finalPhase,
    statusMessage,
    startedAt: null,
    updatedAt: Date.now(),
    error,
    copilotTabId:
      extras?.copilotTabId !== undefined ? extras.copilotTabId : currentLock.copilotTabId,
    requiresCopilotLogin: extras?.requiresCopilotLogin ?? false,
  };
  await saveSessionLock(currentLock);
  broadcastState(currentLock, {
    context: extras?.context,
    lastResult: extras?.lastResult,
  });
}

function isJiraUrl(url?: string): boolean {
  if (!url) return false;
  try {
    return new URL(url).hostname.endsWith('.atlassian.net');
  } catch {
    return false;
  }
}

function isCopilotUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return COPILOT_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

function isLoginUrl(url?: string): boolean {
  if (!url) return false;
  try {
    const host = new URL(url).hostname.toLowerCase();
    return LOGIN_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  } catch {
    return false;
  }
}

async function getActiveJiraTab(): Promise<chrome.tabs.Tab | ApiErrorResponse> {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (!tab || tab.id === undefined) {
    return { ok: false, code: 'NO_TAB', error: 'No active browser tab found.' };
  }
  if (!isJiraUrl(tab.url)) {
    return {
      ok: false,
      code: 'NOT_JIRA',
      error: 'Please switch to a Jira Cloud ticket tab (*.atlassian.net) first.',
    };
  }
  return tab;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function fetchMediaUrlAsPayload(
  url: string,
  index: number,
  signal: AbortSignal
): Promise<TicketImagePayload | null> {
  try {
    const res = await fetch(url, { signal, credentials: 'omit' });
    if (!res.ok) return null;
    const contentType = res.headers.get('content-type') || 'image/png';
    if (!contentType.toLowerCase().startsWith('image/')) return null;

    const buffer = await res.arrayBuffer();
    if (buffer.byteLength === 0 || buffer.byteLength > 8 * 1024 * 1024) {
      return null;
    }

    const base64 = arrayBufferToBase64(buffer);
    const dataUrl = `data:${contentType};base64,${base64}`;
    const ext = contentType.split('/')[1]?.split(';')[0] || 'png';
    const uuid = extractMediaFileUuid(url);
    const filename = uuid ? `media-${uuid.slice(0, 8)}.${ext}` : `ticket-image-${index}.${ext}`;

    return {
      id: uuid ? `media-${uuid}` : `media-${index}-${Date.now()}`,
      filename,
      mimeType: contentType.split(';')[0],
      size: buffer.byteLength,
      source: 'media-cdn',
      sourceUrl: url,
      thumbnailDataUrl: buffer.byteLength <= 150 * 1024 ? dataUrl : undefined,
      dataUrl,
    };
  } catch {
    return null;
  }
}

function isReceivingEndMissingError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('Receiving end does not exist') ||
    msg.includes('Could not establish connection') ||
    msg.includes('The message port closed')
  );
}

/**
 * Reliably sends a message to a tab's content script, automatically injecting
 * `scriptFile` and retrying with backoff when the tab was already open before
 * extension install/reload ("Receiving end does not exist").
 */
async function sendMessageToTabReliable<T>(
  tabId: number,
  scriptFile: string,
  message: unknown,
  signal?: AbortSignal
): Promise<T> {
  // First attempt: script may already be loaded
  try {
    return (await chrome.tabs.sendMessage(tabId, message)) as T;
  } catch (firstErr) {
    if (!isReceivingEndMissingError(firstErr)) {
      throw firstErr;
    }
  }

  // Confirm tab still exists and is injectable
  const tab = await chrome.tabs.get(tabId);
  if (!tab.url || tab.url.startsWith('chrome://') || tab.url.startsWith('edge://')) {
    throw new Error('Cannot connect to this browser page.');
  }
  if (isLoginUrl(tab.url)) {
    throw new Error('LOGIN_REQUIRED');
  }

  // Inject the content script once and retry with backoff
  await chrome.scripting.executeScript({
    target: { tabId },
    files: [scriptFile],
  });

  let lastErr: unknown;
  for (const delay of RETRY_DELAYS_MS) {
    await sleep(delay, signal);
    try {
      return (await chrome.tabs.sendMessage(tabId, message)) as T;
    } catch (err) {
      lastErr = err;
      if (!isReceivingEndMissingError(err)) {
        throw err;
      }
    }
  }

  throw lastErr instanceof Error
    ? lastErr
    : new Error('Could not establish connection to the target tab. Please try again.');
}

async function performExtractMeta(
  tabId: number,
  signal: AbortSignal
): Promise<JiraTicketContext> {
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const collected = await sendMessageToTabReliable<
    JiraCollectContextResponse | { ok: false; error: string }
  >(tabId, 'jira-bridge.js', { type: 'JIRA_COLLECT_CONTEXT', lightweight: true }, signal);
  if (!collected || !('ok' in collected) || !collected.ok) {
    throw new Error(
      collected && 'error' in collected
        ? collected.error
        : 'Failed to read ticket metadata from Jira.'
    );
  }
  return collected.context;
}

async function performExtractContext(
  tabId: number,
  signal: AbortSignal
): Promise<{ context: JiraTicketContext; images: TicketImagePayload[] }> {
  await updateLock({
    phase: 'extracting_context',
    statusMessage: 'Reading Jira ticket data & HTTP responses...',
  });

  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

  const collected = await sendMessageToTabReliable<
    JiraCollectContextResponse | { ok: false; error: string }
  >(tabId, 'jira-bridge.js', { type: 'JIRA_COLLECT_CONTEXT' }, signal);

  if (!collected || !('ok' in collected) || !collected.ok) {
    throw new Error(
      collected && 'error' in collected
        ? collected.error
        : 'Failed to collect context from the Jira tab.'
    );
  }

  const allPayloads: TicketImagePayload[] = [...(collected.imagesPayload ?? [])];
  const allMetas: TicketImageMeta[] = [...(collected.context.images ?? [])];
  const existingUuids = new Set(
    allMetas.map((m) => extractMediaFileUuid(m.sourceUrl)).filter(Boolean) as string[]
  );

  // Fetch cross-origin media-cdn.atlassian.com images in the service worker (uses host_permissions)
  const extraUrls = (collected.extraMediaUrls ?? []).filter((u) => {
    const uuid = extractMediaFileUuid(u);
    return !uuid || !existingUuids.has(uuid);
  });

  if (extraUrls.length > 0) {
    await updateLock({
      phase: 'fetching_images',
      statusMessage: `Fetching ${extraUrls.length} ticket image(s)...`,
    });

    const fetched = await Promise.all(
      extraUrls.map((url, idx) => fetchMediaUrlAsPayload(url, idx + 1, signal))
    );

    for (const item of fetched) {
      if (!item) continue;
      const { dataUrl: _omit, ...meta } = item;
      allPayloads.push(item);
      allMetas.push(meta);
    }
  }

  const fullContext: JiraTicketContext = {
    ...collected.context,
    images: allMetas,
  };

  imagePayloadCache.set(cacheKeyForContext(fullContext), allPayloads);
  await saveSessionContext(fullContext);

  return { context: fullContext, images: allPayloads };
}

/**
 * Waits until a tab finishes loading AND settles past initial about:blank / SSO redirects.
 */
async function waitForTabReady(
  tabId: number,
  signal: AbortSignal,
  timeoutMs = 20_000
): Promise<chrome.tabs.Tab> {
  const deadline = Date.now() + timeoutMs;
  let tab = await chrome.tabs.get(tabId);

  while (Date.now() < deadline) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    tab = await chrome.tabs.get(tabId);
    const url = tab.url ?? '';
    const settled =
      tab.status === 'complete' &&
      url.length > 0 &&
      url !== 'about:blank' &&
      !url.startsWith('chrome://');
    if (settled) {
      // Short pause to let immediate client-side auth redirects fire
      await sleep(500, signal);
      tab = await chrome.tabs.get(tabId);
      if (tab.status === 'complete') return tab;
    }
    await sleep(350, signal);
  }

  return tab;
}

let activeCopilotCheck: Promise<CopilotStatus> | null = null;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`TIMEOUT:${label}`)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function protectTabFromDiscard(tabId: number): void {
  try {
    void chrome.tabs.update(tabId, { autoDiscardable: false }).catch(() => {});
  } catch {
    // ignore if browser build does not support autoDiscardable
  }
}

async function pingCopilotWithTimeout(
  tabId: number,
  timeoutMs = 4000,
  signal?: AbortSignal
): Promise<CopilotPingResponse> {
  return await withTimeout(
    sendMessageToTabReliable<CopilotPingResponse>(
      tabId,
      'copilot-bridge.js',
      { type: 'COPILOT_PING' },
      signal
    ),
    timeoutMs,
    'COPILOT_PING'
  );
}

async function wakeOrReloadCopilotTab(
  tab: chrome.tabs.Tab,
  forceReload: boolean,
  signal: AbortSignal,
  timeoutMs = 15_000
): Promise<chrome.tabs.Tab> {
  if (tab.id === undefined) return tab;
  if (forceReload || tab.discarded || tab.status === 'unloaded') {
    try {
      await chrome.tabs.reload(tab.id);
    } catch {
      return tab;
    }
    return await waitForTabReady(tab.id, signal, timeoutMs);
  }
  if (tab.status === 'loading') {
    return await waitForTabReady(tab.id, signal, timeoutMs);
  }
  return tab;
}

async function ensureBackgroundCopilotTab(
  copilotUrl: string,
  signal: AbortSignal
): Promise<{ tabId: number; requiresLogin: boolean; error?: string }> {
  await updateLock({
    phase: 'opening_copilot',
    statusMessage: 'Opening Microsoft 365 Copilot in the background...',
  });

  const allTabs = await chrome.tabs.query({});
  let tab = allTabs.find((t) => isCopilotUrl(t.url) && t.id !== undefined);

  if (!tab) {
    tab = await chrome.tabs.create({ url: copilotUrl, active: false, pinned: true });
  } else if (tab.discarded || tab.status === 'unloaded') {
    await updateLock({
      phase: 'opening_copilot',
      statusMessage: 'Reloading unloaded Copilot tab in the background...',
    });
    tab = await wakeOrReloadCopilotTab(tab, true, signal, 20_000);
  }

  if (tab.id === undefined) {
    throw new Error('Could not open a background Microsoft 365 Copilot tab.');
  }

  const tabId = tab.id;
  protectTabFromDiscard(tabId);
  await updateLock({ copilotTabId: tabId });

  let settled = await waitForTabReady(tabId, signal);
  if (isLoginUrl(settled.url)) {
    setCopilotStatus({
      state: 'signed_out',
      message: 'Not signed in',
      tabId,
      url: settled.url ?? null,
      checkedAt: Date.now(),
    });
    return { tabId, requiresLogin: true };
  }

  if (!isCopilotUrl(settled.url)) {
    setCopilotStatus({
      state: 'signed_out',
      message: 'Redirected to sign-in or unexpected page',
      tabId,
      url: settled.url ?? null,
      checkedAt: Date.now(),
    });
    return {
      tabId,
      requiresLogin: true,
      error:
        'The background Copilot tab redirected to a sign-in or unexpected page. Open the Copilot tab to finish signing in, then try again.',
    };
  }

  try {
    let ping: CopilotPingResponse;
    try {
      ping = await pingCopilotWithTimeout(tabId, 5000, signal);
    } catch (pingErr) {
      if (pingErr instanceof Error && pingErr.message === 'TIMEOUT:COPILOT_PING') {
        await updateLock({
          phase: 'opening_copilot',
          statusMessage: 'Waking sleeping Copilot tab in the background...',
        });
        settled = await wakeOrReloadCopilotTab(settled, true, signal, 20_000);
        ping = await pingCopilotWithTimeout(tabId, 5000, signal);
      } else {
        throw pingErr;
      }
    }
    if (ping?.isLoginPage) {
      setCopilotStatus({
        state: 'signed_out',
        message: 'Not signed in',
        tabId,
        url: settled.url ?? null,
        checkedAt: Date.now(),
      });
      return { tabId, requiresLogin: true };
    }
    const host = formatHost(settled.url ?? null);
    setCopilotStatus({
      state: ping?.ready ? 'connected' : 'loading',
      message: ping?.ready
        ? host
          ? `Signed in (${host})`
          : 'Signed in & ready'
        : 'Initializing Copilot...',
      tabId,
      url: settled.url ?? null,
      checkedAt: Date.now(),
    });
    return { tabId, requiresLogin: false };
  } catch (err) {
    if (err instanceof Error && err.message === 'LOGIN_REQUIRED') {
      setCopilotStatus({
        state: 'signed_out',
        message: 'Not signed in',
        tabId,
        url: settled.url ?? null,
        checkedAt: Date.now(),
      });
      return { tabId, requiresLogin: true };
    }
    setCopilotStatus({
      state: 'error',
      message: 'Could not connect to Copilot tab',
      tabId,
      url: settled.url ?? null,
      checkedAt: Date.now(),
    });
    return {
      tabId,
      requiresLogin: true,
      error:
        'Could not connect to the Microsoft 365 Copilot tab yet. Click "Open Copilot Tab" below to make sure it is loaded and signed in, then try again.',
    };
  }
}

async function handleExtractContext(): Promise<unknown> {
  const tabOrErr = await getActiveJiraTab();
  if ('ok' in tabOrErr && !tabOrErr.ok) return tabOrErr;
  const tab = tabOrErr as chrome.tabs.Tab;

  const lockRes = await acquireLock(
    'extract-context',
    'extracting_context',
    'Capturing Jira ticket context...'
  );
  if (!lockRes.ok) return lockRes;

  try {
    const { context, images } = await performExtractContext(tab.id!, lockRes.signal);
    const status = `Captured ${context.issueKey ?? 'ticket'} (${images.length} image${images.length === 1 ? '' : 's'}).`;
    await releaseLock('completed', status, null, { context });
    return { ok: true, context, imagesCount: images.length };
  } catch (err: unknown) {
    const aborted = err instanceof DOMException && err.name === 'AbortError';
    const message = err instanceof Error ? err.message : String(err);
    await releaseLock(
      aborted ? 'cancelled' : 'error',
      aborted ? 'Cancelled.' : 'Failed to capture ticket context.',
      aborted ? null : message
    );
    return { ok: false, code: aborted ? 'ABORTED' : 'ERROR', error: message };
  }
}

/**
 * Submits prompt + images to Copilot, then polls synchronously from the
 * unthrottled MV3 service worker every 600ms so hidden/pinned background tabs
 * never stall waiting for throttled page timers.
 */
async function askCopilotFromServiceWorker(
  tabId: number,
  jobId: string,
  prompt: string,
  images: TicketImagePayload[],
  contextFile: ContextFileAttachment | undefined,
  startNewChat: boolean,
  expectJson: boolean,
  signal: AbortSignal
): Promise<CopilotAskResponse> {
  await ensureLogsLoaded();
  addLog('sw', 'info', 'COPILOT_SUBMIT_START', {
    tabId,
    jobId,
    promptLen: prompt.length,
    imagesCount: images.length,
    contextFileBytes: contextFile?.content.length ?? 0,
    startNewChat,
  });

  const submitRes = await sendMessageToTabReliable<CopilotSubmitResponse>(
    tabId,
    'copilot-bridge.js',
    {
      type: 'COPILOT_SUBMIT',
      jobId,
      prompt,
      images,
      contextFile,
      startNewChat,
    },
    signal
  );

  addLog('copilot', submitRes?.ok ? 'info' : 'error', 'COPILOT_SUBMIT_RESULT', {
    ok: submitRes?.ok,
    imagesAttached: submitRes?.imagesAttached,
    contextFileAttached: submitRes?.contextFileAttached,
    requiresLogin: submitRes?.requiresLogin,
    cancelled: submitRes?.cancelled,
    error: submitRes?.error,
  });

  if (!submitRes || !submitRes.ok) {
    return {
      ok: false,
      cancelled: submitRes?.cancelled,
      requiresLogin: submitRes?.requiresLogin,
      error: submitRes?.error || 'Failed to submit prompt to Microsoft 365 Copilot.',
    };
  }

  const startTime = Date.now();
  const deadline = startTime + 120_000;
  let lastObservedText = '';
  let lastChangeAt = Date.now();
  let sawNewContent = false;
  let everSawStreaming = false;
  let stablePolls = 0;
  let lastLoggedSignature = '';
  let lastPeriodicLogAt = 0;
  let pollCount = 0;

  while (Date.now() < deadline) {
    if (signal.aborted) {
      addLog('sw', 'warn', 'COPILOT_POLL_ABORTED', { pollCount, elapsedMs: Date.now() - startTime });
      return { ok: false, cancelled: true, error: 'Cancelled by user.' };
    }

    await sleep(600, signal);
    pollCount++;

    let poll: CopilotPollResponse;
    try {
      poll = await new Promise<CopilotPollResponse>((resolve, reject) => {
        const timer = setTimeout(() => {
          cleanup();
          reject(new Error('COPILOT_POLL_IPC_TIMEOUT'));
        }, 4000);
        const onAbort = () => {
          cleanup();
          reject(new DOMException('Aborted', 'AbortError'));
        };
        const cleanup = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
        };
        signal.addEventListener('abort', onAbort, { once: true });
        chrome.tabs
          .sendMessage(tabId, { type: 'COPILOT_POLL', jobId })
          .then((res) => {
            cleanup();
            resolve(res as CopilotPollResponse);
          })
          .catch((err) => {
            cleanup();
            reject(err);
          });
      });
    } catch (err) {
      if (signal.aborted) {
        addLog('sw', 'warn', 'COPILOT_POLL_ABORTED', {
          pollCount,
          elapsedMs: Date.now() - startTime,
        });
        return { ok: false, cancelled: true, error: 'Cancelled by user.' };
      }
      addLog('copilot', 'warn', 'COPILOT_POLL_ERROR', {
        pollCount,
        error: err instanceof Error ? err.message : String(err),
      });
      continue;
    }

    if (!poll || !poll.ok) {
      addLog('copilot', 'warn', 'COPILOT_POLL_NOT_OK', { pollCount, error: poll?.error });
      continue;
    }

    const elapsedMs = Date.now() - startTime;
    const signature = `${poll.streaming}|${poll.hasNewContent}|${poll.hasCompletionBar}|${poll.latestText.length}|${poll.diagnostics?.feedbackCount ?? -1}|${poll.diagnostics?.messageCount ?? -1}|${poll.diagnostics?.matchedStopMeta ?? ''}`;
    const shouldPeriodicLog = elapsedMs - lastPeriodicLogAt >= 5000;

    if (pollCount === 1 || signature !== lastLoggedSignature || shouldPeriodicLog) {
      lastLoggedSignature = signature;
      if (shouldPeriodicLog) lastPeriodicLogAt = elapsedMs;
      addLog('copilot', 'debug', 'COPILOT_POLL_STATE', {
        pollCount,
        elapsedMs,
        streaming: poll.streaming,
        hasNewContent: poll.hasNewContent,
        hasCompletionBar: poll.hasCompletionBar,
        latestLen: poll.latestText.length,
        latestPreview: poll.latestText.slice(0, 120),
        diagnostics: poll.diagnostics,
      });
    }

    if (poll.isLoginPage) {
      addLog('copilot', 'warn', 'COPILOT_LOGIN_PAGE_DETECTED', { pollCount, elapsedMs });
      return {
        ok: false,
        requiresLogin: true,
        error: 'Microsoft 365 Copilot requires sign-in. Open the Copilot tab to sign in and try again.',
      };
    }

    if (poll.streaming) everSawStreaming = true;

    if (poll.hasNewContent && poll.latestText) {
      sawNewContent = true;
      if (poll.latestText !== lastObservedText) {
        lastObservedText = poll.latestText;
        lastChangeAt = Date.now();
        stablePolls = 0;
      } else {
        stablePolls++;
      }
    }

    // Real DOM completion signal: post-response feedback action bar mounted on the
    // new turn, Stop/spinner is gone, AND content has stabilized. When expecting JSON
    // (AI email templates), also wait for a balanced `{ ... }` object (or 10s quiet)
    // so mid-stream snippets like `json ``` { "resol ``` ` are never captured early.
    const jsonReady =
      !expectJson ||
      (hasCompleteJsonObject(lastObservedText) && stablePolls >= 1) ||
      Date.now() - lastChangeAt >= 10_000;
    const textStable =
      stablePolls >= 1 && (lastObservedText.length >= 40 || stablePolls >= 2);

    if (
      sawNewContent &&
      poll.hasCompletionBar &&
      !poll.streaming &&
      lastObservedText.length > 0 &&
      (expectJson ? jsonReady : textStable)
    ) {
      addLog('sw', 'info', 'COPILOT_DONE_COMPLETION_BAR', {
        pollCount,
        elapsedMs,
        responseLen: lastObservedText.length,
      });
      return {
        ok: true,
        responseText: lastObservedText,
        imagesAttached: submitRes.imagesAttached ?? images.length,
      };
    }

    // Safety fallback only if Copilot changes its feedback button DOM in the future:
    // require streaming to have been observed, then stopped, and text unchanged for 6s.
    if (
      sawNewContent &&
      everSawStreaming &&
      !poll.streaming &&
      lastObservedText.length > 0 &&
      Date.now() - lastChangeAt >= 6000
    ) {
      addLog('sw', 'info', 'COPILOT_DONE_STREAM_FALLBACK', {
        pollCount,
        elapsedMs,
        responseLen: lastObservedText.length,
      });
      return {
        ok: true,
        responseText: lastObservedText,
        imagesAttached: submitRes.imagesAttached ?? images.length,
      };
    }

    if (!sawNewContent && !everSawStreaming && elapsedMs >= 35_000) {
      addLog('sw', 'error', 'COPILOT_FAIL_FAST_35S', { pollCount, elapsedMs, diagnostics: poll.diagnostics });
      return {
        ok: false,
        error:
          'Copilot did not start responding within 35s. Open the pinned Copilot tab to check if the message was sent.',
      };
    }
  }

  if (lastObservedText.length > 0) {
    addLog('sw', 'warn', 'COPILOT_DONE_TIMEOUT_WITH_TEXT', {
      pollCount,
      responseLen: lastObservedText.length,
    });
    return {
      ok: true,
      responseText: lastObservedText,
      imagesAttached: submitRes.imagesAttached ?? images.length,
    };
  }

  addLog('sw', 'error', 'COPILOT_TIMEOUT_EMPTY', { pollCount });
  return {
    ok: false,
    error: 'Timed out waiting for a response from Microsoft 365 Copilot.',
  };
}

const REPORT_IMAGE_MAX_DIM = 1280;
const REPORT_IMAGE_QUALITY = 0.72;

async function compressImageBlobInWorker(
  blob: Blob,
  mimeType: string
): Promise<{ dataUrl: string; ext: string; size: number }> {
  const lowerMime = (mimeType || blob.type || 'image/jpeg').toLowerCase();

  // Preserve SVG and small GIFs directly without canvas re-encoding
  if (lowerMime.includes('svg')) {
    const buffer = await blob.arrayBuffer();
    return {
      dataUrl: `data:${lowerMime};base64,${arrayBufferToBase64(buffer)}`,
      ext: 'svg',
      size: buffer.byteLength,
    };
  }
  if (lowerMime.includes('gif') && blob.size <= 512 * 1024) {
    const buffer = await blob.arrayBuffer();
    return {
      dataUrl: `data:${lowerMime};base64,${arrayBufferToBase64(buffer)}`,
      ext: 'gif',
      size: buffer.byteLength,
    };
  }

  try {
    if (typeof createImageBitmap === 'function' && typeof OffscreenCanvas !== 'undefined') {
      const bitmap = await createImageBitmap(blob);
      const maxEdge = Math.max(bitmap.width, bitmap.height, 1);
      const scale = Math.min(1, REPORT_IMAGE_MAX_DIM / maxEdge);
      const w = Math.max(1, Math.round(bitmap.width * scale));
      const h = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(bitmap, 0, 0, w, h);
        bitmap.close();
        const compressedBlob = await canvas.convertToBlob({
          type: 'image/jpeg',
          quality: REPORT_IMAGE_QUALITY,
        });
        const buffer = await compressedBlob.arrayBuffer();
        return {
          dataUrl: `data:image/jpeg;base64,${arrayBufferToBase64(buffer)}`,
          ext: 'jpg',
          size: buffer.byteLength,
        };
      }
      bitmap.close();
    }
  } catch {
    // Fallback to raw image bytes if OffscreenCanvas or decode fails
  }

  const rawBuffer = await blob.arrayBuffer();
  const fallbackExt = lowerMime.split('/')[1]?.split(';')[0] || 'png';
  return {
    dataUrl: `data:${lowerMime};base64,${arrayBufferToBase64(rawBuffer)}`,
    ext: fallbackExt,
    size: rawBuffer.byteLength,
  };
}

async function fetchAndCompressReportImages(
  tasks: MyTicketImageTask[],
  signal: AbortSignal
): Promise<{
  exportedImages: ExportedImageFile[];
  pathsByIssue: Map<string, string[]>;
  firstError: string | null;
}> {
  const exportedImages: ExportedImageFile[] = [];
  const pathsByIssue = new Map<string, string[]>();
  let firstError: string | null = null;
  let completed = 0;

  if (tasks.length === 0) {
    return { exportedImages, pathsByIssue, firstError };
  }

  const CONCURRENCY = 8;
  let nextIndex = 0;
  let lastProgressAt = 0;
  const workerCount = Math.min(CONCURRENCY, tasks.length);

  const runners = Array.from({ length: workerCount }, async () => {
    while (nextIndex < tasks.length && !signal.aborted) {
      const task = tasks[nextIndex++];
      try {
        const res = await fetch(task.url, {
          credentials: 'include',
          redirect: 'follow',
          signal,
        });
        if (!res.ok) {
          if (!firstError) firstError = `${task.issueKey}: HTTP ${res.status}`;
        } else {
          const blob = await res.blob();
          if (blob.size > 0) {
            const contentType = res.headers.get('content-type') || task.mimeType;
            const compressed = await compressImageBlobInWorker(blob, contentType);
            const finalPath = task.path.replace(/\.[^.]+$/, `.${compressed.ext}`);
            exportedImages.push({
              path: finalPath,
              dataUrl: compressed.dataUrl,
              size: compressed.size,
            });
            const list = pathsByIssue.get(task.issueKey) ?? [];
            list.push(finalPath);
            pathsByIssue.set(task.issueKey, list);
          }
        }
      } catch (err) {
        if (!firstError) {
          firstError = `${task.issueKey}: ${err instanceof Error ? err.message : String(err)}`;
        }
      } finally {
        completed++;
        const now = Date.now();
        if (
          tasks.length > 6 &&
          !signal.aborted &&
          (completed === tasks.length || now - lastProgressAt >= 400)
        ) {
          lastProgressAt = now;
          await updateLock({
            phase: 'fetching_images',
            statusMessage: `Compressing report images (${completed}/${tasks.length})...`,
          });
        }
      }
    }
  });

  await Promise.all(runners);

  for (const list of pathsByIssue.values()) {
    list.sort();
  }
  return { exportedImages, pathsByIssue, firstError };
}

async function handleRunPreset(
  message: Extract<PanelToBackgroundMessage, { type: 'RUN_PRESET' }>
): Promise<unknown> {
  const tabOrErr = await getActiveJiraTab();
  if ('ok' in tabOrErr && !tabOrErr.ok) return tabOrErr;
  const tab = tabOrErr as chrome.tabs.Tab;

  const isMyTickets = message.presetId === 'my-tickets';
  const isEmailTemplate = message.presetId === 'fill-template-email';
  const isInternalNote = message.presetId === 'internal-note';
  const selectedTemplate = isEmailTemplate
    ? getEmailTemplate(message.templateId)
    : null;
  const myTicketsTimeframe = message.timeframe ?? '30d';
  const tabIssueKey = extractJiraIssueKey(tab.url ?? '');
  const scopeKey = isMyTickets
    ? `my-tickets:${myTicketsTimeframe}`
    : `ticket:${tabIssueKey ?? tab.url ?? ''}`;

  // Always reload persisted chat session in case the MV3 service worker restarted
  const activeSession = await loadAndVerifyChatSession();
  const rotateChat = shouldRotateChat(activeSession);
  const isFollowUp =
    !rotateChat &&
    activeSession.turnCount > 0 &&
    activeSession.sentScopes.includes(scopeKey);

  await ensureLogsLoaded();
  addLog('sw', 'info', 'RUN_PRESET_START', {
    presetId: message.presetId,
    templateId: message.templateId,
    includeProbing: message.includeProbing,
    scopeKey,
    rotateChat,
    isFollowUp,
    turnCount: activeSession.turnCount,
    sentScopes: activeSession.sentScopes,
  });

  const lockRes = await acquireLock(
    message.presetId,
    isEmailTemplate && selectedTemplate && !selectedTemplate.requiresCopilot
      ? 'extracting_context'
      : isFollowUp
        ? 'opening_copilot'
        : 'extracting_context',
    isEmailTemplate && selectedTemplate && !selectedTemplate.requiresCopilot
      ? `Loading reporter & filling "${selectedTemplate.name}"...`
      : isFollowUp
        ? 'Preparing follow-up using existing chat context...'
        : isMyTickets
          ? 'Fetching your Jira cases, history & compressing images...'
          : 'Reading ticket context & images...'
  );
  if (!lockRes.ok) return lockRes;

  try {
    const settings = await getSettings();

    // --- Static Email Templates (no Copilot needed — fast lightweight meta + instant prefill) ---
    if (isEmailTemplate && selectedTemplate && !selectedTemplate.requiresCopilot) {
      const context = await performExtractMeta(tab.id!, lockRes.signal);
      const recipient = context.replyRecipient ?? context.reporter;
      const rendered = renderEmailTemplate(selectedTemplate.id, {
        reporterName:
          recipient?.displayName ||
          recipient?.emailAddress ||
          'Customer',
        currentUser: context.currentUser?.displayName || '',
        issueSummary: context.issueSummary || context.domFallback?.summary || '',
      });

      await updateLock({
        phase: 'filling_page',
        statusMessage: 'Selecting Reply to customer & filling template...',
      });

      const fillRes = await sendMessageToTabReliable<JiraFillCustomerReplyResponse>(
        tab.id!,
        'jira-bridge.js',
        {
          type: 'JIRA_FILL_CUSTOMER_REPLY',
          html: rendered.html,
          plainText: rendered.plainText,
          greetingPrefix: rendered.greetingPrefix,
          bodyAfterMentionHtml: rendered.bodyAfterMentionHtml,
          bodyAfterMentionPlain: rendered.bodyAfterMentionPlain,
          reporter: recipient,
        },
        lockRes.signal
      );

      addLog('jira', fillRes?.ok ? 'info' : 'error', 'JIRA_STATIC_FILL_RESULT', fillRes);

      const result: JobResult = {
        jobId: lockRes.jobId,
        feature: message.presetId,
        promptSent: `[Template: ${selectedTemplate.name}]`,
        imagesSentCount: 0,
        responseText: rendered.markdown,
        completedAt: Date.now(),
      };

      await saveSessionLastResult(result);
      const fillNote = fillRes?.ok
        ? fillRes.mentionInserted
          ? `Prefilled "${selectedTemplate.name}" & tagged customer.`
          : `Prefilled "${selectedTemplate.name}" in Reply to customer.`
        : `Draft ready (could not auto-fill: ${fillRes?.error ?? 'editor not found'}).`;
      await releaseLock('completed', fillNote, null, { lastResult: result });
      return { ok: true, result };
    }

    // --- Local Mine Report Export (no Copilot needed — zero truncation .md download) ---
    if (isMyTickets) {
      const myTicketsRes = await sendMessageToTabReliable<
        JiraCollectMyTicketsResponse | { ok: false; error: string }
      >(
        tab.id!,
        'jira-bridge.js',
        { type: 'JIRA_COLLECT_MY_TICKETS', maxTickets: 1000, timeframe: myTicketsTimeframe },
        lockRes.signal
      );

      if (!myTicketsRes || !('ok' in myTicketsRes) || !myTicketsRes.ok) {
        throw new Error(
          myTicketsRes && 'error' in myTicketsRes
            ? myTicketsRes.error
            : 'Failed to fetch your Jira activity.'
        );
      }

      const mt = myTicketsRes.myTickets;
      const imageTasks = myTicketsRes.imageTasks ?? [];
      if (imageTasks.length > 0) {
        await updateLock({
          phase: 'fetching_images',
          statusMessage: `Compressing ${imageTasks.length} report image(s)...`,
        });
      }
      const { exportedImages, pathsByIssue, firstError: firstImageError } =
        await fetchAndCompressReportImages(imageTasks, lockRes.signal);

      // Attach final image paths and count BEFORE generating the Markdown report
      for (const ticket of mt.tickets) {
        const paths = pathsByIssue.get(ticket.key);
        if (paths && paths.length > 0) {
          ticket.imagePaths = paths;
        }
      }
      if (mt.stats) {
        mt.stats.imagesCount = exportedImages.length;
      }

      const fullMarkdown = buildPromptForMyTickets(
        mt,
        { ...settings, maxContextChars: Number.POSITIVE_INFINITY },
        message.customQuestion
      );
      const dateStamp = new Date().toISOString().slice(0, 10);
      const mdFilename = `jira-my-report-${myTicketsTimeframe}-${dateStamp}.md`;
      const zipFilename = `jira-my-report-${myTicketsTimeframe}-${dateStamp}.zip`;
      const outputFilename = exportedImages.length > 0 ? zipFilename : mdFilename;

      const totalImageBytes = exportedImages.reduce((sum, img) => sum + img.size, 0);
      const s = mt.stats;
      const escalatedTargets = s
        ? Object.entries(s.escalatedToBreakdown)
            .sort((a, b) => b[1] - a[1])
            .map(([name, count]) => `${name} (${count})`)
            .join(', ')
        : '';

      const summaryMd = [
        `### Report Data Exported`,
        `- **File:** \`${outputFilename}\` (${((fullMarkdown.length + totalImageBytes) / 1024).toFixed(1)} KB, **0 truncation**)`,
        `- **Timeframe:** ${myTicketsTimeframe === 'all' ? 'All time' : `Last ${myTicketsTimeframe.replace('d', '')} days`}`,
        `- **Total Cases in Period:** ${mt.tickets.length}`,
        ...(s
          ? [
              `- **Open — Assigned to Me:** ${s.openAssignedToMe}`,
              `- **Resolved / Closed — Assigned to Me:** ${s.resolvedAssignedToMe}`,
              `- **Escalated / Reassigned Away:** ${s.escalatedOrReassignedCount}${escalatedTargets ? ` (${escalatedTargets})` : ''}`,
              `- **Other Contributed (Not Assigned to Me):** ${s.contributedOtherCount}`,
              `- **My Comments (in period):** ${s.myCommentsCount}`,
              `- **My Status Transitions (in period):** ${s.myTransitionsCount}`,
              ...(s.myWorklogMinutes > 0
                ? [
                    `- **My Time Logged (in period):** ${s.myWorklogMinutes} min (${(s.myWorklogMinutes / 60).toFixed(1)}h)`,
                  ]
                : []),
              `- **Compressed Images Bundled:** ${s.imagesCount}${imageTasks.length > s.imagesCount ? ` (of ${imageTasks.length})` : ''}`,
              ...(s.slaSummary && Object.keys(s.slaSummary).length > 0
                ? Object.entries(s.slaSummary)
                    .sort((a, b) => a[0].localeCompare(b[0]))
                    .map(([name, m]) => {
                      const completed = m.met + m.breached;
                      const pct =
                        completed > 0
                          ? ` (${((m.met / completed) * 100).toFixed(1)}% met)`
                          : '';
                      return `- **SLA — ${name}:** ${m.met} met, ${m.breached} breached${m.ongoingBreached > 0 ? `, ${m.ongoingBreached} ongoing breached` : ''}${pct}`;
                    })
                : []),
            ]
          : []),
        '',
        exportedImages.length > 0
          ? `Downloaded \`${zipFilename}\` containing \`${mdFilename}\` + **${exportedImages.length}** compressed screenshot(s) under \`images/\`.`
          : `Downloaded \`${mdFilename}\` containing your complete prompt and all untruncated Jira case history.`,
      ].join('\n');

      const result: JobResult = {
        jobId: lockRes.jobId,
        feature: message.presetId,
        promptSent: `[Exported ${outputFilename}]`,
        imagesSentCount: exportedImages.length,
        responseText: summaryMd,
        completedAt: Date.now(),
      };

      addLog('sw', 'info', 'MY_TICKETS_EXPORTED', {
        filename: outputFilename,
        timeframe: myTicketsTimeframe,
        ticketCount: mt.tickets.length,
        imageTasksCount: imageTasks.length,
        imagesCount: exportedImages.length,
        firstImageError,
        mdBytes: fullMarkdown.length,
        imageBytes: totalImageBytes,
        jqlUsed: mt.jqlUsed,
      });

      await saveSessionLastResult(result);
      await releaseLock(
        'completed',
        exportedImages.length > 0
          ? `Exported ${mt.tickets.length} case(s) + ${exportedImages.length} image(s) to ${zipFilename}.`
          : `Exported ${mt.tickets.length} case(s) to ${mdFilename}.`,
        null,
        { lastResult: result }
      );
      return {
        ok: true,
        result,
        downloadBundle: {
          zipFilename,
          mdFilename,
          mdContent: fullMarkdown,
          images: exportedImages,
        },
      };
    }

    let prompt: string;
    let images: TicketImagePayload[] = [];
    let contextFile: ContextFileAttachment | undefined;
    let emailContext: JiraTicketContext | null = null;

    const buildTicketContextFile = (ctx: JiraTicketContext): ContextFileAttachment | undefined => {
      const fullText = formatTicketContextForPrompt(ctx, {
        includeRawHttp: settings.includeRawHttp,
        maxChars: FULL_CONTEXT_MAX_CHARS,
      });
      if (fullText.length > INLINE_CONTEXT_LIMIT) {
        return {
          filename: `jira-context-${ctx.issueKey ?? 'ticket'}-${Date.now().toString(36).slice(-4)}.txt`,
          content: fullText,
          mimeType: 'text/plain',
        };
      }
      return undefined;
    };

    if (isInternalNote) {
      if (isFollowUp) {
        prompt = buildInternalNotePrompt(null, settings, true, message.customQuestion);
      } else {
        const extracted = await performExtractContext(tab.id!, lockRes.signal);
        images = extracted.images;
        contextFile = buildTicketContextFile(extracted.context);
        prompt = buildInternalNotePrompt(
          extracted.context,
          settings,
          false,
          message.customQuestion,
          contextFile?.filename
        );
      }
    } else if (isEmailTemplate && selectedTemplate) {
      // Dynamic AI Email Template: use lightweight meta on follow-up turns, full context + images on first turn
      if (isFollowUp) {
        emailContext = await performExtractMeta(tab.id!, lockRes.signal);
      } else {
        const extracted = await performExtractContext(tab.id!, lockRes.signal);
        emailContext = extracted.context;
        images = extracted.images;
        contextFile = buildTicketContextFile(extracted.context);
      }
      prompt = buildEmailTemplatePrompt(
        selectedTemplate.id,
        emailContext,
        settings,
        isFollowUp,
        {
          includeProbing: message.includeProbing,
          attachedContextFilename: contextFile?.filename,
          customPrompt: message.customQuestion,
        }
      );
    } else if (isFollowUp) {
      // Consecutive question on the exact same ticket/scope in the same Copilot chat:
      // skip redundant Jira fetching and image re-uploads.
      prompt = buildFollowUpPrompt(
        message.presetId,
        settings,
        message.customQuestion,
        tabIssueKey ?? 'this ticket'
      );
    } else {
      // First turn for this ticket (or after rotating to a new chat):
      // capture fresh paginated Jira ticket context + all images automatically.
      const extracted = await performExtractContext(tab.id!, lockRes.signal);
      images = extracted.images;
      contextFile = buildTicketContextFile(extracted.context);
      prompt = buildPromptForPreset(
        message.presetId,
        extracted.context,
        settings,
        message.customQuestion,
        contextFile?.filename
      );
    }

    const copilot = await ensureBackgroundCopilotTab(settings.copilotUrl, lockRes.signal);

    if (copilot.requiresLogin) {
      const errorMsg =
        copilot.error ??
        'Microsoft 365 Copilot requires sign-in. Click "Open Copilot Tab" below to sign in, then try again.';
      await releaseLock('error', 'Sign-in required in Copilot tab.', errorMsg, {
        copilotTabId: copilot.tabId,
        requiresCopilotLogin: true,
      });
      return { ok: false, code: 'LOGIN_REQUIRED', error: errorMsg };
    }

    await updateLock({
      phase: images.length > 0 || contextFile ? 'uploading_images' : 'sending_prompt',
      statusMessage: rotateChat
        ? 'Starting fresh Copilot chat for better speed...'
        : isFollowUp
          ? 'Sending follow-up to Copilot (reusing chat context)...'
          : contextFile
            ? images.length > 0
              ? `Sending ${images.length} image${images.length === 1 ? '' : 's'} + full context file to Copilot...`
              : 'Sending full context file to Copilot...'
            : images.length > 0
              ? `Sending ticket + ${images.length} image${images.length === 1 ? '' : 's'} to Copilot...`
              : 'Sending context to Copilot...',
      copilotTabId: copilot.tabId,
    });

    const awaitingTimer = setTimeout(() => {
      if (currentLock.isLocked && currentLock.activeJobId === lockRes.jobId) {
        void updateLock({
          phase: 'awaiting_copilot',
          statusMessage: contextFile
            ? images.length > 0
              ? `Waiting for Copilot (${images.length} image${images.length === 1 ? '' : 's'} + context file attached)...`
              : 'Waiting for Copilot (full context file attached)...'
            : images.length > 0
              ? `Waiting for Copilot (${images.length} image${images.length === 1 ? '' : 's'} attached)...`
              : 'Waiting for Copilot response...',
        });
      }
    }, 1500);

    const requestStart = Date.now();
    let askRes: CopilotAskResponse;
    try {
      askRes = await askCopilotFromServiceWorker(
        copilot.tabId,
        lockRes.jobId,
        prompt,
        images,
        contextFile,
        rotateChat,
        Boolean(
          isEmailTemplate &&
            selectedTemplate?.requiresCopilot &&
            selectedTemplate.dynamicFields.length > 0
        ),
        lockRes.signal
      );
    } finally {
      clearTimeout(awaitingTimer);
    }

    const latencyMs = Date.now() - requestStart;

    if (!askRes || !askRes.ok) {
      if (askRes?.cancelled || lockRes.signal.aborted) {
        await releaseLock('cancelled', 'Cancelled by user.');
        return { ok: false, code: 'ABORTED', error: 'Cancelled by user.' };
      }
      if (askRes?.requiresLogin) {
        await releaseLock(
          'error',
          'Sign-in required in Copilot tab.',
          askRes.error ?? 'Microsoft 365 Copilot requires sign-in.',
          { copilotTabId: copilot.tabId, requiresCopilotLogin: true }
        );
        return { ok: false, code: 'LOGIN_REQUIRED', error: askRes.error ?? 'Login required.' };
      }
      chatSession.lastFailed = true;
      await saveSessionChat(chatSession);
      throw new Error(askRes?.error || 'Copilot did not return a response.');
    }

    // Persist single-chat reuse state so all sent scopes survive switches & MV3 worker sleep
    const nextScopes = rotateChat
      ? [scopeKey]
      : activeSession.sentScopes.includes(scopeKey)
        ? activeSession.sentScopes
        : [...activeSession.sentScopes, scopeKey];
    chatSession = {
      turnCount: rotateChat ? 1 : activeSession.turnCount + 1,
      lastLatencyMs: latencyMs,
      lastFailed: false,
      sentScopes: nextScopes,
      copilotTabId: copilot.tabId,
    };
    await saveSessionChat(chatSession);
    setCopilotStatus({
      ...currentCopilotStatus,
      state: 'connected',
      tabId: copilot.tabId,
      chatTurnCount: chatSession.turnCount,
      checkedAt: Date.now(),
    });

    let responseText = cleanCopilotResponseText(askRes.responseText ?? '');
    let parsedEmailFields: Record<string, string> | undefined;
    let fillReport: { filled: string[]; missing: string[] } | undefined;
    let emailStatusNote: string | null = null;

    if (isEmailTemplate && selectedTemplate && emailContext) {
      const isCustomEmail = selectedTemplate.id === 'custom-email';
      const candidateRecipients: JiraUserInfo[] = [
        emailContext.replyRecipient,
        emailContext.reporter,
        ...(emailContext.participants ?? []),
      ].filter((u): u is JiraUserInfo => Boolean(u));
      const customExtracted = isCustomEmail
        ? extractRecipientOverride(responseText)
        : undefined;
      const expectedKeys = isCustomEmail
        ? ['body']
        : getActiveDynamicFields(selectedTemplate.id, {
            includeProbing: message.includeProbing,
          }).map((f) => f.key);
      const dynamicValues = isCustomEmail
        ? { body: customExtracted?.body ?? responseText }
        : (parseStructuredEmailResponse(responseText, expectedKeys) ?? {});

      addLog('sw', 'info', 'EMAIL_TEMPLATE_PARSED', {
        templateId: selectedTemplate.id,
        expectedKeys,
        parsedKeys: Object.keys(dynamicValues),
        recipientOverride: customExtracted?.recipientQuery,
        rawResponsePreview: responseText.slice(0, 260),
      });

      const issueKeyForLink = emailContext.issueKey ?? tabIssueKey ?? undefined;
      const ticketUrlForLink = (() => {
        const rawUrl = emailContext.pageUrl || tab.url || '';
        if (issueKeyForLink && rawUrl) {
          try {
            return `${new URL(rawUrl).origin}/browse/${issueKeyForLink}`;
          } catch {
            return rawUrl;
          }
        }
        return rawUrl || undefined;
      })();

      const recipient = isCustomEmail
        ? (resolveTargetRecipientFromOverride(
            customExtracted?.recipientQuery,
            candidateRecipients
          ) ??
            resolveRequestedRecipientFromPrompt(
              message.customQuestion,
              candidateRecipients
            ) ??
            emailContext.replyRecipient ??
            emailContext.reporter)
        : (emailContext.replyRecipient ?? emailContext.reporter);
      const rendered = renderEmailTemplate(
        selectedTemplate.id,
        {
          reporterName:
            recipient?.displayName ||
            recipient?.emailAddress ||
            'Customer',
          currentUser: emailContext.currentUser?.displayName || '',
          issueSummary:
            emailContext.issueSummary || emailContext.domFallback?.summary || '',
          issueKey: issueKeyForLink,
          ticketUrl: ticketUrlForLink,
        },
        dynamicValues,
        { includeProbing: message.includeProbing, routingTeam: message.routingTeam }
      );

      responseText = rendered.markdown;
      if (rendered.teamsAnnouncement) {
        parsedEmailFields = {
          'Teams Announcement': rendered.teamsAnnouncement,
          'Customer Email': rendered.markdown,
        };
      }

      await updateLock({
        phase: 'filling_page',
        statusMessage: 'Selecting Reply to customer & filling template...',
      });

      const fillRes = await sendMessageToTabReliable<JiraFillCustomerReplyResponse>(
        tab.id!,
        'jira-bridge.js',
        {
          type: 'JIRA_FILL_CUSTOMER_REPLY',
          html: rendered.html,
          plainText: rendered.plainText,
          greetingPrefix: rendered.greetingPrefix,
          bodyAfterMentionHtml: rendered.bodyAfterMentionHtml,
          bodyAfterMentionPlain: rendered.bodyAfterMentionPlain,
          reporter: recipient,
        },
        lockRes.signal
      );

      addLog('jira', fillRes?.ok ? 'info' : 'error', 'JIRA_AI_FILL_RESULT', fillRes);

      emailStatusNote = fillRes?.ok
        ? fillRes.mentionInserted
          ? `Drafted & prefilled "${selectedTemplate.name}" (customer tagged).`
          : `Drafted & prefilled "${selectedTemplate.name}" in Reply to customer.`
        : `Draft ready (could not auto-fill: ${fillRes?.error ?? 'editor not found'}).`;
    } else if (isInternalNote) {
      const noteHtml = markdownToProseMirrorHtml(responseText);
      await updateLock({
        phase: 'filling_page',
        statusMessage: 'Selecting Add internal note & prefilling...',
      });

      const fillRes = await sendMessageToTabReliable<JiraFillCustomerReplyResponse>(
        tab.id!,
        'jira-bridge.js',
        {
          type: 'JIRA_FILL_CUSTOMER_REPLY',
          html: noteHtml,
          plainText: responseText,
          greetingPrefix: '',
          bodyAfterMentionHtml: '',
          bodyAfterMentionPlain: '',
          tabIndex: 0,
          includeMention: false,
        },
        lockRes.signal
      );

      addLog('jira', fillRes?.ok ? 'info' : 'error', 'JIRA_INTERNAL_NOTE_FILL_RESULT', fillRes);
      emailStatusNote = fillRes?.ok
        ? 'Drafted & prefilled internal note on Jira.'
        : `Note ready (could not auto-fill: ${fillRes?.error ?? 'editor not found'}).`;
    }

    const result: JobResult = {
      jobId: lockRes.jobId,
      feature: message.presetId,
      promptSent: prompt,
      imagesSentCount: askRes.imagesAttached ?? images.length,
      responseText,
      parsedEmailFields,
      fillReport,
      completedAt: Date.now(),
    };

    await saveSessionLastResult(result);
    await releaseLock(
      'completed',
      emailStatusNote ??
        (isFollowUp
          ? 'Done (reused chat context).'
          : `Done (${result.imagesSentCount} image${result.imagesSentCount === 1 ? '' : 's'} sent).`),
      null,
      { lastResult: result, copilotTabId: copilot.tabId }
    );
    return { ok: true, result };
  } catch (err: unknown) {
    const aborted = err instanceof DOMException && err.name === 'AbortError';
    const messageText = err instanceof Error ? err.message : String(err);
    const needsLogin = messageText === 'LOGIN_REQUIRED';
    await releaseLock(
      aborted ? 'cancelled' : 'error',
      aborted ? 'Cancelled by user.' : needsLogin ? 'Sign-in required.' : 'Operation failed.',
      aborted
        ? null
        : needsLogin
          ? 'Microsoft 365 Copilot requires sign-in. Click "Open Copilot Tab" below.'
          : messageText,
      needsLogin ? { requiresCopilotLogin: true } : undefined
    );
    return { ok: false, code: aborted ? 'ABORTED' : 'ERROR', error: messageText };
  }
}

async function handleCancelJob(): Promise<unknown> {
  if (!currentLock.isLocked) {
    return { ok: true, alreadyIdle: true };
  }
  const jobId = currentLock.activeJobId;
  const copilotTabId = currentLock.copilotTabId;
  activeAbortController?.abort();

  if (copilotTabId !== null && copilotTabId !== undefined) {
    chrome.tabs.sendMessage(copilotTabId, { type: 'COPILOT_CANCEL', jobId }).catch(() => {
      // ignore if tab was closed
    });
  }

  await releaseLock('cancelled', 'Cancelled by user.', null);
  return { ok: true };
}

async function handleNewCopilotChat(): Promise<unknown> {
  const lockRes = await acquireLock(
    'ask-question',
    'opening_copilot',
    'Starting a new Copilot chat...'
  );
  if (!lockRes.ok) return lockRes;

  try {
    const tab = await findCopilotOrLoginTab();
    if (!tab || tab.id === undefined || !isCopilotUrl(tab.url)) {
      await resetChatSession();
      await releaseLock('idle', 'Ready');
      return { ok: true, started: false };
    }

    await sendMessageToTabReliable(
      tab.id,
      'copilot-bridge.js',
      { type: 'COPILOT_NEW_CHAT' },
      lockRes.signal
    );
    await resetChatSession();
    await releaseLock('completed', 'Started a fresh Copilot chat.');
    return { ok: true, started: true };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    await releaseLock('error', 'Could not start a new chat.', msg);
    return { ok: false, error: msg };
  }
}

async function handleDeleteCopilotChat(): Promise<unknown> {
  const lockRes = await acquireLock(
    'ask-question',
    'opening_copilot',
    'Deleting current Copilot chat...'
  );
  if (!lockRes.ok) return lockRes;

  try {
    let tab = await findCopilotOrLoginTab();
    if (!tab || tab.id === undefined || !isCopilotUrl(tab.url)) {
      await resetChatSession();
      await releaseLock('idle', 'Ready');
      return { ok: true, deleted: false };
    }

    if (tab.discarded || tab.status === 'unloaded') {
      tab = await wakeOrReloadCopilotTab(tab, true, lockRes.signal, 15_000);
    }
    if (tab.id === undefined) {
      await resetChatSession();
      await releaseLock('idle', 'Ready');
      return { ok: true, deleted: false };
    }

    const res = await sendMessageToTabReliable<{
      ok: boolean;
      deleted?: boolean;
      reason?: string;
      error?: string;
    }>(tab.id, 'copilot-bridge.js', { type: 'COPILOT_DELETE_CHAT' }, lockRes.signal);

    await ensureLogsLoaded();
    addLog('copilot', res?.ok ? 'info' : 'error', 'COPILOT_DELETE_CHAT_RESULT', res);

    if (res?.ok && res.deleted) {
      await resetChatSession();
      await releaseLock('completed', 'Deleted current Copilot chat.');
      return { ok: true, deleted: true };
    }

    if (res?.ok) {
      await releaseLock(
        'completed',
        res.reason || 'No active Copilot chat to delete.'
      );
      return { ok: true, deleted: false, reason: res.reason };
    }

    const errMsg = res?.error || 'Could not delete the Copilot chat.';
    await releaseLock('error', 'Could not delete chat.', errMsg);
    return { ok: false, error: errMsg };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    await releaseLock('error', 'Could not delete chat.', msg);
    return { ok: false, error: msg };
  }
}

async function handleFocusCopilotTab(): Promise<unknown> {
  let tabId = currentLock.copilotTabId;
  if (tabId === null || tabId === undefined) {
    const tabs = await chrome.tabs.query({});
    const found = tabs.find((t) => isCopilotUrl(t.url) || isLoginUrl(t.url));
    tabId = found?.id ?? null;
  }
  if (tabId !== null) {
    try {
      const tab = await chrome.tabs.update(tabId, { active: true });
      if (tab?.windowId !== undefined) {
        await chrome.windows.update(tab.windowId, { focused: true });
      }
      return { ok: true, tabId };
    } catch {
      // Tab no longer exists
    }
  }
  const settings = await getSettings();
  const created = await chrome.tabs.create({ url: settings.copilotUrl, active: true });
  return { ok: true, tabId: created.id };
}

async function findCopilotOrLoginTab(): Promise<chrome.tabs.Tab | undefined> {
  const allTabs = await chrome.tabs.query({});

  // Prefer the active tab if it is already a Copilot tab
  const activeCopilot = allTabs.find((t) => t.active && isCopilotUrl(t.url) && t.id !== undefined);
  if (activeCopilot) return activeCopilot;

  const copilotTab = allTabs.find((t) => isCopilotUrl(t.url) && t.id !== undefined);
  if (copilotTab) return copilotTab;

  // Only treat a Microsoft login tab as ours if it's the specific tab we opened/tracked
  const trackedId = currentLock.copilotTabId ?? currentCopilotStatus.tabId;
  if (trackedId !== null && trackedId !== undefined) {
    const tracked = allTabs.find((t) => t.id === trackedId && isLoginUrl(t.url));
    if (tracked) return tracked;
  }

  return undefined;
}

function formatHost(url: string | null): string {
  if (!url) return '';
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

async function runCheckCopilotStatus(
  openIfClosed = false,
  reloadTab = false
): Promise<CopilotStatus> {
  setCopilotStatus({
    ...currentCopilotStatus,
    state: 'checking',
    message: reloadTab ? 'Reloading Copilot tab...' : 'Checking Copilot...',
    checkedAt: Date.now(),
  });

  try {
    let tab = await findCopilotOrLoginTab();

    if (!tab) {
      if (!openIfClosed) {
        return setCopilotStatus({
          state: 'not_open',
          message: 'Copilot tab not open',
          tabId: null,
          url: null,
          checkedAt: Date.now(),
        });
      }

      const settings = await getSettings();
      tab = await chrome.tabs.create({ url: settings.copilotUrl, active: false, pinned: true });
      if (tab.id === undefined) {
        return setCopilotStatus({
          state: 'error',
          message: 'Could not open Copilot tab',
          tabId: null,
          url: null,
          checkedAt: Date.now(),
        });
      }
      protectTabFromDiscard(tab.id);
      const controller = new AbortController();
      try {
        tab = await waitForTabReady(tab.id, controller.signal, 15_000);
      } catch {
        // inspect current tab state below
      }
    }

    if (tab.id === undefined) {
      return setCopilotStatus({
        state: 'not_open',
        message: 'Copilot tab not open',
        tabId: null,
        url: null,
        checkedAt: Date.now(),
      });
    }

    protectTabFromDiscard(tab.id);

    // Wake/reload discarded, unloaded, loading, or explicitly requested reload tab
    const needsWakeOrReload =
      reloadTab ||
      tab.discarded === true ||
      tab.status === 'unloaded' ||
      tab.status === 'loading';

    if (needsWakeOrReload) {
      setCopilotStatus({
        ...currentCopilotStatus,
        state: 'loading',
        message:
          reloadTab || tab.discarded || tab.status === 'unloaded'
            ? 'Reloading Copilot tab...'
            : 'Waiting for Copilot to load...',
        tabId: tab.id,
        url: tab.url ?? null,
        checkedAt: Date.now(),
      });
      const controller = new AbortController();
      try {
        tab = await wakeOrReloadCopilotTab(tab, reloadTab, controller.signal, 15_000);
      } catch {
        // inspect current tab state below
      }
    }

    if (tab.id === undefined) {
      return setCopilotStatus({
        state: 'error',
        message: 'Copilot tab was closed',
        tabId: null,
        url: null,
        checkedAt: Date.now(),
      });
    }

    const tabId = tab.id;
    let url = tab.url ?? null;
    currentLock.copilotTabId = tabId;

    if (tab.status !== 'complete') {
      return setCopilotStatus({
        state: 'error',
        message: 'Copilot tab did not finish loading — click Reload or Open',
        tabId,
        url,
        checkedAt: Date.now(),
      });
    }

    if (isLoginUrl(url ?? undefined)) {
      return setCopilotStatus({
        state: 'signed_out',
        message: 'Not signed in',
        tabId,
        url,
        checkedAt: Date.now(),
      });
    }

    if (isCopilotUrl(url ?? undefined)) {
      let autoWokeFrozenTab = false;
      // Allow SPA hydration up to ~6 seconds (6 retries x 1s) with per-ping timeout
      for (let attempt = 0; attempt < 6; attempt++) {
        let ping: CopilotPingResponse;
        try {
          ping = await pingCopilotWithTimeout(tabId, 4000);
        } catch (pingErr) {
          if (
            pingErr instanceof Error &&
            pingErr.message === 'TIMEOUT:COPILOT_PING' &&
            !autoWokeFrozenTab
          ) {
            // Tab is frozen/sleeping (Edge Sleeping Tabs / Chrome Tab Freeze):
            // auto-reload once in the background instead of hanging forever.
            autoWokeFrozenTab = true;
            setCopilotStatus({
              ...currentCopilotStatus,
              state: 'loading',
              message: 'Waking sleeping Copilot tab...',
              tabId,
              url,
              checkedAt: Date.now(),
            });
            const controller = new AbortController();
            try {
              tab = await wakeOrReloadCopilotTab(tab, true, controller.signal, 15_000);
              url = tab.url ?? url;
            } catch {
              // inspect below on retry
            }
            continue;
          }
          throw pingErr;
        }
        if (ping?.isLoginPage) {
          return setCopilotStatus({
            state: 'signed_out',
            message: 'Not signed in',
            tabId,
            url,
            checkedAt: Date.now(),
          });
        }
        if (ping?.ready) {
          const host = formatHost(url);
          return setCopilotStatus({
            state: 'connected',
            message: host ? `Signed in (${host})` : 'Signed in & ready',
            tabId,
            url,
            checkedAt: Date.now(),
            chatTurnCount: chatSession.turnCount,
          });
        }
        if (attempt < 5) {
          await sleep(1000);
        }
      }
      return setCopilotStatus({
        state: 'error',
        message: 'Copilot tab did not finish loading — click Reload or Open',
        tabId,
        url,
        checkedAt: Date.now(),
      });
    }

    return setCopilotStatus({
      state: 'signed_out',
      message: 'Not on Copilot page',
      tabId,
      url,
      checkedAt: Date.now(),
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'LOGIN_REQUIRED') {
      return setCopilotStatus({
        state: 'signed_out',
        message: 'Not signed in',
        tabId: currentCopilotStatus.tabId,
        url: currentCopilotStatus.url,
        checkedAt: Date.now(),
      });
    }
    const isTimeout = err instanceof Error && err.message === 'TIMEOUT:COPILOT_PING';
    return setCopilotStatus({
      state: 'error',
      message: isTimeout
        ? 'Copilot tab is asleep — click Reload or Open'
        : err instanceof Error
          ? err.message
          : 'Connection error',
      tabId: currentCopilotStatus.tabId,
      url: currentCopilotStatus.url,
      checkedAt: Date.now(),
    });
  }
}

async function checkCopilotStatus(
  openIfClosed = false,
  reloadTab = false
): Promise<CopilotStatus> {
  if (activeCopilotCheck && !reloadTab) {
    return await activeCopilotCheck;
  }
  const promise = runCheckCopilotStatus(openIfClosed, reloadTab).finally(() => {
    if (activeCopilotCheck === promise) {
      activeCopilotCheck = null;
    }
  });
  activeCopilotCheck = promise;
  return await promise;
}

function notifyActiveTabChanged(): void {
  void getActiveTabInfo().then(({ issueKey, isJiraTab }) => {
    broadcastState(currentLock, { activeTabIssueKey: issueKey, isJiraTab });
  });
}

async function init(): Promise<void> {
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch {
    // older browser builds may not support setPanelBehavior
  }

  const [storedLock, storedChat] = await Promise.all([
    getSessionLock(),
    getSessionChat(),
  ]);
  chatSession = { ...storedChat };
  if (storedLock.isLocked) {
    currentLock = {
      ...DEFAULT_LOCK_STATE,
      phase: 'idle',
      statusMessage: 'Ready',
      updatedAt: Date.now(),
    };
    await saveSessionLock(currentLock);
  } else {
    currentLock = storedLock;
  }
}

void init();

chrome.runtime.onInstalled.addListener(() => {
  void init();
});

chrome.tabs.onActivated.addListener(() => {
  notifyActiveTabChanged();
});

chrome.tabs.onUpdated.addListener((_tabId, info, tab) => {
  if (info.url || info.status === 'complete') {
    notifyActiveTabChanged();
  }
  if (
    !currentLock.isLocked &&
    info.status === 'complete' &&
    (isCopilotUrl(tab.url) || isLoginUrl(tab.url))
  ) {
    void checkCopilotStatus(false);
  }
});

chrome.tabs.onRemoved.addListener((removedTabId) => {
  if (removedTabId === currentCopilotStatus.tabId || removedTabId === chatSession.copilotTabId) {
    if (currentLock.copilotTabId === removedTabId) {
      currentLock.copilotTabId = null;
    }
    void resetChatSession();
    if (!currentLock.isLocked) {
      void checkCopilotStatus(false);
    }
  }
});

chrome.runtime.onMessage.addListener(
  (
    message: PanelToBackgroundMessage,
    _sender,
    sendResponse: (response: unknown) => void
  ) => {
    if (!message || typeof message !== 'object') return false;

    const respondAsync = (promise: Promise<unknown>) => {
      promise
        .then((res) => sendResponse(res))
        .catch((err: unknown) =>
          sendResponse({
            ok: false,
            code: 'ERROR',
            error: err instanceof Error ? err.message : String(err),
          })
        );
    };

    switch (message.type) {
      case 'GET_STATE':
        respondAsync(
          (async (): Promise<ExtensionStateSnapshot> => {
            const [context, lastResult, settings, tabInfo, persistedChat] = await Promise.all([
              getSessionContext(),
              getSessionLastResult(),
              getSettings(),
              getActiveTabInfo(),
              getSessionChat(),
            ]);
            chatSession = { ...persistedChat };
            if (currentCopilotStatus.checkedAt === 0 && !currentLock.isLocked) {
              // Kick off Copilot check asynchronously so Side Panel never blocks on Loading...
              void checkCopilotStatus(true);
            }
            const copilotStatus = {
              ...currentCopilotStatus,
              chatTurnCount: chatSession.turnCount,
            };
            return {
              lock: currentLock,
              context,
              lastResult,
              settings,
              activeTabIssueKey: tabInfo.issueKey,
              isJiraTab: tabInfo.isJiraTab,
              copilotStatus,
            };
          })()
        );
        return true;

      case 'CHECK_COPILOT_STATUS':
        respondAsync(
          checkCopilotStatus(
            Boolean(message.openIfClosed),
            Boolean(message.reloadTab)
          ).then((copilotStatus) => ({
            ok: true,
            copilotStatus,
          }))
        );
        return true;

      case 'EXTRACT_CONTEXT':
        respondAsync(handleExtractContext());
        return true;

      case 'RUN_PRESET':
        respondAsync(handleRunPreset(message));
        return true;

      case 'CANCEL_JOB':
        respondAsync(handleCancelJob());
        return true;

      case 'FOCUS_COPILOT_TAB':
        respondAsync(handleFocusCopilotTab());
        return true;

      case 'NEW_COPILOT_CHAT':
        respondAsync(handleNewCopilotChat());
        return true;

      case 'DELETE_COPILOT_CHAT':
        respondAsync(handleDeleteCopilotChat());
        return true;

      case 'GET_LOGS':
        respondAsync(
          (async () => {
            await ensureLogsLoaded();
            flushLogsNow();
            return {
              ok: true,
              text: formatLogsAsText(logBuffer),
              count: logBuffer.length,
            };
          })()
        );
        return true;

      case 'CLEAR_LOGS':
        respondAsync(
          (async () => {
            if (logFlushTimer) {
              clearTimeout(logFlushTimer);
              logFlushTimer = null;
            }
            logBuffer = [];
            logsLoaded = true;
            await saveSessionLogs([]);
            return { ok: true };
          })()
        );
        return true;

      case 'CLEAR_RESULTS':
        if (!currentLock.isLocked) {
          respondAsync(
            (async () => {
              imagePayloadCache.clear();
              await Promise.all([
                saveSessionLastResult(null),
                saveSessionContext(null),
              ]);
              await releaseLock('idle', 'Ready', null, {
                context: null,
                lastResult: null,
                requiresCopilotLogin: false,
              });
              return { ok: true };
            })()
          );
          return true;
        }
        sendResponse({ ok: false, code: 'LOCKED', error: 'Cannot clear results while locked.' });
        return false;

      case 'CLEAR_STATUS':
        if (!currentLock.isLocked) {
          respondAsync(
            releaseLock('idle', 'Ready', null, { requiresCopilotLogin: false }).then(() => ({
              ok: true,
            }))
          );
          return true;
        }
        sendResponse({ ok: false, code: 'LOCKED', error: 'Cannot clear status while locked.' });
        return false;

      case 'UPDATE_SETTINGS':
        respondAsync(
          saveSettings(message.settings).then((saved) => {
            chrome.runtime
              .sendMessage({ type: 'STATE_UPDATED', lock: currentLock, settings: saved })
              .catch(() => {});
            return { ok: true, settings: saved };
          })
        );
        return true;

      default:
        return false;
    }
  }
);
