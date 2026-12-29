import {
  adfToPlainText,
  extractJiraIssueKey,
  extractMediaFileUuid,
  isTicketContentImageUrl,
  preferMediaUrl,
} from '../shared/context-formatter';
import {
  MENTION_ID_PLACEHOLDER,
  MENTION_NAME_PLACEHOLDER,
} from '../shared/email-templates';
import type {
  BackgroundToJiraMessage,
  CapturedHttpEntry,
  JiraCollectContextResponse,
  JiraCollectMyTicketsResponse,
  JiraDomFallback,
  JiraFillCustomerReplyResponse,
  JiraTicketContext,
  JiraUserInfo,
  MyTicketAction,
  MyTicketComment,
  MyTicketSummary,
  MyTicketWorklog,
  MyTicketsContext,
  MyTicketsStats,
  MyTicketsTimeframe,
  TicketImageMeta,
  TicketImagePayload,
} from '../shared/types';

const BRIDGE_FLAG = '__jiraCopilotBridgeInstalled';
const MESSAGE_SOURCE = 'jira-copilot-interceptor';
const MAX_HTTP_ENTRIES = 40;
const MAX_IMAGE_DIMENSION = 2048;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024; // 3 MB target for reliable Copilot upload
const THUMBNAIL_SIZE = 96;

interface BridgeWindow extends Window {
  [BRIDGE_FLAG]?: boolean;
}

const capturedHttp = new Map<string, CapturedHttpEntry>();
const capturedMediaUrls = new Map<string, string>(); // key = fileUuid or url, value = best URL
let lastIssueKey: string | null = extractJiraIssueKey(window.location.href);

function resetBuffersIfIssueChanged(): void {
  const currentKey = extractJiraIssueKey(window.location.href);
  if (currentKey && lastIssueKey && currentKey !== lastIssueKey) {
    capturedHttp.clear();
    capturedMediaUrls.clear();
  }
  if (currentKey) {
    lastIssueKey = currentKey;
  }
}

function buildHttpDedupKey(entry: CapturedHttpEntry): string {
  let pathname = entry.url;
  try {
    const parsed = new URL(entry.url);
    pathname = parsed.pathname;
  } catch {
    // fallback to full url
  }
  return `${entry.method}:${pathname}:${entry.operationName ?? ''}`;
}

function addMediaUrl(url: string): void {
  if (!isTicketContentImageUrl(url)) return;
  const uuid = extractMediaFileUuid(url);
  const key = uuid ?? url;
  const existing = capturedMediaUrls.get(key);
  if (existing) {
    capturedMediaUrls.set(key, preferMediaUrl(existing, url));
  } else {
    capturedMediaUrls.set(key, url);
  }
}

function listenToInterceptor(): void {
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = event.data as {
      source?: string;
      type?: string;
      payload?: unknown;
    } | null;
    if (!data || data.source !== MESSAGE_SOURCE) return;

    resetBuffersIfIssueChanged();

    if (data.type === 'HTTP_CAPTURED' && data.payload && typeof data.payload === 'object') {
      const entry = data.payload as CapturedHttpEntry;
      const key = buildHttpDedupKey(entry);
      if (capturedHttp.has(key)) {
        capturedHttp.delete(key);
      }
      capturedHttp.set(key, entry);
      while (capturedHttp.size > MAX_HTTP_ENTRIES) {
        const oldestKey = capturedHttp.keys().next().value;
        if (oldestKey === undefined) break;
        capturedHttp.delete(oldestKey);
      }
    } else if (data.type === 'MEDIA_URL_CAPTURED' && data.payload && typeof data.payload === 'object') {
      const p = data.payload as { url?: string };
      if (typeof p.url === 'string') {
        addMediaUrl(p.url);
      }
    }
  });
}

function scrapeDomFallback(): JiraDomFallback {
  const getText = (selectors: string[]): string | undefined => {
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      const txt = el?.textContent?.trim();
      if (txt) return txt;
    }
    return undefined;
  };

  return {
    summary: getText([
      'h1[data-testid="issue.views.issue-base.foundation.summary.heading"]',
      '[data-testid*="issue-base.foundation.summary"] h1',
      'h1',
    ]),
    description: getText([
      '[data-testid="issue.views.field.rich-text.description"]',
      '[data-testid*="description"]',
    ]),
    status: getText([
      '[data-testid="issue.views.issue-base.foundation.status.status-field-wrapper"]',
      '[data-testid*="status-field-wrapper"]',
    ]),
    assignee: getText([
      '[data-testid="issue.views.field.user.assignee"]',
    ]),
    reporter: getText([
      '[data-testid="issue.views.field.user.reporter"]',
    ]),
    priority: getText([
      '[data-testid="issue.views.field.priority.common.ui.priority-field"]',
    ]),
  };
}

function findIssueKey(): string | null {
  const fromUrl = extractJiraIssueKey(window.location.href);
  if (fromUrl) return fromUrl;

  // Fallback to DOM breadcrumbs
  const keyEl = document.querySelector(
    '[data-testid="issue.views.issue-base.foundation.breadcrumbs.current-issue.item"]'
  );
  const txt = keyEl?.textContent?.trim().toUpperCase();
  if (txt && /^[A-Z][A-Z0-9_]+-\d+$/.test(txt)) {
    return txt;
  }

  return null;
}

async function fetchJsonSafe(url: string): Promise<unknown | undefined> {
  try {
    const res = await fetch(url, {
      credentials: 'include',
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return undefined;
    return await res.json();
  } catch {
    return undefined;
  }
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
    reader.readAsDataURL(blob);
  });
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Image load failed'));
    img.src = dataUrl;
  });
}

async function optimizeAndThumbnailImage(
  blob: Blob,
  mimeType: string
): Promise<{ dataUrl: string; finalMime: string; finalSize: number; thumbnailDataUrl?: string }> {
  const rawDataUrl = await blobToDataUrl(blob);
  let dataUrl = rawDataUrl;
  let finalMime = mimeType || blob.type || 'image/png';
  let finalSize = blob.size;
  let thumbnailDataUrl: string | undefined;

  // Skip canvas re-encoding for SVGs
  if (finalMime.includes('svg')) {
    return { dataUrl, finalMime, finalSize, thumbnailDataUrl: rawDataUrl };
  }

  try {
    const img = await loadImage(rawDataUrl);

    // Build tiny Side Panel thumbnail
    const thumbScale = Math.min(1, THUMBNAIL_SIZE / Math.max(img.width, img.height, 1));
    const tw = Math.max(1, Math.round(img.width * thumbScale));
    const th = Math.max(1, Math.round(img.height * thumbScale));
    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = tw;
    thumbCanvas.height = th;
    const tCtx = thumbCanvas.getContext('2d');
    if (tCtx) {
      tCtx.drawImage(img, 0, 0, tw, th);
      thumbnailDataUrl = thumbCanvas.toDataURL('image/jpeg', 0.65);
    }

    // Downscale full image only if oversized (>2048px or >3MB)
    const needsResize =
      img.width > MAX_IMAGE_DIMENSION ||
      img.height > MAX_IMAGE_DIMENSION ||
      blob.size > MAX_IMAGE_BYTES;

    if (needsResize) {
      const scale = Math.min(1, MAX_IMAGE_DIMENSION / Math.max(img.width, img.height, 1));
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0, w, h);
        const preferredMime = finalMime === 'image/png' && blob.size <= MAX_IMAGE_BYTES ? 'image/png' : 'image/jpeg';
        dataUrl = canvas.toDataURL(preferredMime, preferredMime === 'image/jpeg' ? 0.85 : undefined);
        finalMime = preferredMime;
        finalSize = Math.round((dataUrl.length * 3) / 4);
      }
    }
  } catch {
    // Keep original rawDataUrl if canvas processing fails
  }

  return { dataUrl, finalMime, finalSize, thumbnailDataUrl };
}

interface JiraAttachment {
  id?: string;
  filename?: string;
  mimeType?: string;
  size?: number;
  content?: string;
}

const MAX_PAGINATION_PAGES = 10;

async function fetchAllIssueComments(
  origin: string,
  issueKey: string
): Promise<{ comments: unknown[]; total: number } | undefined> {
  const allComments: unknown[] = [];
  let startAt = 0;
  let total = 0;

  for (let page = 0; page < MAX_PAGINATION_PAGES; page++) {
    const data = (await fetchJsonSafe(
      `${origin}/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment?startAt=${startAt}&maxResults=100&expand=renderedBody`
    )) as { comments?: unknown[]; total?: number; maxResults?: number } | undefined;

    if (!data || !Array.isArray(data.comments)) {
      return page === 0 ? undefined : { comments: allComments, total: total || allComments.length };
    }

    allComments.push(...data.comments);
    total = typeof data.total === 'number' ? data.total : allComments.length;
    startAt += data.comments.length;

    if (data.comments.length === 0 || allComments.length >= total) {
      break;
    }
  }

  return { comments: allComments, total: Math.max(total, allComments.length) };
}

async function fetchAllJsmComments(
  origin: string,
  issueKey: string
): Promise<{ values: unknown[]; size: number } | undefined> {
  const allValues: unknown[] = [];
  let start = 0;

  for (let page = 0; page < MAX_PAGINATION_PAGES; page++) {
    const data = (await fetchJsonSafe(
      `${origin}/rest/servicedeskapi/request/${encodeURIComponent(issueKey)}/comment?start=${start}&limit=100`
    )) as { values?: unknown[]; isLastPage?: boolean } | undefined;

    if (!data || !Array.isArray(data.values)) {
      return page === 0 ? undefined : { values: allValues, size: allValues.length };
    }

    allValues.push(...data.values);
    start += data.values.length;

    if (data.values.length === 0 || data.isLastPage) {
      break;
    }
  }

  return { values: allValues, size: allValues.length };
}

async function fetchAllChangelog(
  origin: string,
  issueKey: string,
  issueData: unknown
): Promise<unknown> {
  if (!issueData || typeof issueData !== 'object') return issueData;
  const issue = issueData as {
    changelog?: { histories?: unknown[]; total?: number; maxResults?: number };
  };
  const initialHistories = issue.changelog?.histories;
  const total = issue.changelog?.total ?? 0;

  if (!Array.isArray(initialHistories) || initialHistories.length >= total) {
    return issueData;
  }

  const allHistories: unknown[] = [...initialHistories];
  let startAt = initialHistories.length;

  for (let page = 0; page < MAX_PAGINATION_PAGES; page++) {
    const data = (await fetchJsonSafe(
      `${origin}/rest/api/3/issue/${encodeURIComponent(issueKey)}/changelog?startAt=${startAt}&maxResults=100`
    )) as { values?: unknown[]; isLast?: boolean; total?: number } | undefined;

    if (!data || !Array.isArray(data.values) || data.values.length === 0) break;
    allHistories.push(...data.values);
    startAt += data.values.length;
    if (data.isLast || (typeof data.total === 'number' && allHistories.length >= data.total)) {
      break;
    }
  }

  return {
    ...issue,
    changelog: {
      ...issue.changelog,
      histories: allHistories,
      total: Math.max(total, allHistories.length),
    },
  };
}

interface RawJiraUser {
  accountId?: string;
  displayName?: string;
  emailAddress?: string;
}

interface RawChangelogHistory {
  created?: string;
  author?: RawJiraUser;
  items?: Array<{
    field?: string;
    from?: string | null;
    fromString?: string | null;
    to?: string | null;
    toString?: string | null;
  }>;
}

interface RawSearchIssue {
  key?: string;
  changelog?: { histories?: RawChangelogHistory[] };
  fields?: {
    summary?: string;
    status?: { name?: string; statusCategory?: { key?: string } };
    priority?: { name?: string };
    issuetype?: { name?: string };
    project?: { name?: string; key?: string };
    reporter?: RawJiraUser;
    assignee?: RawJiraUser | null;
    created?: string;
    updated?: string;
    resolutiondate?: string | null;
    resolution?: { name?: string } | null;
    duedate?: string;
    labels?: string[];
    description?: unknown;
    comment?: {
      comments?: Array<{
        author?: RawJiraUser;
        body?: unknown;
        created?: string;
      }>;
    };
    worklog?: {
      worklogs?: Array<{
        author?: RawJiraUser;
        timeSpentSeconds?: number;
        started?: string;
        comment?: unknown;
      }>;
    };
    timespent?: number | null;
  };
}

function isSameJiraUser(a?: RawJiraUser | null, b?: JiraUserInfo): boolean {
  if (!a || !b) return false;
  if (a.accountId && b.accountId) return a.accountId === b.accountId;
  if (a.emailAddress && b.emailAddress) {
    return a.emailAddress.toLowerCase() === b.emailAddress.toLowerCase();
  }
  if (a.displayName && b.displayName) {
    return a.displayName.toLowerCase() === b.displayName.toLowerCase();
  }
  return false;
}

function mapRawIssueToSummary(
  issue: RawSearchIssue,
  currentUser?: JiraUserInfo
): MyTicketSummary | null {
  if (!issue.key) return null;
  const f = issue.fields ?? {};
  const descText = adfToPlainText(f.description).replace(/\s+/g, ' ').trim();
  const comments = Array.isArray(f.comment?.comments) ? f.comment.comments : [];
  const lastCommentObj = comments.length > 0 ? comments[comments.length - 1] : undefined;
  const lastCommentText = lastCommentObj
    ? adfToPlainText(lastCommentObj.body).replace(/\s+/g, ' ').trim()
    : '';
  const latestComment = lastCommentText
    ? `${lastCommentObj?.author?.displayName ?? 'User'} (${(lastCommentObj?.created ?? '').slice(0, 10)}): ${lastCommentText.slice(0, 500)}`
    : undefined;

  // User's own comments (full untruncated text for report export)
  const myCommentsRaw = currentUser
    ? comments.filter((c) => isSameJiraUser(c.author, currentUser))
    : [];
  const myComments: MyTicketComment[] = [];
  for (const c of myCommentsRaw) {
    const body = adfToPlainText(c.body).replace(/\s+/g, ' ').trim();
    if (!body) continue;
    myComments.push({
      date: c.created ?? '',
      author: c.author?.displayName ?? currentUser?.displayName ?? 'Me',
      body,
    });
  }
  const lastMyCommentObj = myComments.length > 0 ? myComments[myComments.length - 1] : undefined;
  const lastMyComment = lastMyCommentObj
    ? `(${lastMyCommentObj.date.slice(0, 10)}) ${lastMyCommentObj.body.slice(0, 220)}`
    : undefined;

  // User's own worklogs (full details)
  const worklogs = Array.isArray(f.worklog?.worklogs) ? f.worklog.worklogs : [];
  const myWorklogs: MyTicketWorklog[] = [];
  let myTimeSpentSeconds = 0;
  for (const wl of worklogs) {
    if (isSameJiraUser(wl.author, currentUser) && typeof wl.timeSpentSeconds === 'number') {
      myTimeSpentSeconds += wl.timeSpentSeconds;
      const wlComment = adfToPlainText(wl.comment).replace(/\s+/g, ' ').trim();
      myWorklogs.push({
        date: wl.started ?? '',
        minutes: Math.round(wl.timeSpentSeconds / 60),
        comment: wlComment || undefined,
      });
    }
  }

  // Current assignment check
  const isAssignedToMe = currentUser
    ? isSameJiraUser(f.assignee, currentUser)
    : undefined;

  // Changelog actions performed by current user (status transitions, escalations/handoffs, priority, resolution)
  const histories = Array.isArray(issue.changelog?.histories)
    ? [...issue.changelog.histories]
    : [];
  histories.sort((a, b) => (a.created ?? '').localeCompare(b.created ?? ''));

  const myActionsAll: MyTicketAction[] = [];
  let escalatedTo: string | undefined;
  let escalatedAt: string | undefined;

  for (const h of histories) {
    const items = Array.isArray(h.items) ? h.items : [];
    const date = h.created ?? '';
    const authoredByMe = isSameJiraUser(h.author, currentUser);

    for (const item of items) {
      const field = (item.field ?? '').toLowerCase();
      const fromVal = item.fromString ?? 'Unassigned';
      const toVal = item.toString ?? 'Unassigned';

      // Track escalation / handoff away from current user (whether performed by me or reassigned away by a lead)
      if (field === 'assignee' && currentUser) {
        const myId = currentUser.accountId;
        const myName = currentUser.displayName?.toLowerCase();
        const fromIsMe =
          (myId && item.from === myId) ||
          (myName && (item.fromString ?? '').toLowerCase() === myName);
        const toIsMe =
          (myId && item.to === myId) ||
          (myName && (item.toString ?? '').toLowerCase() === myName);

        if (fromIsMe && !toIsMe && item.toString) {
          escalatedTo = item.toString;
          escalatedAt = date;
          if (authoredByMe) {
            myActionsAll.push({
              date,
              type: 'escalation',
              detail: `Reassigned ${fromVal} -> ${toVal}`,
            });
          }
          continue;
        }
        if (authoredByMe && !toIsMe && item.toString) {
          escalatedTo = item.toString;
          escalatedAt = date;
          myActionsAll.push({
            date,
            type: 'escalation',
            detail: `Assigned ${fromVal} -> ${toVal}`,
          });
          continue;
        }
      }

      if (!authoredByMe) continue;

      if (field === 'status') {
        myActionsAll.push({
          date,
          type: 'status',
          detail: `Status ${item.fromString ?? '?'} -> ${item.toString ?? '?'}`,
        });
      } else if (field === 'priority') {
        myActionsAll.push({
          date,
          type: 'priority',
          detail: `Priority ${item.fromString ?? '?'} -> ${item.toString ?? '?'}`,
        });
      } else if (field === 'resolution') {
        myActionsAll.push({
          date,
          type: 'resolution',
          detail: `Resolution -> ${item.toString ?? 'Cleared'}`,
        });
      }
    }
  }

  // If currently reassigned to me, clear stale escalation flag
  if (isAssignedToMe) {
    escalatedTo = undefined;
    escalatedAt = undefined;
  }

  // Keep ALL actions (zero truncation for report export)
  const myActions = myActionsAll;

  return {
    key: issue.key,
    summary: f.summary ?? '(No summary)',
    status: f.status?.name ?? 'Unknown',
    priority: f.priority?.name ?? '',
    issueType: f.issuetype?.name ?? '',
    project: f.project?.name ?? f.project?.key ?? '',
    reporter: f.reporter?.displayName ?? '',
    assignee: f.assignee?.displayName ?? undefined,
    created: f.created ?? '',
    updated: f.updated ?? '',
    resolution: f.resolution?.name ?? undefined,
    resolvedAt: f.resolutiondate ?? undefined,
    dueDate: f.duedate ?? undefined,
    labels: Array.isArray(f.labels) ? f.labels.map(String) : [],
    descriptionPreview: descText ? descText.slice(0, 1500) : undefined,
    latestComment,
    isAssignedToMe,
    escalatedTo,
    escalatedAt,
    myCommentCount: myCommentsRaw.length,
    lastMyComment,
    myComments: myComments.length > 0 ? myComments : undefined,
    myTimeSpentSeconds,
    myWorklogs: myWorklogs.length > 0 ? myWorklogs : undefined,
    myActions: myActions.length > 0 ? myActions : undefined,
  };
}

function buildMyTicketsStats(tickets: MyTicketSummary[]): MyTicketsStats {
  const stats: MyTicketsStats = {
    totalTouched: tickets.length,
    currentlyAssigned: 0,
    resolvedCount: 0,
    openCount: 0,
    escalatedOrReassignedCount: 0,
    myCommentsCount: 0,
    myTransitionsCount: 0,
    myWorklogMinutes: 0,
    escalatedToBreakdown: {},
    byStatus: {},
    byPriority: {},
    byProject: {},
    byIssueType: {},
  };

  let totalSeconds = 0;
  for (const t of tickets) {
    if (t.isAssignedToMe) stats.currentlyAssigned++;

    const statusLower = t.status.toLowerCase();
    const isResolved =
      Boolean(t.resolvedAt) ||
      Boolean(t.resolution) ||
      /\b(resolved|closed|done|archived|completed)\b/.test(statusLower);
    if (isResolved) {
      stats.resolvedCount++;
    } else {
      stats.openCount++;
    }

    if (t.escalatedTo) {
      stats.escalatedOrReassignedCount++;
      stats.escalatedToBreakdown[t.escalatedTo] =
        (stats.escalatedToBreakdown[t.escalatedTo] ?? 0) + 1;
    }

    stats.myCommentsCount += t.myCommentCount ?? 0;
    stats.myTransitionsCount += (t.myActions ?? []).filter((a) => a.type === 'status').length;
    totalSeconds += t.myTimeSpentSeconds ?? 0;

    const statusKey = t.status || 'Unknown';
    stats.byStatus[statusKey] = (stats.byStatus[statusKey] ?? 0) + 1;
    if (t.priority) {
      stats.byPriority[t.priority] = (stats.byPriority[t.priority] ?? 0) + 1;
    }
    if (t.project) {
      stats.byProject[t.project] = (stats.byProject[t.project] ?? 0) + 1;
    }
    if (t.issueType) {
      stats.byIssueType[t.issueType] = (stats.byIssueType[t.issueType] ?? 0) + 1;
    }
  }

  stats.myWorklogMinutes = Math.round(totalSeconds / 60);
  return stats;
}

function buildMyTicketsJqlCandidates(timeframe: MyTicketsTimeframe): string[] {
  const timeClauseMap: Record<MyTicketsTimeframe, string> = {
    '7d': 'updated >= -7d',
    '30d': 'updated >= -30d',
    '90d': 'updated >= -90d',
    all: '',
  };
  const timeClause = timeClauseMap[timeframe] ?? 'updated >= -30d';
  const withTime = (base: string) =>
    `${base}${timeClause ? ` AND ${timeClause}` : ''} ORDER BY updated DESC`;

  return [
    withTime(
      '(assignee = currentUser() OR assignee WAS currentUser() OR assignee CHANGED BY currentUser() OR status CHANGED BY currentUser() OR worklogAuthor = currentUser())'
    ),
    withTime(
      '(assignee = currentUser() OR assignee WAS currentUser() OR status CHANGED BY currentUser())'
    ),
    withTime('(assignee = currentUser() OR assignee WAS currentUser())'),
    withTime('assignee = currentUser()'),
  ];
}

const MAX_MY_TICKETS_PAGES = 20;

async function collectMyTickets(
  maxTickets = 1000,
  timeframe: MyTicketsTimeframe = '30d'
): Promise<JiraCollectMyTicketsResponse> {
  const origin = window.location.origin;

  const myselfData = await fetchJsonSafe(`${origin}/rest/api/3/myself`);
  let currentUser: JiraUserInfo | undefined;
  if (myselfData && typeof myselfData === 'object') {
    const m = myselfData as JiraUserInfo;
    currentUser = {
      accountId: m.accountId,
      displayName: m.displayName,
      emailAddress: m.emailAddress,
    };
  }

  const jqlCandidates = buildMyTicketsJqlCandidates(timeframe);
  const fields = [
    'summary',
    'status',
    'priority',
    'issuetype',
    'project',
    'reporter',
    'assignee',
    'created',
    'updated',
    'resolutiondate',
    'resolution',
    'duedate',
    'labels',
    'description',
    'comment',
    'worklog',
    'timespent',
  ];

  let collected: MyTicketSummary[] = [];
  let totalCount = 0;

  for (const jql of jqlCandidates) {
    collected = [];
    totalCount = 0;
    let usedModernEndpoint = true;
    let jqlRejected = false;

    // Try modern Jira Cloud /rest/api/3/search/jql endpoint with nextPageToken pagination
    let nextPageToken: string | undefined;
    for (let page = 0; page < MAX_MY_TICKETS_PAGES && collected.length < maxTickets; page++) {
      let res: Response;
      try {
        res = await fetch(`${origin}/rest/api/3/search/jql`, {
          method: 'POST',
          credentials: 'include',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            jql,
            fields,
            expand: 'changelog',
            maxResults: Math.min(100, maxTickets - collected.length),
            ...(nextPageToken ? { nextPageToken } : {}),
          }),
        });
      } catch {
        usedModernEndpoint = false;
        break;
      }

      if (res.status === 404 || res.status === 405 || res.status === 410) {
        usedModernEndpoint = false;
        break;
      }
      if (res.status === 400) {
        jqlRejected = true;
        break;
      }
      if (!res.ok) {
        throw new Error(`Failed to fetch your Jira activity (HTTP ${res.status}).`);
      }

      const data = (await res.json()) as {
        issues?: RawSearchIssue[];
        nextPageToken?: string;
        isLast?: boolean;
        total?: number;
      };
      const issues = Array.isArray(data.issues) ? data.issues : [];
      for (const issue of issues) {
        const mapped = mapRawIssueToSummary(issue, currentUser);
        if (mapped) collected.push(mapped);
      }
      totalCount = typeof data.total === 'number' ? data.total : collected.length;
      nextPageToken = data.nextPageToken;
      if (data.isLast || !nextPageToken || issues.length === 0) {
        break;
      }
    }

    if (jqlRejected) continue;

    // Fallback to legacy /rest/api/3/search with startAt pagination if modern endpoint unavailable
    if (!usedModernEndpoint) {
      let startAt = 0;
      for (let page = 0; page < MAX_MY_TICKETS_PAGES && collected.length < maxTickets; page++) {
        const url = `${origin}/rest/api/3/search?jql=${encodeURIComponent(jql)}&startAt=${startAt}&maxResults=${Math.min(100, maxTickets - collected.length)}&expand=changelog&fields=${encodeURIComponent(fields.join(','))}`;
        const res = await fetch(url, {
          credentials: 'include',
          headers: { Accept: 'application/json' },
        });
        if (res.status === 400) {
          jqlRejected = true;
          break;
        }
        if (!res.ok) {
          throw new Error(`Failed to fetch your Jira activity (HTTP ${res.status}).`);
        }
        const data = (await res.json()) as {
          issues?: RawSearchIssue[];
          total?: number;
        };
        const issues = Array.isArray(data.issues) ? data.issues : [];
        for (const issue of issues) {
          const mapped = mapRawIssueToSummary(issue, currentUser);
          if (mapped) collected.push(mapped);
        }
        totalCount = typeof data.total === 'number' ? data.total : collected.length;
        startAt += issues.length;
        if (issues.length === 0 || startAt >= totalCount) {
          break;
        }
      }
    }

    if (!jqlRejected) break;
  }

  const stats = buildMyTicketsStats(collected);
  const myTickets: MyTicketsContext = {
    siteOrigin: origin,
    timeframe,
    currentUser,
    totalCount: Math.max(totalCount, collected.length),
    capturedAt: Date.now(),
    stats,
    tickets: collected,
  };

  return { ok: true, myTickets };
}

async function collectTicketContext(lightweight = false): Promise<JiraCollectContextResponse> {
  resetBuffersIfIssueChanged();

  const issueKey = findIssueKey();
  const origin = window.location.origin;

  let restIssue: unknown | undefined;
  let restComments: unknown | undefined;
  let jsmRequest: unknown | undefined;
  let currentUser: JiraUserInfo | undefined;

  if (issueKey && lightweight) {
    // Fast path for Instant templates & AI email follow-ups (<300ms, no pagination/images)
    const [issueMeta, myselfData] = await Promise.all([
      fetchJsonSafe(
        `${origin}/rest/api/3/issue/${encodeURIComponent(issueKey)}?fields=summary,reporter`
      ),
      fetchJsonSafe(`${origin}/rest/api/3/myself`),
    ]);
    restIssue = issueMeta;
    const fields = (issueMeta as { fields?: { reporter?: JiraUserInfo } } | undefined)?.fields;
    if (!fields?.reporter?.emailAddress) {
      jsmRequest = await fetchJsonSafe(
        `${origin}/rest/servicedeskapi/request/${encodeURIComponent(issueKey)}`
      );
    }
    if (myselfData && typeof myselfData === 'object') {
      const m = myselfData as JiraUserInfo;
      currentUser = {
        accountId: m.accountId,
        displayName: m.displayName,
        emailAddress: m.emailAddress,
      };
    }

    const domFallback = scrapeDomFallback();
    const restFields = (
      restIssue as { fields?: { summary?: string; reporter?: JiraUserInfo } } | undefined
    )?.fields;
    const jsmReporter = (jsmRequest as { reporter?: JiraUserInfo } | undefined)?.reporter;
    const reporter: JiraUserInfo | undefined =
      restFields?.reporter || jsmReporter
        ? {
            accountId: restFields?.reporter?.accountId ?? jsmReporter?.accountId,
            displayName: restFields?.reporter?.displayName ?? jsmReporter?.displayName,
            emailAddress: restFields?.reporter?.emailAddress ?? jsmReporter?.emailAddress,
          }
        : undefined;

    return {
      ok: true,
      context: {
        issueKey,
        issueSummary: restFields?.summary ?? domFallback.summary,
        pageUrl: window.location.href,
        pageTitle: document.title,
        capturedAt: Date.now(),
        currentUser,
        reporter,
        domFallback,
        httpResponses: [],
        images: [],
      },
      imagesPayload: [],
      extraMediaUrls: [],
    };
  }

  if (issueKey) {
    const [rawIssueData, commentsData, jsmData, jsmCommentsData, remoteLinksData, myselfData] =
      await Promise.all([
        fetchJsonSafe(
          `${origin}/rest/api/3/issue/${encodeURIComponent(issueKey)}?expand=renderedFields,changelog,transitions,names`
        ),
        fetchAllIssueComments(origin, issueKey),
        fetchJsonSafe(
          `${origin}/rest/servicedeskapi/request/${encodeURIComponent(issueKey)}?expand=participant,status,sla,requestType,serviceDesk`
        ),
        fetchAllJsmComments(origin, issueKey),
        fetchJsonSafe(
          `${origin}/rest/api/3/issue/${encodeURIComponent(issueKey)}/remotelink`
        ),
        fetchJsonSafe(`${origin}/rest/api/3/myself`),
      ]);
    restIssue = await fetchAllChangelog(origin, issueKey, rawIssueData);
    restComments = commentsData;
    jsmRequest = jsmData;
    if (myselfData && typeof myselfData === 'object') {
      const m = myselfData as JiraUserInfo;
      currentUser = {
        accountId: m.accountId,
        displayName: m.displayName,
        emailAddress: m.emailAddress,
      };
    }

    // Seed synthetic HTTP entries from live REST calls so zero page refresh is ever required
    const pushSynthetic = (path: string, body: unknown, opName: string) => {
      if (body === undefined) return;
      const entry: CapturedHttpEntry = {
        id: `rest-${opName}-${Date.now()}`,
        url: `${origin}${path}`,
        method: 'GET',
        status: 200,
        timestamp: Date.now(),
        operationName: opName,
        contentType: 'application/json',
        body,
      };
      const key = buildHttpDedupKey(entry);
      if (!capturedHttp.has(key)) {
        capturedHttp.set(key, entry);
      }
    };

    pushSynthetic(
      `/rest/api/3/issue/${encodeURIComponent(issueKey)}`,
      restIssue,
      'restIssue'
    );
    pushSynthetic(
      `/rest/api/3/issue/${encodeURIComponent(issueKey)}/comment`,
      commentsData,
      'restComments'
    );
    pushSynthetic(
      `/rest/servicedeskapi/request/${encodeURIComponent(issueKey)}`,
      jsmData,
      'jsmRequest'
    );
    pushSynthetic(
      `/rest/servicedeskapi/request/${encodeURIComponent(issueKey)}/comment`,
      jsmCommentsData,
      'jsmComments'
    );
    pushSynthetic(
      `/rest/api/3/issue/${encodeURIComponent(issueKey)}/remotelink`,
      remoteLinksData,
      'remoteLinks'
    );
  }

  // Scan visible DOM <img> tags for ticket content images (ignoring small icons & avatars)
  const domImages = document.querySelectorAll('img[src]');
  for (const imgEl of domImages) {
    const src = (imgEl as HTMLImageElement).currentSrc || imgEl.getAttribute('src') || '';
    if (!src) continue;
    const w = (imgEl as HTMLImageElement).naturalWidth || imgEl.clientWidth || 0;
    const h = (imgEl as HTMLImageElement).naturalHeight || imgEl.clientHeight || 0;
    if ((w > 0 && w < 32) || (h > 0 && h < 32)) continue;
    addMediaUrl(src);
  }

  const imagesMeta: TicketImageMeta[] = [];
  const imagesPayload: TicketImagePayload[] = [];
  const coveredUuids = new Set<string>();
  const coveredFilenames = new Set<string>();

  // 1. Fetch image attachments directly from Jira REST issue payload (same-origin cookies)
  const fields = (restIssue as { fields?: { attachment?: JiraAttachment[] } } | undefined)?.fields;
  const attachments = Array.isArray(fields?.attachment) ? fields.attachment : [];

  for (const att of attachments) {
    if (!att.content || !att.mimeType?.toLowerCase().startsWith('image/')) continue;
    try {
      const res = await fetch(att.content, { credentials: 'include' });
      if (!res.ok) continue;
      const blob = await res.blob();
      const processed = await optimizeAndThumbnailImage(blob, att.mimeType);
      const filename = att.filename || `attachment-${att.id ?? imagesPayload.length + 1}.png`;
      const meta: TicketImageMeta = {
        id: `att-${att.id ?? imagesPayload.length + 1}`,
        filename,
        mimeType: processed.finalMime,
        size: processed.finalSize,
        source: 'attachment',
        sourceUrl: att.content,
        thumbnailDataUrl: processed.thumbnailDataUrl,
      };
      imagesMeta.push(meta);
      imagesPayload.push({ ...meta, dataUrl: processed.dataUrl });
      coveredFilenames.add(filename.toLowerCase());
      const uuid = extractMediaFileUuid(att.content);
      if (uuid) coveredUuids.add(uuid);
    } catch {
      // If same-origin fetch fails, expose URL for service worker fallback
      addMediaUrl(att.content);
    }
  }

  // 2. Collect extra cross-origin media-cdn.atlassian.com URLs not yet fetched via attachments
  const extraMediaUrls: string[] = [];
  const hasRestAttachments = imagesPayload.length > 0;
  for (const [key, url] of capturedMediaUrls.entries()) {
    if (coveredUuids.has(key)) continue;
    // Skip duplicate media-cdn entries if we're already returning attachment images that correspond to the same UUID
    // Always pass unique media-cdn URLs so the service worker can fetch any inline screenshots missing from attachments
    if (!hasRestAttachments || !url.includes('mode=crop')) {
      extraMediaUrls.push(url);
    }
  }

  const domFallback = scrapeDomFallback();
  const restFields = (
    restIssue as
      | { fields?: { summary?: string; reporter?: JiraUserInfo } }
      | undefined
  )?.fields;
  const jsmReporter = (
    jsmRequest as { reporter?: JiraUserInfo } | undefined
  )?.reporter;

  const reporter: JiraUserInfo | undefined =
    restFields?.reporter || jsmReporter
      ? {
          accountId: restFields?.reporter?.accountId ?? jsmReporter?.accountId,
          displayName: restFields?.reporter?.displayName ?? jsmReporter?.displayName,
          emailAddress: restFields?.reporter?.emailAddress ?? jsmReporter?.emailAddress,
        }
      : undefined;

  const issueSummary = restFields?.summary ?? domFallback.summary;

  const context: JiraTicketContext = {
    issueKey,
    issueSummary,
    pageUrl: window.location.href,
    pageTitle: document.title,
    capturedAt: Date.now(),
    currentUser,
    reporter,
    restIssue,
    restComments,
    jsmRequest,
    domFallback,
    httpResponses: Array.from(capturedHttp.values()),
    images: imagesMeta,
  };

  return {
    ok: true,
    context,
    imagesPayload,
    extraMediaUrls,
  };
}

function waitMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function findCommentTab(container: Element, tabIndex: 0 | 1): HTMLElement | null {
  const id = tabIndex === 0 ? '#comment-editor-container-tabs-0' : '#comment-editor-container-tabs-1';
  const byId = container.querySelector(id);
  if (byId instanceof HTMLElement) return byId;

  const pos = tabIndex === 0 ? '1' : '2';
  const byPos = container.querySelector(
    `[role="tablist"] [role="tab"][aria-posinset="${pos}"]`
  );
  if (byPos instanceof HTMLElement) return byPos;

  const tabs = container.querySelectorAll('[role="tablist"] [role="tab"]');
  if (tabs.length > tabIndex && tabs[tabIndex] instanceof HTMLElement) {
    return tabs[tabIndex] as HTMLElement;
  }

  return null;
}

function findCommentEditor(container: Element): HTMLElement | null {
  const byId = container.querySelector('#ak-editor-textarea[contenteditable="true"]');
  if (byId instanceof HTMLElement) return byId;

  const byClass = container.querySelector('.ProseMirror[contenteditable="true"]');
  if (byClass instanceof HTMLElement) return byClass;

  return null;
}

function clearAndFocusEditor(editor: HTMLElement): void {
  editor.focus();
  const selection = window.getSelection();
  if (selection) {
    const range = document.createRange();
    range.selectNodeContents(editor);
    selection.removeAllRanges();
    selection.addRange(range);
    try {
      document.execCommand('delete', false);
    } catch {
      // ignore
    }
  }
}

function dispatchRichPaste(editor: HTMLElement, html: string, plainText: string): boolean {
  try {
    const dt = new DataTransfer();
    if (html) dt.setData('text/html', html);
    dt.setData('text/plain', plainText);
    const event = new ClipboardEvent('paste', {
      clipboardData: dt,
      bubbles: true,
      cancelable: true,
    });
    editor.dispatchEvent(event);
    return true;
  } catch {
    return false;
  }
}

function readEditorUserText(editor: HTMLElement): string {
  const clone = editor.cloneNode(true) as HTMLElement;
  const placeholders = clone.querySelectorAll(
    '.placeholder-decoration, [data-testid="placeholder-test-id"]'
  );
  for (const ph of placeholders) {
    ph.remove();
  }
  return (clone.innerText || clone.textContent || '').trim();
}

function selectAllInEditor(editor: HTMLElement): void {
  editor.focus();
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(editor);
  selection.removeAllRanges();
  selection.addRange(range);
}

function placeCaretAtStart(editor: HTMLElement): void {
  editor.focus();
  const selection = window.getSelection();
  if (!selection) return;
  const target = editor.querySelector('p') ?? editor;
  const range = document.createRange();
  range.selectNodeContents(target);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
}

function placeCaretAtEnd(editor: HTMLElement): void {
  editor.focus();
  const selection = window.getSelection();
  if (!selection) return;
  const range = document.createRange();
  range.selectNodeContents(editor);
  range.collapse(false);
  selection.removeAllRanges();
  selection.addRange(range);
}

/**
 * Selects Jira's "Reply to customer" tab using ONLY structural HTML selectors
 * (never text/title), inserts formatted HTML with an automatic customer @mention
 * based on the reporter's accountId/email, and leaves the Save button unclicked.
 */
async function fillCustomerReply(
  payload: Extract<BackgroundToJiraMessage, { type: 'JIRA_FILL_CUSTOMER_REPLY' }>
): Promise<JiraFillCustomerReplyResponse> {
  const container = document.querySelector('[data-testid="issue.activity.comment"]');
  if (!container) {
    return {
      ok: false,
      tabSelected: false,
      mentionInserted: false,
      filled: false,
      error: 'Could not find the Jira comment container ([data-testid="issue.activity.comment"]).',
    };
  }

  // Scroll the comment section into view so Jira mounts its interactive editor
  try {
    container.scrollIntoView({ behavior: 'instant', block: 'center' });
  } catch {
    // ignore
  }

  // 1. Open editor & select target tab (tabIndex 0 = Add internal note, 1 = Reply to customer)
  const targetTabIndex: 0 | 1 = payload.tabIndex ?? 1;
  const includeMention = payload.includeMention ?? true;
  let replyTab = findCommentTab(container, targetTabIndex);
  let editor = findCommentEditor(container);

  if (!replyTab && !editor) {
    // Strictly never click Save or Cancel buttons — only open the collapsed reply editor
    const collapsedTrigger =
      container.querySelector('[data-testid*="comment-base"] [role="button"]') ||
      container.querySelector('[role="textbox"]') ||
      container.querySelector(
        'button:not([data-testid="comment-save-button"]):not([data-testid="comment-cancel-button"])'
      );
    if (
      collapsedTrigger instanceof HTMLElement &&
      collapsedTrigger.getAttribute('data-testid') !== 'comment-save-button' &&
      collapsedTrigger.getAttribute('data-testid') !== 'comment-cancel-button'
    ) {
      collapsedTrigger.click();
    }
  }

  const openDeadline = Date.now() + 3000;
  while (Date.now() < openDeadline && (!replyTab || !editor)) {
    await waitMs(150);
    replyTab = findCommentTab(container, targetTabIndex);
    if (replyTab && replyTab.getAttribute('aria-selected') !== 'true') {
      replyTab.click();
      await waitMs(250);
    }
    editor = findCommentEditor(container);
  }

  let tabSelected = false;
  if (replyTab) {
    if (replyTab.getAttribute('aria-selected') !== 'true') {
      replyTab.click();
      await waitMs(350);
    }
    tabSelected = replyTab.getAttribute('aria-selected') === 'true';
    editor = findCommentEditor(container);
  }

  if (editor && !editor.isConnected) {
    editor = findCommentEditor(container);
  }

  if (!editor) {
    return {
      ok: false,
      tabSelected,
      mentionInserted: false,
      filled: false,
      error: 'Could not open Jira ProseMirror editor (#ak-editor-textarea).',
    };
  }

  // Internal notes: paste clean formatted HTML directly without @mentioning customer
  if (!includeMention) {
    if (!editor.isConnected) {
      editor = findCommentEditor(container);
    }
    if (!editor) {
      return {
        ok: false,
        tabSelected,
        mentionInserted: false,
        filled: false,
        error: 'Could not find connected Jira ProseMirror editor (#ak-editor-textarea).',
      };
    }

    editor.click();
    editor.focus();
    // Avoid execCommand('delete') on an empty placeholder editor, which can detach ProseMirror selection
    if (readEditorUserText(editor).length > 0) {
      clearAndFocusEditor(editor);
    } else {
      placeCaretAtStart(editor);
    }
    await waitMs(120);

    // Attempt 1: direct rich HTML paste
    dispatchRichPaste(editor, payload.html, payload.plainText);
    await waitMs(250);

    // Attempt 2: wake ProseMirror with a space + InputEvent, select all, then retry rich HTML paste
    if (readEditorUserText(editor).length === 0) {
      placeCaretAtStart(editor);
      try {
        document.execCommand('insertText', false, ' ');
      } catch {
        // ignore
      }
      editor.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertText',
          data: ' ',
        })
      );
      await waitMs(100);
      selectAllInEditor(editor);
      dispatchRichPaste(editor, payload.html, payload.plainText);
      await waitMs(250);
    }

    // Attempt 3: execCommand('insertHTML') fallback only if both rich pastes failed
    if (readEditorUserText(editor).length === 0) {
      editor.focus();
      try {
        document.execCommand('insertHTML', false, payload.html);
      } catch {
        // ignore
      }
      editor.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertFromPaste',
        })
      );
      await waitMs(150);
    }

    // Attempt 4: plain text fallback
    if (readEditorUserText(editor).length === 0) {
      editor.focus();
      try {
        document.execCommand('insertText', false, payload.plainText);
      } catch {
        // ignore
      }
      editor.dispatchEvent(
        new InputEvent('input', {
          bubbles: true,
          cancelable: true,
          inputType: 'insertText',
          data: payload.plainText,
        })
      );
      await waitMs(150);
    }

    const filled = readEditorUserText(editor).length > 0;
    return {
      ok: filled,
      tabSelected,
      mentionInserted: false,
      filled,
      error: filled ? undefined : 'Editor did not accept the formatted internal note.',
    };
  }

  // 2. Primary strategy: paste formatted HTML containing native Atlaskit mention node
  const reporter = payload.reporter;
  const mentionLabel = reporter?.displayName || reporter?.emailAddress || 'Customer';
  let mentionInserted = false;

  clearAndFocusEditor(editor);
  await waitMs(80);

  if (reporter?.accountId) {
    const mentionHtml = payload.html
      .replace(MENTION_ID_PLACEHOLDER, reporter.accountId)
      .replace(MENTION_NAME_PLACEHOLDER, mentionLabel);
    dispatchRichPaste(editor, mentionHtml, payload.plainText);
    await waitMs(250);

    const parsedMention = editor.querySelector(
      '[data-mention-id], .mentionView-content-wrap, [data-node-type="mention"]'
    );
    mentionInserted = Boolean(parsedMention);
  }

  // 3. Fallback strategy: interactive `@email` picker if ProseMirror stripped the HTML mention span
  const mentionQuery = reporter?.emailAddress || reporter?.displayName || '';
  if (!mentionInserted && mentionQuery) {
    clearAndFocusEditor(editor);
    await waitMs(80);

    try {
      document.execCommand('insertText', false, `${payload.greetingPrefix}@${mentionQuery}`);
    } catch {
      editor.textContent = `${payload.greetingPrefix}@${mentionQuery}`;
    }
    editor.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data: `@${mentionQuery}`,
      })
    );

    // Wait for Atlaskit mention typeahead popup
    const popupSelectors = [
      '[data-editor-popup="true"] [role="option"]',
      '[data-testid*="mention" i] [role="option"]',
      '[role="listbox"] [role="option"]',
    ];
    let picked = false;
    const popupDeadline = Date.now() + 2500;
    while (Date.now() < popupDeadline && !picked) {
      await waitMs(150);
      for (const sel of popupSelectors) {
        const options = Array.from(document.querySelectorAll(sel));
        if (options.length === 0) continue;

        const match =
          (reporter?.accountId &&
            options.find((o) =>
              o.getAttribute('data-mention-id') === reporter.accountId ||
              o.getAttribute('id')?.includes(reporter.accountId!)
            )) ||
          (reporter?.emailAddress &&
            options.find((o) =>
              (o.textContent || '').toLowerCase().includes(reporter.emailAddress!.toLowerCase())
            )) ||
          options[0];

        if (match instanceof HTMLElement) {
          match.click();
          picked = true;
          mentionInserted = true;
          break;
        }
      }
    }

    if (!picked) {
      // Fallback: if popup didn't match, press Enter once
      editor.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          which: 13,
          bubbles: true,
          cancelable: true,
        })
      );
    }

    await waitMs(220);
    placeCaretAtEnd(editor);
    dispatchRichPaste(editor, payload.bodyAfterMentionHtml, payload.bodyAfterMentionPlain);
    await waitMs(150);
  } else if (!reporter?.accountId && !mentionQuery) {
    // No reporter info available — still paste clean formatted template
    const fallbackHtml = payload.html
      .replace(MENTION_ID_PLACEHOLDER, '')
      .replace(MENTION_NAME_PLACEHOLDER, mentionLabel);
    dispatchRichPaste(editor, fallbackHtml, payload.plainText);
    await waitMs(150);
  }

  const finalText = (editor.innerText || editor.textContent || '').trim();
  const filled = finalText.length > 0;

  return {
    ok: filled,
    tabSelected,
    mentionInserted,
    filled,
    error: filled ? undefined : 'Editor did not accept the formatted email content.',
  };
}

function install(): void {
  const win = window as BridgeWindow;
  if (win[BRIDGE_FLAG]) return;
  win[BRIDGE_FLAG] = true;

  listenToInterceptor();

  chrome.runtime.onMessage.addListener(
    (
      message: BackgroundToJiraMessage,
      _sender,
      sendResponse: (response: unknown) => void
    ) => {
      if (!message || typeof message !== 'object') return false;

      if (message.type === 'JIRA_COLLECT_CONTEXT') {
        collectTicketContext(Boolean(message.lightweight))
          .then((res) => sendResponse(res))
          .catch((err: unknown) =>
            sendResponse({
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            })
          );
        return true;
      }

      if (message.type === 'JIRA_COLLECT_MY_TICKETS') {
        collectMyTickets(message.maxTickets ?? 1000, message.timeframe ?? '30d')
          .then((res) => sendResponse(res))
          .catch((err: unknown) =>
            sendResponse({
              ok: false,
              error: err instanceof Error ? err.message : String(err),
            })
          );
        return true;
      }

      if (message.type === 'JIRA_FILL_CUSTOMER_REPLY') {
        fillCustomerReply(message)
          .then((res) => sendResponse(res))
          .catch((err: unknown) =>
            sendResponse({
              ok: false,
              tabSelected: false,
              mentionInserted: false,
              filled: false,
              error: err instanceof Error ? err.message : String(err),
            })
          );
        return true;
      }

      return false;
    }
  );
}

install();
