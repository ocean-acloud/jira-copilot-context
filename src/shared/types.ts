export type ProcessPhase =
  | 'idle'
  | 'extracting_context'
  | 'fetching_images'
  | 'opening_copilot'
  | 'uploading_images'
  | 'sending_prompt'
  | 'awaiting_copilot'
  | 'filling_page'
  | 'completed'
  | 'error'
  | 'cancelled';

export type FeatureId =
  | 'extract-context'
  | 'fill-template-email'
  | 'internal-note'
  | 'ask-question'
  | 'my-tickets'
  | 'fill-page';

export type PresetId =
  | 'fill-template-email'
  | 'internal-note'
  | 'ask-question'
  | 'my-tickets';

export type EmailTemplateId =
  | 'first-response'
  | 'acknowledgement-routing'
  | 'one-it-routing-nssg-itops'
  | 'status-follow-up'
  | 'first-follow-up'
  | 'second-follow-up'
  | 'third-follow-up'
  | 'cx-confirmed-closure'
  | 'wrong-ticket-reopen'
  | 'custom-email';

export type RoutingTeam = 'nssg-apps' | 'it-ops';

export interface JiraUserInfo {
  accountId?: string;
  displayName?: string;
  emailAddress?: string;
}

export interface LockState {
  isLocked: boolean;
  activeJobId: string | null;
  activeFeature: FeatureId | null;
  phase: ProcessPhase;
  statusMessage: string;
  startedAt: number | null;
  updatedAt: number;
  error: string | null;
  copilotTabId?: number | null;
  requiresCopilotLogin?: boolean;
}

export interface CapturedHttpEntry {
  id: string;
  url: string;
  method: string;
  status: number;
  timestamp: number;
  operationName?: string;
  contentType: string;
  body: unknown;
  truncated?: boolean;
}

export interface TicketImageMeta {
  id: string;
  filename: string;
  mimeType: string;
  size: number;
  source: 'attachment' | 'media-cdn' | 'dom';
  sourceUrl: string;
  thumbnailDataUrl?: string;
}

export interface TicketImagePayload extends TicketImageMeta {
  dataUrl: string;
}

export interface ContextFileAttachment {
  filename: string;
  content: string;
  mimeType: string;
}

export interface JiraDomFallback {
  summary?: string;
  description?: string;
  status?: string;
  assignee?: string;
  reporter?: string;
  priority?: string;
}

export interface JiraTicketContext {
  issueKey: string | null;
  issueSummary?: string;
  pageUrl: string;
  pageTitle: string;
  capturedAt: number;
  currentUser?: JiraUserInfo;
  reporter?: JiraUserInfo;
  replyRecipient?: JiraUserInfo;
  participants?: JiraUserInfo[];
  restIssue?: unknown;
  restComments?: unknown;
  jsmRequest?: unknown;
  domFallback?: JiraDomFallback;
  httpResponses: CapturedHttpEntry[];
  images: TicketImageMeta[];
}

export type FieldFillMode = 'value' | 'contenteditable' | 'auto';

export interface EmailFieldMapping {
  key: string;
  label: string;
  selector: string;
  mode: FieldFillMode;
}

export type ThemeMode = 'system' | 'light' | 'dark';

export interface ExtensionSettings {
  copilotUrl: string;
  includeRawHttp: boolean;
  maxContextChars: number;
  autoFillEmail: boolean;
  emailTemplatePrompt: string;
  emailFieldMappings: EmailFieldMapping[];
  theme: ThemeMode;
}

export interface FillReport {
  filled: string[];
  missing: string[];
}

export interface JobResult {
  jobId: string;
  feature: FeatureId;
  promptSent: string;
  imagesSentCount: number;
  responseText: string;
  parsedEmailFields?: Record<string, string>;
  fillReport?: FillReport;
  completedAt: number;
}

export type CopilotConnectionState =
  | 'checking'
  | 'connected'
  | 'signed_out'
  | 'not_open'
  | 'loading'
  | 'error';

export interface CopilotStatus {
  state: CopilotConnectionState;
  message: string;
  tabId: number | null;
  url: string | null;
  checkedAt: number;
  chatTurnCount?: number;
}

export interface ChatSessionState {
  turnCount: number;
  lastLatencyMs: number | null;
  lastFailed: boolean;
  sentScopes: string[];
  copilotTabId: number | null;
}

export type MyTicketsTimeframe = '7d' | '30d' | '60d' | '90d' | 'all';

export interface MyTicketAction {
  date: string;
  type: 'status' | 'escalation' | 'priority' | 'resolution';
  detail: string;
}

export interface MyTicketComment {
  date: string;
  author: string;
  body: string;
}

export interface MyTicketWorklog {
  date: string;
  minutes: number;
  comment?: string;
}

export interface ExportedImageFile {
  path: string;
  dataUrl: string;
  size: number;
}

export interface MyTicketImageTask {
  issueKey: string;
  path: string;
  url: string;
  mimeType: string;
}

export type SlaCycleStatus =
  | 'met'
  | 'breached'
  | 'ongoing_ok'
  | 'ongoing_paused'
  | 'ongoing_breached';

export interface MyTicketSla {
  name: string;
  status: SlaCycleStatus;
  breached: boolean;
  paused?: boolean;
  goal?: string;
  elapsed?: string;
  remaining?: string;
}

export interface SlaMetricSummary {
  met: number;
  breached: number;
  ongoingOk: number;
  ongoingBreached: number;
  paused: number;
}

export interface MyTicketSummary {
  key: string;
  summary: string;
  status: string;
  priority: string;
  issueType: string;
  project: string;
  reporter: string;
  assignee?: string;
  created: string;
  updated: string;
  resolution?: string;
  resolvedAt?: string;
  dueDate?: string;
  labels: string[];
  descriptionPreview?: string;
  latestComment?: string;
  isAssignedToMe?: boolean;
  escalatedTo?: string;
  escalatedAt?: string;
  myCommentCount?: number;
  lastMyComment?: string;
  myComments?: MyTicketComment[];
  myTimeSpentSeconds?: number;
  myWorklogs?: MyTicketWorklog[];
  myActions?: MyTicketAction[];
  imagePaths?: string[];
  slas?: MyTicketSla[];
}

export interface MyTicketsStats {
  totalTouched: number;
  currentlyAssigned: number;
  openAssignedToMe: number;
  resolvedAssignedToMe: number;
  resolvedCount: number;
  openCount: number;
  escalatedOrReassignedCount: number;
  contributedOtherCount: number;
  myCommentsCount: number;
  myTransitionsCount: number;
  myWorklogMinutes: number;
  imagesCount: number;
  escalatedToBreakdown: Record<string, number>;
  slaSummary?: Record<string, SlaMetricSummary>;
  byStatus: Record<string, number>;
  byPriority: Record<string, number>;
  byProject: Record<string, number>;
  byIssueType: Record<string, number>;
}

export interface MyTicketsContext {
  siteOrigin: string;
  timeframe?: MyTicketsTimeframe;
  jqlUsed?: string;
  cutoffIso?: string;
  currentUser?: JiraUserInfo;
  totalCount: number;
  capturedAt: number;
  stats?: MyTicketsStats;
  tickets: MyTicketSummary[];
}

export interface ExtensionStateSnapshot {
  lock: LockState;
  context: JiraTicketContext | null;
  lastResult: JobResult | null;
  settings: ExtensionSettings;
  activeTabIssueKey: string | null;
  isJiraTab: boolean;
  copilotStatus: CopilotStatus;
}

// Side Panel <-> Service Worker messages
export type LogLevel = 'info' | 'warn' | 'error' | 'debug';
export type LogSource = 'sw' | 'jira' | 'copilot' | 'ui';

export interface LogEntry {
  ts: string;
  level: LogLevel;
  source: LogSource;
  event: string;
  data?: unknown;
}

export interface CopilotPollDiagnostics {
  feedbackCount: number;
  baselineFeedbackCount: number;
  messageCount: number;
  baselineCount: number;
  matchedStopMeta?: string | null;
  matchedMessageSelector?: string | null;
  visibleButtonLabels?: string[];
  feedbackButtonLabels?: string[];
  composerRemainingLen?: number;
}

export type PanelToBackgroundMessage =
  | { type: 'GET_STATE' }
  | { type: 'EXTRACT_CONTEXT'; refresh?: boolean }
  | {
      type: 'RUN_PRESET';
      presetId: PresetId;
      customQuestion?: string;
      templateId?: EmailTemplateId;
      includeProbing?: boolean;
      timeframe?: MyTicketsTimeframe;
      routingTeam?: RoutingTeam;
      refreshContext?: boolean;
    }
  | { type: 'CANCEL_JOB' }
  | { type: 'FOCUS_COPILOT_TAB' }
  | { type: 'NEW_COPILOT_CHAT' }
  | { type: 'DELETE_COPILOT_CHAT' }
  | { type: 'CHECK_COPILOT_STATUS'; openIfClosed?: boolean; reloadTab?: boolean }
  | { type: 'CLEAR_STATUS' }
  | { type: 'CLEAR_RESULTS' }
  | { type: 'GET_LOGS' }
  | { type: 'CLEAR_LOGS' }
  | { type: 'UPDATE_SETTINGS'; settings: ExtensionSettings };

export interface StateUpdatedMessage {
  type: 'STATE_UPDATED';
  lock: LockState;
  context?: JiraTicketContext | null;
  lastResult?: JobResult | null;
  settings?: ExtensionSettings;
  activeTabIssueKey?: string | null;
  isJiraTab?: boolean;
  copilotStatus?: CopilotStatus;
}

// Service Worker <-> Jira Content Script messages
export type BackgroundToJiraMessage =
  | { type: 'JIRA_COLLECT_CONTEXT'; lightweight?: boolean }
  | { type: 'JIRA_COLLECT_MY_TICKETS'; maxTickets?: number; timeframe?: MyTicketsTimeframe }
  | {
      type: 'JIRA_FILL_CUSTOMER_REPLY';
      html: string;
      plainText: string;
      greetingPrefix: string;
      bodyAfterMentionHtml: string;
      bodyAfterMentionPlain: string;
      reporter?: JiraUserInfo;
      tabIndex?: 0 | 1;
      includeMention?: boolean;
    };

export interface JiraFillCustomerReplyResponse {
  ok: boolean;
  tabSelected: boolean;
  mentionInserted: boolean;
  filled: boolean;
  error?: string;
}

export interface JiraCollectMyTicketsResponse {
  ok: true;
  myTickets: MyTicketsContext;
  imageTasks?: MyTicketImageTask[];
}

export interface JiraCollectContextResponse {
  ok: true;
  context: JiraTicketContext;
  imagesPayload: TicketImagePayload[];
  extraMediaUrls: string[];
}

// Service Worker <-> Copilot Content Script messages
export type BackgroundToCopilotMessage =
  | { type: 'COPILOT_PING' }
  | { type: 'COPILOT_NEW_CHAT' }
  | { type: 'COPILOT_DELETE_CHAT' }
  | {
      type: 'COPILOT_SUBMIT';
      jobId: string;
      prompt: string;
      images: TicketImagePayload[];
      contextFile?: ContextFileAttachment;
      startNewChat?: boolean;
    }
  | { type: 'COPILOT_POLL'; jobId: string }
  | { type: 'COPILOT_CANCEL'; jobId?: string };

export interface CopilotSubmitResponse {
  ok: boolean;
  imagesAttached?: number;
  contextFileAttached?: boolean;
  error?: string;
  requiresLogin?: boolean;
  cancelled?: boolean;
}

export interface CopilotPollResponse {
  ok: boolean;
  streaming: boolean;
  hasNewContent: boolean;
  hasCompletionBar: boolean;
  latestText: string;
  isLoginPage?: boolean;
  error?: string;
  diagnostics?: CopilotPollDiagnostics;
}

export interface CopilotPingResponse {
  ok: true;
  ready: boolean;
  isLoginPage: boolean;
  url: string;
}

export interface CopilotAskResponse {
  ok: boolean;
  responseText?: string;
  imagesAttached?: number;
  error?: string;
  requiresLogin?: boolean;
  cancelled?: boolean;
}

export type RuntimeMessage =
  | PanelToBackgroundMessage
  | StateUpdatedMessage
  | BackgroundToJiraMessage
  | BackgroundToCopilotMessage;

export interface ApiErrorResponse {
  ok: false;
  code?: 'LOCKED' | 'NO_TAB' | 'NOT_JIRA' | 'LOGIN_REQUIRED' | 'ABORTED' | 'ERROR';
  error: string;
  lock?: LockState;
}
