import type { CapturedHttpEntry, JiraTicketContext, MyTicketsContext } from './types';

export const INLINE_CONTEXT_LIMIT = 20_000;
export const FULL_CONTEXT_MAX_CHARS = 500_000;

const ISSUE_KEY_PATTERN = /\b([A-Z][A-Z0-9_]+-\d+)\b/;

/**
 * Extracts a Jira issue key (e.g. MSS-2343) from standard Jira Cloud / JSM URLs.
 */
export function extractJiraIssueKey(url: string): string | null {
  if (!url) return null;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  // Only treat Atlassian Cloud hosts (or relative-like valid URLs with jira paths) as Jira
  if (!parsed.hostname.endsWith('.atlassian.net')) {
    return null;
  }

  // Check query param: ?selectedIssue=MSS-2343
  const selectedIssue = parsed.searchParams.get('selectedIssue');
  if (selectedIssue && ISSUE_KEY_PATTERN.test(selectedIssue.toUpperCase())) {
    const match = selectedIssue.toUpperCase().match(ISSUE_KEY_PATTERN);
    return match ? match[1] : null;
  }

  // Check common Jira Cloud paths: /browse/MSS-2343, /issues/MSS-2343, /queues/.../MSS-2343
  const pathPatterns = [
    /\/browse\/([A-Z][A-Z0-9_]+-\d+)/i,
    /\/issues\/([A-Z][A-Z0-9_]+-\d+)/i,
    /\/projects\/[^/]+\/queues\/[^/]+\/([A-Z][A-Z0-9_]+-\d+)/i,
    /\/servicedesk\/[^/]+\/queues\/[^/]+\/([A-Z][A-Z0-9_]+-\d+)/i,
  ];

  for (const re of pathPatterns) {
    const match = parsed.pathname.match(re);
    if (match) return match[1].toUpperCase();
  }

  return null;
}

const EXCLUDED_HTTP_SUBSTRINGS = [
  '/rest/internal/2/log/',
  '/rest/internal/2/mauTag/',
  '/rest/internal/latest/frontendconfig/',
  '/rest/internal/3/incomingMailServers/',
  '/rest/frontend/1/spawrmcontext',
  '/rest/webResources/',
  '/rest/atlassian-connect/latest/addon-access',
  '/rest/atlassian-connect/latest/addons-baseurl',
  '/rest/api/latest/user/properties/',
  '/rest/servicedesk/1/customdomain',
  '/rest/servicedesk/onboarding/',
  '/universal_avatar/',
  '/gateway/api/gasv3/',
  '/gateway/api/session/heartbeat',
  '/gateway/api/post-office/',
  '/gateway/api/tap-delivery/',
  '/gateway/api/reactions/',
  '/gateway/api/graphql/subscriptions',
  '/gateway/api/jsm/ops/web/',
  '/gateway/api/jsm/assets/workspace/',
  '/gateway/api/jsd/escalator/',
];

const EXCLUDED_GRAPHQL_OPERATIONS = new Set([
  'Nav4ProjectsContentQuery',
  'editionAwarenessQuery',
  'UserSegmentationRedirectEntryQuery',
  'rootUiModificationsQuery',
  'AddDesignButtonQuery',
  'doFetchWithGraphQLErrorsTrackingQuery',
  'link_datasource_tenantContext',
  'link_datasource_unitSettings',
]);

const INCLUDED_HTTP_PREFIXES = [
  '/gateway/api/graphql/pq/',
  '/gateway/api/graphql',
  '/rest/gira/1/',
  '/rest/api/',
  '/rest/agile/',
  '/rest/servicedesk/',
  '/rest/servicedeskapi/',
  '/rest/dev-status/',
];

/**
 * Extracts a GraphQL operationName from either URL query string or POST JSON payload.
 */
export function extractGraphqlOperationName(url: string, requestBody?: unknown): string | undefined {
  try {
    const parsed = new URL(url);
    const op = parsed.searchParams.get('operation');
    if (op) return op;
  } catch {
    // ignore malformed URL
  }

  if (typeof requestBody === 'string' && requestBody.trim().startsWith('{')) {
    try {
      const obj = JSON.parse(requestBody) as { operationName?: unknown };
      if (typeof obj.operationName === 'string' && obj.operationName) {
        return obj.operationName;
      }
    } catch {
      // ignore non-JSON body
    }
  } else if (typeof requestBody === 'string' && requestBody.trim().startsWith('[')) {
    try {
      const arr = JSON.parse(requestBody) as Array<{ operationName?: unknown }>;
      const names = arr
        .map((item) => (typeof item?.operationName === 'string' ? item.operationName : ''))
        .filter(Boolean);
      if (names.length > 0) return names.join(',');
    } catch {
      // ignore
    }
  } else if (requestBody && typeof requestBody === 'object') {
    const obj = requestBody as { operationName?: unknown };
    if (typeof obj.operationName === 'string' && obj.operationName) {
      return obj.operationName;
    }
  }

  return undefined;
}

/**
 * Returns true if the URL is a meaningful Jira Cloud / JSM ticket data endpoint
 * (based on observed `acloud-asia.atlassian.net.har` traffic), filtering out
 * telemetry, UI chrome, logging, and navigation noise.
 */
export function isRelevantJiraHttpUrl(url: string, operationName?: string): boolean {
  if (!url) return false;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname;

  // Special case: Atlassian Media metadata endpoint seen in HAR
  if (host === 'api.media.atlassian.com' && path.startsWith('/items')) {
    return true;
  }

  if (!host.endsWith('.atlassian.net')) {
    return false;
  }

  // Filter out static files
  if (/\.(js|css|png|jpg|jpeg|gif|svg|webp|woff2?|ico|map)$/i.test(path)) {
    return false;
  }

  for (const excluded of EXCLUDED_HTTP_SUBSTRINGS) {
    if (path.includes(excluded)) return false;
  }

  // Filter out noisy GraphQL operations
  const op = operationName ?? extractGraphqlOperationName(url);
  if (op) {
    const parts = op.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0 && parts.every((p) => EXCLUDED_GRAPHQL_OPERATIONS.has(p))) {
      return false;
    }
  }

  // Check if path matches a known ticket/data endpoint prefix
  return INCLUDED_HTTP_PREFIXES.some((prefix) => path.includes(prefix));
}

const EXCLUDED_IMAGE_SUBSTRINGS = [
  'universal_avatar',
  'avatar-management',
  'favicon',
  'jira-logo',
  'tempo-logo',
  'msteams-logo',
  '/images/icons/',
  'default-avatar',
];

/**
 * Returns true if an image URL represents actual ticket content (screenshots,
 * inline images, attachments) rather than UI chrome, favicons, or avatars.
 */
export function isTicketContentImageUrl(url: string): boolean {
  if (!url) return false;

  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  const lowerUrl = url.toLowerCase();
  for (const excluded of EXCLUDED_IMAGE_SUBSTRINGS) {
    if (lowerUrl.includes(excluded)) return false;
  }

  const host = parsed.hostname.toLowerCase();
  const path = parsed.pathname.toLowerCase();

  // Atlassian Media CDN (both /file/<uuid>/image/cdn and /<region>/v2/cdn/client/<id>/file/<uuid>/image)
  if (host === 'media-cdn.atlassian.com' && path.includes('/file/')) {
    return true;
  }

  // Jira REST attachment content URLs
  if (
    host.endsWith('.atlassian.net') &&
    (path.includes('/rest/api/3/attachment/content/') ||
      path.includes('/rest/api/2/attachment/content/') ||
      path.includes('/secure/attachment/'))
  ) {
    return true;
  }

  return false;
}

/**
 * Extracts the file UUID from an Atlassian Media CDN URL for deduplicating
 * cropped thumbnails vs full-fit image variants.
 */
export function extractMediaFileUuid(url: string): string | null {
  if (!url) return null;
  const match = url.match(/\/file\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?:\/|$)/i);
  return match ? match[1].toLowerCase() : null;
}

/**
 * Prefers full-fit media CDN variants over cropped thumbnails when choosing between duplicates.
 */
export function preferMediaUrl(existingUrl: string, candidateUrl: string): string {
  const score = (u: string): number => {
    const lower = u.toLowerCase();
    if (lower.includes('mode=full-fit') || lower.includes('height=0')) return 3;
    if (lower.includes('/image/cdn')) return 2;
    if (lower.includes('mode=crop') || lower.includes('height=125')) return 0;
    return 1;
  };
  return score(candidateUrl) > score(existingUrl) ? candidateUrl : existingUrl;
}

/**
 * Converts Atlassian Document Format (ADF) nodes to readable plain text.
 */
export function adfToPlainText(node: unknown): string {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) {
    return node.map(adfToPlainText).filter(Boolean).join('');
  }
  if (typeof node !== 'object') return String(node);

  const obj = node as {
    type?: string;
    text?: string;
    attrs?: Record<string, unknown>;
    content?: unknown[];
  };

  if (obj.type === 'text') return obj.text ?? '';
  if (obj.type === 'hardBreak') return '\n';
  if (obj.type === 'mention') return `@${String(obj.attrs?.text ?? obj.attrs?.id ?? 'user')}`;
  if (obj.type === 'inlineCard' || obj.type === 'blockCard') {
    return String(obj.attrs?.url ?? '');
  }
  if (obj.type === 'media') {
    const alt = obj.attrs?.alt ? ` (${String(obj.attrs.alt)})` : '';
    return `[Image${alt}]`;
  }

  const children = Array.isArray(obj.content) ? obj.content.map(adfToPlainText).join('') : '';

  switch (obj.type) {
    case 'paragraph':
    case 'heading':
    case 'blockquote':
    case 'codeBlock':
    case 'mediaSingle':
      return `${children}\n`;
    case 'listItem':
      return `- ${children.trim()}\n`;
    case 'tableRow':
      return `${children}\n`;
    case 'tableCell':
    case 'tableHeader':
      return `${children.trim()} | `;
    default:
      return children;
  }
}

function safeJsonStringify(value: unknown, maxLen: number): string {
  try {
    const raw = JSON.stringify(value);
    if (raw.length <= maxLen) return raw;
    return `${raw.slice(0, maxLen)}… [truncated, ${raw.length} chars total]`;
  } catch {
    return '[unserializable]';
  }
}

function summarizeIssue(restIssue: unknown): string[] {
  if (!restIssue || typeof restIssue !== 'object') return [];
  const issue = restIssue as {
    key?: string;
    fields?: Record<string, unknown>;
    renderedFields?: Record<string, unknown>;
    changelog?: { histories?: Array<{ created?: string; author?: { displayName?: string }; items?: Array<{ field?: string; fromString?: string; toString?: string }> }> };
    transitions?: Array<{ name?: string }>;
  };

  const f = issue.fields ?? {};
  const lines: string[] = [];

  const getName = (v: unknown): string => {
    if (!v || typeof v !== 'object') return '';
    const o = v as { displayName?: string; name?: string; value?: string };
    return o.displayName ?? o.name ?? o.value ?? '';
  };

  if (issue.key) lines.push(`Key: ${issue.key}`);
  if (f.summary) lines.push(`Summary: ${String(f.summary)}`);
  if (f.project) lines.push(`Project: ${getName(f.project)}`);
  if (f.issuetype) lines.push(`Type: ${getName(f.issuetype)}`);
  if (f.status) lines.push(`Status: ${getName(f.status)}`);
  if (f.priority) lines.push(`Priority: ${getName(f.priority)}`);
  if (f.reporter) lines.push(`Reporter: ${getName(f.reporter)}`);
  if (f.assignee) lines.push(`Assignee: ${getName(f.assignee)}`);
  if (f.created) lines.push(`Created: ${String(f.created)}`);
  if (f.updated) lines.push(`Updated: ${String(f.updated)}`);
  if (Array.isArray(f.labels) && f.labels.length > 0) {
    lines.push(`Labels: ${f.labels.map(String).join(', ')}`);
  }

  const desc = adfToPlainText(f.description).trim();
  if (desc) {
    lines.push('', '### Description', desc);
  }

  // Include non-empty custom fields that contain useful ticket data
  const customEntries: string[] = [];
  for (const [k, v] of Object.entries(f)) {
    if (!k.startsWith('customfield_') || v === null || v === undefined || v === '') continue;
    if (Array.isArray(v) && v.length === 0) continue;
    const serialized = safeJsonStringify(v, 300);
    if (serialized && serialized !== '"{}"' && serialized !== '{}') {
      customEntries.push(`- ${k}: ${serialized}`);
    }
  }
  if (customEntries.length > 0) {
    lines.push('', '### Custom Fields', ...customEntries.slice(0, 25));
  }

  if (issue.changelog?.histories && issue.changelog.histories.length > 0) {
    const recent = issue.changelog.histories.slice(-15);
    lines.push('', '### Recent Changelog');
    for (const h of recent) {
      const changes = (h.items ?? [])
        .map((it) => `${it.field ?? 'field'}: ${it.fromString ?? '(empty)'} -> ${it.toString ?? '(empty)'}`)
        .join('; ');
      lines.push(`- [${h.created ?? ''}] ${h.author?.displayName ?? 'Unknown'}: ${changes}`);
    }
  }

  return lines;
}

function summarizeComments(restComments: unknown): string[] {
  if (!restComments || typeof restComments !== 'object') return [];
  const data = restComments as {
    comments?: Array<{
      author?: { displayName?: string };
      created?: string;
      public?: boolean;
      body?: unknown;
    }>;
  };
  if (!Array.isArray(data.comments) || data.comments.length === 0) return [];

  const lines: string[] = ['### Comments'];
  for (const c of data.comments) {
    const text = adfToPlainText(c.body).trim();
    const author = c.author?.displayName ?? 'Unknown';
    const created = c.created ?? '';
    const visibility = c.public === false ? ' [INTERNAL]' : '';
    lines.push(`- [${created}] ${author}${visibility}: ${text}`);
  }
  return lines;
}

function compactHttpEntry(entry: CapturedHttpEntry, maxBodyChars: number): string {
  const label = entry.operationName
    ? `${entry.method} ${entry.status} [${entry.operationName}] ${entry.url}`
    : `${entry.method} ${entry.status} ${entry.url}`;
  const bodyStr = safeJsonStringify(entry.body, maxBodyChars);
  return `#### ${label}\n${bodyStr}`;
}

/**
 * Formats all captured Jira ticket context (REST, JSM, comments, images manifest,
 * and intercepted GraphQL/HTTP responses) into a structured prompt block within `maxChars`.
 */
export function formatTicketContextForPrompt(
  context: JiraTicketContext,
  options: { includeRawHttp: boolean; maxChars: number }
): string {
  const sections: string[] = [];

  sections.push(
    [
      '## Jira Ticket Context',
      `Issue Key: ${context.issueKey ?? 'Unknown'}`,
      `URL: ${context.pageUrl}`,
      `Page Title: ${context.pageTitle}`,
      `Captured At: ${new Date(context.capturedAt).toISOString()}`,
    ].join('\n')
  );

  // Always include the image manifest so Copilot knows to inspect every attached image
  if (context.images.length > 0) {
    const imgLines = [
      `### Attached Ticket Images (${context.images.length})`,
      'IMPORTANT: Inspect ALL attached images below alongside the text context.',
      ...context.images.map(
        (img, idx) =>
          `${idx + 1}. ${img.filename} (${img.mimeType}, ${img.source}, ${Math.round(img.size / 1024)} KB)`
      ),
    ];
    sections.push(imgLines.join('\n'));
  } else {
    sections.push('### Attached Ticket Images\nNone found on this ticket.');
  }

  const issueLines = summarizeIssue(context.restIssue);
  if (issueLines.length > 0) {
    sections.push(`### Issue Details (REST API)\n${issueLines.join('\n')}`);
  } else if (context.domFallback) {
    const df = context.domFallback;
    const domLines = [
      '### Issue Details (DOM Fallback)',
      df.summary ? `Summary: ${df.summary}` : '',
      df.status ? `Status: ${df.status}` : '',
      df.priority ? `Priority: ${df.priority}` : '',
      df.reporter ? `Reporter: ${df.reporter}` : '',
      df.assignee ? `Assignee: ${df.assignee}` : '',
      df.description ? `Description:\n${df.description}` : '',
    ].filter(Boolean);
    if (domLines.length > 1) {
      sections.push(domLines.join('\n'));
    }
  }

  const commentLines = summarizeComments(context.restComments);
  if (commentLines.length > 0) {
    sections.push(commentLines.join('\n'));
  }

  if (context.jsmRequest) {
    sections.push(
      `### Jira Service Management Request Details\n${safeJsonStringify(context.jsmRequest, 4000)}`
    );
  }

  let output = sections.join('\n\n');

  if (options.includeRawHttp && context.httpResponses.length > 0) {
    const remaining = options.maxChars - output.length - 120;
    if (remaining > 300) {
      const perEntry = Math.max(
        400,
        Math.floor(remaining / Math.max(1, context.httpResponses.length))
      );
      const httpBlocks = context.httpResponses.map((entry) => compactHttpEntry(entry, perEntry));
      output += `\n\n### Intercepted HTTP / GraphQL Responses (${context.httpResponses.length})\n${httpBlocks.join('\n\n')}`;
    } else {
      output += `\n\n### Intercepted HTTP / GraphQL Responses (${context.httpResponses.length})\n(Omitted due to max character budget of ${options.maxChars}.)`;
    }
  }

  if (output.length > options.maxChars) {
    output = `${output.slice(0, options.maxChars - 60)}\n\n... [context truncated at ${options.maxChars} chars]`;
  }

  return output;
}

/**
 * Removes Copilot UI chrome artifacts such as leading "Copilot said:" /
 * "###### Copilot said:" headings across all returned responses.
 */
export function cleanCopilotResponseText(raw: string): string {
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/^(?:\s*#{1,6}\s*)?copilot\s+said:?\s*\n*/i, '')
    .replace(/\n(?:\s*#{1,6}\s*)?copilot\s+said:?\s*\n/gi, '\n')
    .replace(/\s*\(\s*opens?\s+in\s+(?:a\s+)?new\s+(?:window|tab)\s*\)/gi, '')
    .replace(/\*{4}([^*\n]+)\*{4}/g, '**$1**')
    .trim();
}

/**
 * Extracts all balanced `{ ... }` JSON object substrings from text while
 * properly respecting double-quoted strings and backslash escapes.
 */
function extractBalancedJsonObjects(text: string): string[] {
  const results: string[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];

    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (ch === '}' && depth > 0) {
      depth--;
      if (depth === 0 && start !== -1) {
        results.push(text.slice(start, i + 1));
        start = -1;
      }
    }
  }

  return results;
}

/**
 * Escapes literal unescaped control newlines inside double-quoted JSON string
 * values (common when DOM-extracted JSON code blocks flatten `\n` to real newlines).
 */
function escapeRawNewlinesInJsonStrings(jsonStr: string): string {
  let out = '';
  let inString = false;
  let escaped = false;

  for (let i = 0; i < jsonStr.length; i++) {
    const ch = jsonStr[i];
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
      } else if (ch === '\\') {
        out += ch;
        escaped = true;
      } else if (ch === '"') {
        out += ch;
        inString = false;
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\r') {
        out += '\\r';
      } else if (ch === '\t') {
        out += '\\t';
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') inString = true;
      out += ch;
    }
  }

  return out;
}

function tryParseJsonObject(candidate: string): Record<string, string> | null {
  const attempts = [candidate, escapeRawNewlinesInJsonStrings(candidate)];
  for (const attempt of attempts) {
    try {
      const parsed = JSON.parse(attempt) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
      const result: Record<string, string> = {};
      for (const [k, v] of Object.entries(parsed)) {
        if (v === null || v === undefined) continue;
        result[k] = typeof v === 'string' ? v : JSON.stringify(v);
      }
      if (Object.keys(result).length > 0) return result;
    } catch {
      // try repaired attempt
    }
  }
  return null;
}

function unescapeJsonStringFragment(value: string): string {
  return value.replace(/\\(n|r|t|"|\\)/g, (_m, ch: string) => {
    switch (ch) {
      case 'n':
        return '\n';
      case 'r':
        return '\r';
      case 't':
        return '\t';
      case '"':
        return '"';
      case '\\':
        return '\\';
      default:
        return ch;
    }
  });
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Recovers individual string fields when Copilot returns truncated or slightly
 * malformed JSON (e.g. missing closing quote or brace) so raw JSON never leaks
 * into customer email templates.
 */
function extractJsonStringFields(
  text: string,
  expectedKeys: string[]
): Record<string, string> | null {
  const result: Record<string, string> = {};
  for (const key of expectedKeys) {
    if (!key) continue;
    const re = new RegExp(`"${escapeRegExp(key)}"\\s*:\\s*"((?:\\\\.|[^"\\\\])*)"?`);
    const match = text.match(re);
    if (match && match[1] !== undefined) {
      const cleaned = unescapeJsonStringFragment(match[1])
        .replace(/```\s*$/, '')
        .trim();
      if (cleaned) {
        result[key] = cleaned;
      }
    }
  }
  return Object.keys(result).length > 0 ? result : null;
}

/**
 * Returns true if the text contains at least one balanced JSON object `{ ... }`.
 */
export function hasCompleteJsonObject(text: string): boolean {
  const cleaned = cleanCopilotResponseText(text);
  if (!cleaned) return false;
  return extractBalancedJsonObjects(cleaned).length > 0;
}

/**
 * Extracts structured email field key/value pairs from Copilot's reply.
 * Handles fenced ```json blocks, duplicate `{...}JSON{...}` DOM outputs,
 * literal newlines inside quoted strings, truncated JSON recovery, and plain-text fallback.
 */
export function parseStructuredEmailResponse(
  responseText: string,
  expectedKeys: string[]
): Record<string, string> | null {
  const trimmed = cleanCopilotResponseText(responseText);
  if (!trimmed) return null;

  const candidates: string[] = [];

  // 1. Fenced JSON code blocks
  const fencedMatches = trimmed.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi);
  for (const m of fencedMatches) {
    if (m[1]?.trim()) candidates.push(m[1].trim());
  }

  // 2. All individual balanced JSON objects (handles `{...}JSON{...}`)
  candidates.push(...extractBalancedJsonObjects(trimmed));

  let firstValidObject: Record<string, string> | null = null;
  for (const candidate of candidates) {
    const parsed = tryParseJsonObject(candidate);
    if (!parsed) continue;
    if (!firstValidObject) firstValidObject = parsed;
    if (Object.keys(parsed).some((k) => expectedKeys.includes(k))) {
      return parsed;
    }
  }

  if (firstValidObject) return firstValidObject;

  // 3. Resilient field recovery for truncated/malformed JSON blocks
  const recovered = extractJsonStringFields(trimmed, expectedKeys);
  if (recovered) return recovered;

  // Never leak raw broken JSON code blocks (e.g. `json ``` { "resol ``` `) into customer emails
  if (/^(?:json\s*)?```[\s\S]*\{/i.test(trimmed) || /^\{\s*"/.test(trimmed)) {
    return null;
  }

  // 4. Fallback: put cleaned plain-text reply into `body` (or first expected key)
  const fallbackKey = expectedKeys.includes('body')
    ? 'body'
    : expectedKeys[0] ?? 'body';
  return { [fallbackKey]: trimmed };
}

const TIMEFRAME_LABELS: Record<string, string> = {
  '7d': 'Last 7 days',
  '30d': 'Last 30 days',
  '60d': 'Last 60 days',
  '90d': 'Last 90 days',
  all: 'All time',
};

function formatBreakdownLine(title: string, record: Record<string, number>): string | null {
  const entries = Object.entries(record).sort((a, b) => b[1] - a[1]);
  if (entries.length === 0) return null;
  return `- **${title}:** ${entries.map(([k, v]) => `${k} (${v})`).join(', ')}`;
}

function asBlockquote(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .trim()
    .split('\n')
    .map((line) => (line.trim() ? `> ${line}` : '>'))
    .join('\n');
}

/**
 * Formats a portfolio of the current user's Jira activity (assigned, escalated,
 * resolved, status-changed, SLA performance, and worklog-authored tickets +
 * changelog actions + exact pre-computed report KPIs) into clean, readable Markdown.
 */
export function formatMyTicketsContextForPrompt(
  ctx: MyTicketsContext,
  maxChars: number
): string {
  const headerLines = [
    '## My Jira Activity & Cases',
    '',
    `- **Site:** ${ctx.siteOrigin}`,
    ...(ctx.currentUser?.displayName ? [`- **User:** ${ctx.currentUser.displayName}`] : []),
    ...(ctx.timeframe ? [`- **Timeframe:** ${TIMEFRAME_LABELS[ctx.timeframe] ?? ctx.timeframe}`] : []),
    ...(ctx.cutoffIso ? [`- **Period Start (UTC):** ${ctx.cutoffIso}`] : []),
    ...(ctx.jqlUsed ? [`- **JQL Used:** \`${ctx.jqlUsed}\``] : []),
    `- **Total Included:** ${ctx.tickets.length} (of ${ctx.totalCount})`,
    `- **Captured At:** ${new Date(ctx.capturedAt).toISOString()}`,
  ];
  const header = headerLines.join('\n');

  if (ctx.tickets.length === 0) {
    return `${header}\n\nNo tickets matched your activity for this timeframe.`;
  }

  const sections: string[] = [header, ''];

  if (ctx.stats) {
    const s = ctx.stats;
    sections.push('### Pre-Computed Activity & Report Metrics (exact)', '');
    sections.push('| Metric | Value |');
    sections.push('| --- | ---: |');
    sections.push(`| Total Cases in Period | ${s.totalTouched} |`);
    sections.push(`| Open — Assigned to Me | ${s.openAssignedToMe} |`);
    sections.push(`| Resolved / Closed — Assigned to Me | ${s.resolvedAssignedToMe} |`);
    sections.push(`| Escalated / Reassigned Away | ${s.escalatedOrReassignedCount} |`);
    sections.push(`| Other Contributed (Not Assigned to Me) | ${s.contributedOtherCount} |`);
    sections.push(`| My Comments (in period) | ${s.myCommentsCount} |`);
    sections.push(`| My Status Transitions (in period) | ${s.myTransitionsCount} |`);
    if (s.myWorklogMinutes > 0) {
      sections.push(`| My Time Logged (in period) | ${s.myWorklogMinutes} min (${(s.myWorklogMinutes / 60).toFixed(1)}h) |`);
    }
    if (s.imagesCount > 0) {
      sections.push(`| Compressed Images Included | ${s.imagesCount} |`);
    }
    sections.push('');

    if (s.slaSummary && Object.keys(s.slaSummary).length > 0) {
      sections.push('#### SLA Performance', '');
      sections.push('| SLA Metric | Met | Breached | Ongoing OK | Ongoing Breached | Paused | Compliance |');
      sections.push('| --- | ---: | ---: | ---: | ---: | ---: | ---: |');
      for (const [name, m] of Object.entries(s.slaSummary).sort((a, b) => a[0].localeCompare(b[0]))) {
        const completed = m.met + m.breached;
        const pct = completed > 0 ? `${((m.met / completed) * 100).toFixed(1)}%` : '—';
        sections.push(`| ${name} | ${m.met} | ${m.breached} | ${m.ongoingOk} | ${m.ongoingBreached} | ${m.paused} | ${pct} |`);
      }
      sections.push('');
    }

    const breakdownLines = [
      formatBreakdownLine('Escalated To', s.escalatedToBreakdown),
      formatBreakdownLine('By Status', s.byStatus),
      formatBreakdownLine('By Priority', s.byPriority),
      formatBreakdownLine('By Project', s.byProject),
      formatBreakdownLine('By Type', s.byIssueType),
    ].filter((l): l is string => Boolean(l));

    if (breakdownLines.length > 0) {
      sections.push(...breakdownLines, '');
    }
  } else {
    // Legacy/minimal fallback: group counts by status
    const statusCounts = new Map<string, number>();
    for (const t of ctx.tickets) {
      const status = t.status || 'Unknown';
      statusCounts.set(status, (statusCounts.get(status) ?? 0) + 1);
    }
    const overview = Array.from(statusCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([status, n]) => `- ${status}: ${n}`)
      .join('\n');
    sections.push('### Status Breakdown', '', overview, '');
  }

  sections.push('---', '', '## Cases');

  const lines: string[] = [...sections];
  const unlimited = !Number.isFinite(maxChars) || maxChars <= 0;
  let currentLen = lines.join('\n').length;

  for (const t of ctx.tickets) {
    const roleTag = t.escalatedTo
      ? `Escalated -> ${t.escalatedTo}${t.escalatedAt ? ` (${t.escalatedAt.slice(0, 10)})` : ''}`
      : t.isAssignedToMe === false
        ? 'Contributed'
        : t.isAssignedToMe === true
          ? 'Assigned'
          : '';

    const blockLines: string[] = ['', `### ${t.key} — ${t.summary}`, ''];

    if (roleTag) blockLines.push(`- **Role:** ${roleTag}`);
    blockLines.push(`- **Status:** ${t.status}${t.resolution ? ` (Resolution: ${t.resolution})` : ''}`);

    const priorityTypeParts = [
      t.priority ? `Priority: ${t.priority}` : '',
      t.issueType ? `Type: ${t.issueType}` : '',
      t.project ? `Project: ${t.project}` : '',
    ].filter(Boolean);
    if (priorityTypeParts.length > 0) {
      blockLines.push(`- **Details:** ${priorityTypeParts.join(' · ')}`);
    }

    const peopleParts = [
      t.reporter ? `Reporter: ${t.reporter}` : '',
      t.assignee && t.isAssignedToMe === false ? `Current Assignee: ${t.assignee}` : '',
    ].filter(Boolean);
    if (peopleParts.length > 0) {
      blockLines.push(`- **People:** ${peopleParts.join(' · ')}`);
    }

    const dateParts = [
      t.created ? `Created ${t.created.slice(0, 10)}` : '',
      t.updated ? `Updated ${t.updated.slice(0, 10)}` : '',
      t.resolvedAt ? `Resolved ${t.resolvedAt.slice(0, 10)}` : '',
      t.dueDate ? `Due ${t.dueDate}` : '',
    ].filter(Boolean);
    if (dateParts.length > 0) {
      blockLines.push(`- **Dates:** ${dateParts.join(' · ')}`);
    }

    if (t.labels.length > 0) {
      blockLines.push(`- **Labels:** ${t.labels.join(', ')}`);
    }

    if (t.slas && t.slas.length > 0) {
      const slaParts = t.slas.map((sla) => {
        const label =
          sla.status === 'met'
            ? 'MET'
            : sla.status === 'breached'
              ? 'BREACHED'
              : sla.status === 'ongoing_breached'
                ? 'ONGOING BREACHED'
                : sla.status === 'ongoing_paused'
                  ? 'PAUSED'
                  : 'ONGOING OK';
        const timing =
          sla.elapsed && sla.goal
            ? ` (${sla.elapsed} / ${sla.goal})`
            : sla.remaining && sla.goal
              ? ` (${sla.remaining} left / ${sla.goal})`
              : sla.goal
                ? ` (goal ${sla.goal})`
                : '';
        return `${sla.name}: **${label}**${timing}`;
      });
      blockLines.push(`- **SLAs:** ${slaParts.join(' · ')}`);
    }

    if (t.imagePaths && t.imagePaths.length > 0) {
      blockLines.push(`- **Images:** ${t.imagePaths.map((p) => `\`${p}\``).join(', ')}`);
    }

    if (t.myActions && t.myActions.length > 0) {
      blockLines.push('', `#### My Actions (${t.myActions.length})`);
      for (const a of t.myActions) {
        blockLines.push(`- \`${a.date.slice(0, 10)}\` — ${a.detail}`);
      }
    }

    if (t.myComments && t.myComments.length > 0) {
      blockLines.push('', `#### My Comments (${t.myComments.length})`);
      for (const c of t.myComments) {
        blockLines.push('', `**${c.date.slice(0, 10)}**`, '', asBlockquote(c.body));
      }
    } else if (t.myCommentCount && t.myCommentCount > 0) {
      blockLines.push(
        '',
        t.lastMyComment
          ? `#### My Comments (${t.myCommentCount})\n\n${asBlockquote(t.lastMyComment)}`
          : `#### My Comments (${t.myCommentCount})`
      );
    }

    if (t.myWorklogs && t.myWorklogs.length > 0) {
      const totalMin = Math.round((t.myTimeSpentSeconds ?? 0) / 60);
      blockLines.push('', `#### My Worklogs (${totalMin} min)`);
      for (const wl of t.myWorklogs) {
        blockLines.push(
          `- \`${wl.date.slice(0, 10)}\` — **${wl.minutes} min**${wl.comment ? `: ${wl.comment}` : ''}`
        );
      }
    } else if (t.myTimeSpentSeconds && t.myTimeSpentSeconds > 0) {
      blockLines.push('', `#### My Time Logged`, `- **${Math.round(t.myTimeSpentSeconds / 60)} min**`);
    }

    if (t.descriptionPreview) {
      blockLines.push('', '#### Description', '', asBlockquote(t.descriptionPreview));
    }

    if (t.latestComment) {
      blockLines.push('', '#### Latest Comment', '', asBlockquote(t.latestComment));
    }

    blockLines.push('', '---');

    const block = blockLines.join('\n');
    if (!unlimited && currentLen + block.length + 2 > maxChars - 80) {
      lines.push(`\n... [truncated at ${maxChars} chars]`);
      break;
    }
    lines.push(block);
    currentLen += block.length + 1;
  }

  return lines.join('\n');
}

function escapeHtmlAttr(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function renderInlineMarkdown(text: string): string {
  let out = escapeHtmlAttr(text);
  // Inline code first so asterisks/brackets inside code aren't treated as markup
  const codeTokens: string[] = [];
  out = out.replace(/`([^`]+)`/g, (_m, code: string) => {
    const idx = codeTokens.length;
    codeTokens.push(`<code>${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });
  out = out.replace(
    /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
    (_m, label: string, url: string) => `<a href="${url}">${label}</a>`
  );
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  out = out.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx: string) => codeTokens[Number(idx)] ?? '');
  return out;
}

/**
 * Converts clean Markdown (headings, paragraphs, bold/italic, links, inline code,
 * fenced code blocks, blockquotes, horizontal rules, bullet & numbered lists)
 * into Atlassian ProseMirror-friendly HTML for paste.
 */
export function markdownToProseMirrorHtml(markdown: string): string {
  const cleaned = cleanCopilotResponseText(markdown);
  if (!cleaned) return '';

  const lines = cleaned.split('\n');
  const html: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const rawLine = lines[i];
    const line = rawLine.trim();
    if (!line) {
      i++;
      continue;
    }

    // Fenced code blocks
    const fenceMatch = line.match(/^```([\w-]*)\s*$/);
    if (fenceMatch) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      html.push(`<pre><code>${escapeHtmlAttr(codeLines.join('\n'))}</code></pre>`);
      continue;
    }

    // Horizontal rules
    if (/^(?:---+|\*\*\*+)$/.test(line)) {
      html.push('<hr>');
      i++;
      continue;
    }

    // Headings (clamped to h1..h4 for ProseMirror compatibility)
    const headingMatch = line.match(/^(#{1,6})\s+(.*)$/);
    if (headingMatch) {
      const level = Math.min(headingMatch[1].length, 4);
      const headingText = headingMatch[2].trim().replace(/^\*\*(.+)\*\*$/, '$1');
      html.push(`<h${level}>${renderInlineMarkdown(headingText)}</h${level}>`);
      i++;
      continue;
    }

    // Blockquotes
    if (/^>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        quoteLines.push(renderInlineMarkdown(lines[i].trim().replace(/^>\s?/, '')));
        i++;
      }
      html.push(`<blockquote><p>${quoteLines.join('<br>')}</p></blockquote>`);
      continue;
    }

    if (/^[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        const itemText = lines[i].trim().replace(/^[-*•]\s+/, '');
        items.push(`<li><p>${renderInlineMarkdown(itemText)}</p></li>`);
        i++;
      }
      html.push(`<ul>${items.join('')}</ul>`);
      continue;
    }

    if (/^\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        const itemText = lines[i].trim().replace(/^\d+\.\s+/, '');
        items.push(`<li><p>${renderInlineMarkdown(itemText)}</p></li>`);
        i++;
      }
      html.push(`<ol>${items.join('')}</ol>`);
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !/^```/.test(lines[i].trim()) &&
      !/^(?:---+|\*\*\*+)$/.test(lines[i].trim()) &&
      !/^#{1,6}\s+/.test(lines[i].trim()) &&
      !/^>\s?/.test(lines[i].trim()) &&
      !/^[-*•]\s+/.test(lines[i].trim()) &&
      !/^\d+\.\s+/.test(lines[i].trim())
    ) {
      paraLines.push(renderInlineMarkdown(lines[i].trim()));
      i++;
    }
    if (paraLines.length > 0) {
      html.push(`<p>${paraLines.join('<br>')}</p>`);
    }
  }

  return html.join('');
}
