import { describe, expect, it } from 'vitest';
import {
  FULL_CONTEXT_MAX_CHARS,
  cleanCopilotResponseText,
  extractGraphqlOperationName,
  extractJiraIssueKey,
  extractMediaFileUuid,
  formatMyTicketsContextForPrompt,
  formatTicketContextForPrompt,
  hasCompleteJsonObject,
  isRelevantJiraHttpUrl,
  isTicketContentImageUrl,
  markdownToProseMirrorHtml,
  parseStructuredEmailResponse,
  preferMediaUrl,
} from '../context-formatter';
import {
  buildFollowUpPrompt,
  buildInternalNotePrompt,
  buildPromptForMyTickets,
} from '../presets';
import { buildZip, textToUint8Array } from '../zip-builder';
import { DEFAULT_SETTINGS } from '../storage';
import type { JiraTicketContext, MyTicketsContext } from '../types';

describe('extractJiraIssueKey', () => {
  it('extracts issue keys from standard Jira Cloud / JSM URLs', () => {
    expect(extractJiraIssueKey('https://acloud-asia.atlassian.net/browse/MSS-2343')).toBe('MSS-2343');
    expect(
      extractJiraIssueKey(
        'https://acloud-asia.atlassian.net/jira/servicedesk/projects/MSS/queues/custom/12?selectedIssue=mss-2343'
      )
    ).toBe('MSS-2343');
    expect(
      extractJiraIssueKey('https://acloud-asia.atlassian.net/issues/ABC-42')
    ).toBe('ABC-42');
    expect(
      extractJiraIssueKey(
        'https://acloud-asia.atlassian.net/jira/servicedesk/projects/MSS/queues/issue/MSS-2343'
      )
    ).toBe('MSS-2343');
  });

  it('returns null for non-Jira or ticketless URLs', () => {
    expect(extractJiraIssueKey('https://m365.cloud.microsoft/chat')).toBeNull();
    expect(extractJiraIssueKey('https://acloud-asia.atlassian.net/jira/your-work')).toBeNull();
    expect(extractJiraIssueKey('not-a-url')).toBeNull();
  });
});

describe('isRelevantJiraHttpUrl & extractGraphqlOperationName', () => {
  it('includes ticket-relevant endpoints observed in HAR', () => {
    expect(
      isRelevantJiraHttpUrl(
        'https://acloud-asia.atlassian.net/gateway/api/graphql/pq/2c6f879b?operation=mainIssueAggQuery'
      )
    ).toBe(true);
    expect(
      isRelevantJiraHttpUrl(
        'https://acloud-asia.atlassian.net/gateway/api/graphql/pq/01ae87ce?operation=issueViewDevPanelSummaryDataQuery'
      )
    ).toBe(true);
    expect(
      isRelevantJiraHttpUrl(
        'https://acloud-asia.atlassian.net/rest/gira/1/?operation=issueViewRemoteDataQuery'
      )
    ).toBe(true);
    expect(
      isRelevantJiraHttpUrl(
        'https://acloud-asia.atlassian.net/rest/servicedesk/1/servicedesk/request/116923/request-types'
      )
    ).toBe(true);
    expect(
      isRelevantJiraHttpUrl('https://acloud-asia.atlassian.net/rest/api/3/issue/MSS-2343')
    ).toBe(true);
    expect(isRelevantJiraHttpUrl('https://api.media.atlassian.com/items')).toBe(true);
  });

  it('excludes noisy telemetry, logging, chrome, and navigation endpoints observed in HAR', () => {
    expect(
      isRelevantJiraHttpUrl('https://acloud-asia.atlassian.net/rest/internal/2/log/safe/error')
    ).toBe(false);
    expect(
      isRelevantJiraHttpUrl('https://acloud-asia.atlassian.net/gateway/api/gasv3/api/v1/metadata')
    ).toBe(false);
    expect(
      isRelevantJiraHttpUrl('https://acloud-asia.atlassian.net/gateway/api/session/heartbeat')
    ).toBe(false);
    expect(
      isRelevantJiraHttpUrl(
        'https://acloud-asia.atlassian.net/gateway/api/post-office/api/v1/placements/jira-side-nav'
      )
    ).toBe(false);
    expect(
      isRelevantJiraHttpUrl(
        'https://acloud-asia.atlassian.net/rest/api/2/universal_avatar/view/type/project/avatar/10818'
      )
    ).toBe(false);
    expect(
      isRelevantJiraHttpUrl(
        'https://acloud-asia.atlassian.net/gateway/api/graphql/pq/99803d0c?operation=Nav4ProjectsContentQuery'
      )
    ).toBe(false);
    expect(
      isRelevantJiraHttpUrl(
        'https://acloud-asia.atlassian.net/gateway/api/graphql/pq/e45293f8?operation=rootUiModificationsQuery'
      )
    ).toBe(false);
  });

  it('extracts GraphQL operationName from query or POST body', () => {
    expect(
      extractGraphqlOperationName(
        'https://acloud-asia.atlassian.net/gateway/api/graphql/pq/abc?operation=mainIssueAggQuery'
      )
    ).toBe('mainIssueAggQuery');
    expect(
      extractGraphqlOperationName(
        'https://acloud-asia.atlassian.net/gateway/api/graphql',
        JSON.stringify({ operationName: 'customTicketQuery' })
      )
    ).toBe('customTicketQuery');
  });
});

describe('isTicketContentImageUrl & media CDN helpers', () => {
  it('identifies real ticket content images and excludes avatars/UI chrome', () => {
    const mediaFull =
      'https://media-cdn.atlassian.com/ap-southeast-2/v2/cdn/client/64cbedb8-af52-4755-a604-4c417f17920b/file/98a5a4bf-0986-47cf-b87c-6233b76becdf/image?allowAnimated=true&height=0&mode=full-fit';
    const mediaThumb =
      'https://media-cdn.atlassian.com/ap-southeast-2/v2/cdn/client/64cbedb8-af52-4755-a604-4c417f17920b/file/98a5a4bf-0986-47cf-b87c-6233b76becdf/image?allowAnimated=true&height=125&mode=crop';
    const attachmentUrl =
      'https://acloud-asia.atlassian.net/rest/api/3/attachment/content/12345';

    expect(isTicketContentImageUrl(mediaFull)).toBe(true);
    expect(isTicketContentImageUrl(mediaThumb)).toBe(true);
    expect(isTicketContentImageUrl(attachmentUrl)).toBe(true);

    expect(
      isTicketContentImageUrl(
        'https://avatar-management--avatars.us-west-2.prod.public.atl-paas.net/712020:abc/128'
      )
    ).toBe(false);
    expect(
      isTicketContentImageUrl(
        'https://acloud-asia.atlassian.net/rest/api/2/universal_avatar/view/type/priority/avatar/10559'
      )
    ).toBe(false);
    expect(
      isTicketContentImageUrl('https://acloud-asia.atlassian.net/jira-favicon-scaled.png')
    ).toBe(false);
    expect(
      isTicketContentImageUrl('https://static.tempo.io/io/non-versioned/img/tempo-logo-2026.png')
    ).toBe(false);

    expect(extractMediaFileUuid(mediaFull)).toBe('98a5a4bf-0986-47cf-b87c-6233b76becdf');
    expect(preferMediaUrl(mediaThumb, mediaFull)).toBe(mediaFull);
    expect(preferMediaUrl(mediaFull, mediaThumb)).toBe(mediaFull);
  });
});

describe('formatTicketContextForPrompt', () => {
  it('formats REST fields, image manifest, and HTTP entries while honoring maxChars', () => {
    const ctx: JiraTicketContext = {
      issueKey: 'MSS-2343',
      pageUrl: 'https://acloud-asia.atlassian.net/browse/MSS-2343',
      pageTitle: '[MSS-2343] VPN issue',
      capturedAt: Date.parse('2026-12-28T08:00:00Z'),
      restIssue: {
        key: 'MSS-2343',
        fields: {
          summary: 'Cannot connect to VPN',
          status: { name: 'Waiting for support' },
          description: {
            type: 'doc',
            content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Timeout error.' }] }],
          },
        },
      },
      images: [
        {
          id: 'att-1',
          filename: 'vpn-error.png',
          mimeType: 'image/png',
          size: 40960,
          source: 'attachment',
          sourceUrl: 'https://acloud-asia.atlassian.net/rest/api/3/attachment/content/1',
        },
      ],
      httpResponses: [
        {
          id: 'h1',
          url: 'https://acloud-asia.atlassian.net/gateway/api/graphql/pq/abc?operation=mainIssueAggQuery',
          method: 'POST',
          status: 200,
          timestamp: Date.now(),
          operationName: 'mainIssueAggQuery',
          contentType: 'application/json',
          body: { data: { issue: { summary: 'Cannot connect to VPN', extra: 'x'.repeat(2000) } } },
        },
      ],
    };

    const full = formatTicketContextForPrompt(ctx, { includeRawHttp: true, maxChars: 10000 });
    expect(full).toContain('MSS-2343');
    expect(full).toContain('vpn-error.png');
    expect(full).toContain('mainIssueAggQuery');

    const capped = formatTicketContextForPrompt(ctx, { includeRawHttp: true, maxChars: 900 });
    expect(capped.length).toBeLessThanOrEqual(900);
  });
});

describe('parseStructuredEmailResponse', () => {
  it('parses fenced JSON, raw JSON, and falls back to body on plain text', () => {
    const fenced = 'Here you go:\n```json\n{"to":"a@b.com","subject":"Re: MSS-2343","body":"Hello"}\n```';
    expect(parseStructuredEmailResponse(fenced, ['to', 'cc', 'subject', 'body'])).toEqual({
      to: 'a@b.com',
      subject: 'Re: MSS-2343',
      body: 'Hello',
    });

    const raw = '{"subject":"Hi","body":"Details"}';
    expect(parseStructuredEmailResponse(raw, ['subject', 'body'])).toEqual({
      subject: 'Hi',
      body: 'Details',
    });

    expect(parseStructuredEmailResponse('Just plain text reply', ['to', 'body'])).toEqual({
      body: 'Just plain text reply',
    });
  });

  it('strips "Copilot said:" and parses duplicate {...}JSON{...} blocks with raw newlines', () => {
    const raw = `###### Copilot said:

{
"understanding": "VPN drive mapping failed with Error 67.",
"probingOrResolution": "- Attempted remap
- Escalated to Andy Koh"
}JSON{ "understanding": "VPN drive mapping failed with Error 67.", "probingOrResolution": "- Attempted remap\n- Escalated to Andy Koh" }`;

    expect(cleanCopilotResponseText(raw)).not.toMatch(/copilot said/i);

    const parsed = parseStructuredEmailResponse(raw, ['understanding', 'probingOrResolution']);
    expect(parsed).toEqual({
      understanding: 'VPN drive mapping failed with Error 67.',
      probingOrResolution: '- Attempted remap\n- Escalated to Andy Koh',
    });
  });

  it('recovers individual fields from truncated JSON without leaking raw fences or braces', () => {
    const truncated = [
      'json',
      '```',
      '{',
      '"understanding": "- Word documents show generic icon.\\n- OneDrive files stay local.",',
      '"probingOrResolution": "Word icon:\\n- Reset icon cache.',
      '```',
    ].join('\n');

    const parsed = parseStructuredEmailResponse(truncated, [
      'understanding',
      'probingOrResolution',
    ]);
    expect(parsed).toEqual({
      understanding: '- Word documents show generic icon.\n- OneDrive files stay local.',
      probingOrResolution: 'Word icon:\n- Reset icon cache.',
    });
    expect(parsed?.understanding).not.toContain('{');
    expect(parsed?.probingOrResolution).not.toContain('```');
  });

  it('detects balanced JSON objects and refuses to leak partial JSON fences', () => {
    const partial = 'json\n```\n{ "resol\n```';
    const complete = '```json\n{"resolution":"MFA reset completed."}\n```';

    expect(hasCompleteJsonObject(partial)).toBe(false);
    expect(hasCompleteJsonObject(complete)).toBe(true);
    expect(parseStructuredEmailResponse(partial, ['resolution'])).toBeNull();
  });
});

describe('formatMyTicketsContextForPrompt', () => {
  it('formats assigned tickets with status breakdown, latest comments, and respects maxChars', () => {
    const ctx: MyTicketsContext = {
      siteOrigin: 'https://acloud-asia.atlassian.net',
      totalCount: 2,
      capturedAt: Date.parse('2026-12-28T08:00:00Z'),
      tickets: [
        {
          key: 'MSS-2343',
          summary: 'VPN timeout issue',
          status: 'Waiting for support',
          priority: 'High',
          issueType: 'Incident',
          project: 'Managed Support',
          reporter: 'Alice',
          created: '2026-12-20T01:00:00Z',
          updated: '2026-12-28T06:00:00Z',
          labels: ['vpn', 'network'],
          descriptionPreview: 'User cannot connect after Windows update.',
          latestComment: 'Alice (2026-12-28): Still failing.',
        },
        {
          key: 'MSS-2344',
          summary: 'Laptop onboarding setup',
          status: 'In Progress',
          priority: 'Medium',
          issueType: 'Request',
          project: 'Managed Support',
          reporter: 'Bob',
          created: '2026-12-22T01:00:00Z',
          updated: '2026-12-27T04:00:00Z',
          labels: [],
          descriptionPreview: 'X'.repeat(800),
        },
      ],
    };

    const full = formatMyTicketsContextForPrompt(ctx, 10000);
    expect(full).toContain('**Total Included:** 2 (of 2)');
    expect(full).toContain('Waiting for support: 1');
    expect(full).toContain('### MSS-2343 — VPN timeout issue');
    expect(full).toContain('> Alice (2026-12-28): Still failing.');
    expect(full).toContain('### MSS-2344 — Laptop onboarding setup');
    expect(full).toContain('---');

    const capped = formatMyTicketsContextForPrompt(ctx, 820);
    expect(capped).toContain('MSS-2343');
    expect(capped).toContain('truncated');
  });

  it('renders pre-computed KPIs, escalations, actions, comments, and time logged', () => {
    const ctx: MyTicketsContext = {
      siteOrigin: 'https://acloud-asia.atlassian.net',
      timeframe: '30d',
      currentUser: { accountId: 'u1', displayName: 'Ocean Nguyen' },
      totalCount: 2,
      capturedAt: Date.parse('2026-12-29T02:00:00Z'),
      stats: {
        totalTouched: 2,
        currentlyAssigned: 1,
        openAssignedToMe: 0,
        resolvedAssignedToMe: 1,
        resolvedCount: 1,
        openCount: 1,
        escalatedOrReassignedCount: 1,
        contributedOtherCount: 0,
        myCommentsCount: 4,
        myTransitionsCount: 3,
        myWorklogMinutes: 90,
        imagesCount: 1,
        escalatedToBreakdown: { 'Andy Koh': 1 },
        slaSummary: {
          'Time to first response': {
            met: 14,
            breached: 1,
            ongoingOk: 0,
            ongoingBreached: 0,
            paused: 0,
          },
        },
        byStatus: { Resolved: 1, 'In Progress': 1 },
        byPriority: { High: 1, Medium: 1 },
        byProject: { MSS: 2 },
        byIssueType: { Incident: 2 },
      },
      tickets: [
        {
          key: 'MSS-2387',
          summary: 'Shared drive Error 67',
          status: 'In Progress',
          priority: 'High',
          issueType: 'Incident',
          project: 'MSS',
          reporter: 'Fatin',
          assignee: 'Andy Koh',
          created: '2026-12-15T01:00:00Z',
          updated: '2026-12-28T06:00:00Z',
          labels: [],
          isAssignedToMe: false,
          escalatedTo: 'Andy Koh',
          escalatedAt: '2026-12-27T04:00:00Z',
          myCommentCount: 2,
          lastMyComment: '(2026-12-27) Escalated for on-site check.',
          myTimeSpentSeconds: 3600,
          myActions: [
            {
              date: '2026-12-27T04:00:00Z',
              type: 'escalation',
              detail: 'Reassigned Ocean Nguyen -> Andy Koh',
            },
          ],
          slas: [
            {
              name: 'Time to first response',
              status: 'met',
              breached: false,
              elapsed: '10m',
              goal: '4h',
            },
            {
              name: 'Time to resolution',
              status: 'breached',
              breached: true,
              elapsed: '9h',
              goal: '8h',
            },
          ],
        },
      ],
    };

    const output = formatMyTicketsContextForPrompt(ctx, 10000);
    expect(output).toContain('**User:** Ocean Nguyen');
    expect(output).toContain('**Timeframe:** Last 30 days');
    expect(output).toContain('Pre-Computed Activity & Report Metrics (exact)');
    expect(output).toContain('| Escalated / Reassigned Away | 1 |');
    expect(output).toContain('**Escalated To:** Andy Koh (1)');
    expect(output).toContain('| My Time Logged (in period) | 90 min (1.5h) |');
    expect(output).toContain('| Compressed Images Included | 1 |');
    expect(output).toContain('| Time to first response | 14 | 1 | 0 | 0 | 0 | 93.3% |');
    expect(output).toContain('### MSS-2387 — Shared drive Error 67');
    expect(output).toContain('Time to first response: **MET** (10m / 4h) · Time to resolution: **BREACHED** (9h / 8h)');
    expect(output).toContain('**Role:** Escalated -> Andy Koh (2026-12-27)');
    expect(output).toContain('- `2026-12-27` — Reassigned Ocean Nguyen -> Andy Koh');
    expect(output).toContain('#### My Comments (2)');
    expect(output).toContain('> (2026-12-27) Escalated for on-site check.');
    expect(output).toContain('#### My Time Logged');
    expect(output).toContain('**60 min**');
  });
});

describe('buildFollowUpPrompt', () => {
  it('builds compact follow-up prompts without duplicating ticket payloads', () => {
    const ask = buildFollowUpPrompt('ask-question', DEFAULT_SETTINGS, 'Who owns this?', 'MSS-2343');
    expect(ask).toContain('MSS-2343');
    expect(ask).toContain('Who owns this?');
    expect(ask).toContain('Markdown');
    expect(ask).not.toContain('## Jira Ticket Context');

    const myTickets = buildFollowUpPrompt('my-tickets', DEFAULT_SETTINGS, 'Which is overdue?', 'your assigned Jira tickets');
    expect(myTickets).toContain('Which is overdue?');
    expect(myTickets).toContain('already shared');

    const email = buildFollowUpPrompt('fill-template-email', DEFAULT_SETTINGS, undefined, 'MSS-2343');
    expect(email).toContain('MSS-2343');
    expect(email).toContain('```json');
    expect(email).toContain('"subject"');
    expect(email).toContain('"body"');
  });
});

describe('markdownToProseMirrorHtml & buildInternalNotePrompt', () => {
  it('converts headings, bold, italic, links, inline code, code blocks, quotes, rules, and lists to HTML', () => {
    const md = [
      '### Key Findings',
      'User hit **Error 67** (*intermittent*) on `\\\\server\\share`. See [KB](https://example.com/kb).',
      '> Confirmed on VPN only.',
      '---',
      '```txt',
      'net use Z: \\\\server\\share',
      '```',
      '- Checked VPN',
      '- Tested DNS',
      '1. Escalate to L2',
      '2. Verify on-site',
    ].join('\n');

    const html = markdownToProseMirrorHtml(md);
    expect(html).toContain('<h3>Key Findings</h3>');
    expect(html).toContain('<strong>Error 67</strong>');
    expect(html).toContain('<em>intermittent</em>');
    expect(html).toContain('<code>\\\\server\\share</code>');
    expect(html).toContain('<a href="https://example.com/kb">KB</a>');
    expect(html).toContain('<blockquote><p>Confirmed on VPN only.</p></blockquote>');
    expect(html).toContain('<hr>');
    expect(html).toContain('<pre><code>net use Z: \\\\server\\share</code></pre>');
    expect(html).toContain('<ul><li><p>Checked VPN</p></li><li><p>Tested DNS</p></li></ul>');
    expect(html).toContain('<ol><li><p>Escalate to L2</p></li><li><p>Verify on-site</p></li></ol>');
  });

  it('builds full and follow-up internal note prompts with optional engineer notes', () => {
    const ctx: JiraTicketContext = {
      issueKey: 'OIT-1835',
      pageUrl: 'https://acloud-asia.atlassian.net/browse/OIT-1835',
      pageTitle: 'OIT-1835',
      capturedAt: Date.now(),
      httpResponses: [],
      images: [],
    };
    const full = buildInternalNotePrompt(ctx, DEFAULT_SETTINGS, false, 'Hand over to Andy');
    expect(full).toContain('OIT-1835');
    expect(full).toContain('### Summary');
    expect(full).toContain('Hand over to Andy');

    const followUp = buildInternalNotePrompt(null, DEFAULT_SETTINGS, true, 'Keep brief');
    expect(followUp).toContain('already shared');
    expect(followUp).toContain('Keep brief');
    expect(followUp).not.toContain('## Jira Ticket Context');
  });

  it('references attached .txt context file instead of inlining when context is large', () => {
    const ctx: JiraTicketContext = {
      issueKey: 'OIT-1835',
      pageUrl: 'https://acloud-asia.atlassian.net/browse/OIT-1835',
      pageTitle: 'OIT-1835',
      capturedAt: Date.now(),
      httpResponses: [],
      images: [],
    };
    const notePrompt = buildInternalNotePrompt(
      ctx,
      DEFAULT_SETTINGS,
      false,
      undefined,
      'jira-context-OIT-1835.txt'
    );
    expect(notePrompt).toContain('jira-context-OIT-1835.txt');
    expect(notePrompt).not.toContain('## Jira Ticket Context');

    const myCtx: MyTicketsContext = {
      siteOrigin: 'https://acloud-asia.atlassian.net',
      timeframe: '30d',
      totalCount: 1,
      capturedAt: Date.now(),
      stats: {
        totalTouched: 1,
        currentlyAssigned: 1,
        openAssignedToMe: 1,
        resolvedAssignedToMe: 0,
        resolvedCount: 0,
        openCount: 1,
        escalatedOrReassignedCount: 0,
        contributedOtherCount: 0,
        myCommentsCount: 0,
        myTransitionsCount: 0,
        myWorklogMinutes: 0,
        imagesCount: 0,
        escalatedToBreakdown: {},
        byStatus: { Open: 1 },
        byPriority: {},
        byProject: {},
        byIssueType: {},
      },
      tickets: [
        {
          key: 'MSS-1',
          summary: 'Sample ticket',
          status: 'Open',
          priority: 'Medium',
          issueType: 'Incident',
          project: 'MSS',
          reporter: 'Alice',
          created: '2026-12-01T00:00:00Z',
          updated: '2026-12-02T00:00:00Z',
          labels: [],
          descriptionPreview: 'Long text '.repeat(3000),
        },
      ],
    };

    const full = formatMyTicketsContextForPrompt(myCtx, FULL_CONTEXT_MAX_CHARS);
    expect(full).toContain('MSS-1');
    expect(full).not.toContain('truncated');

    const reportPrompt = buildPromptForMyTickets(
      myCtx,
      DEFAULT_SETTINGS,
      undefined,
      'jira-my-activity-30d.txt'
    );
    expect(reportPrompt).toContain('jira-my-activity-30d.txt');
    expect(reportPrompt).toContain('Total Cases in Period: 1');
    expect(reportPrompt).not.toContain('MSS-1');
  });

  it('builds a valid PKZIP archive containing report markdown and image entries', () => {
    const zip = buildZip([
      { path: 'jira-my-report-30d.md', data: textToUint8Array('# Report\nHello') },
      { path: 'images/MSS-1/01-shot.jpg', data: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]) },
    ]);
    // Local file header signature: PK\x03\x04
    expect(zip[0]).toBe(0x50);
    expect(zip[1]).toBe(0x4b);
    expect(zip[2]).toBe(0x03);
    expect(zip[3]).toBe(0x04);

    const decoded = new TextDecoder().decode(zip);
    expect(decoded).toContain('jira-my-report-30d.md');
    expect(decoded).toContain('images/MSS-1/01-shot.jpg');
    expect(decoded).toContain('# Report');
    // End of central directory signature: PK\x05\x06
    expect(zip[zip.length - 22]).toBe(0x50);
    expect(zip[zip.length - 21]).toBe(0x4b);
    expect(zip[zip.length - 20]).toBe(0x05);
    expect(zip[zip.length - 19]).toBe(0x06);
  });

  it('exports unlimited full comments, worklogs, and actions without truncation', () => {
    const myCtx: MyTicketsContext = {
      siteOrigin: 'https://acloud-asia.atlassian.net',
      timeframe: 'all',
      currentUser: { accountId: 'u1', displayName: 'Ocean Nguyen' },
      totalCount: 1,
      capturedAt: Date.now(),
      tickets: [
        {
          key: 'MSS-999',
          summary: 'Large ticket export test',
          status: 'Resolved',
          priority: 'High',
          issueType: 'Incident',
          project: 'MSS',
          reporter: 'Bob',
          created: '2026-11-01T00:00:00Z',
          updated: '2026-12-20T00:00:00Z',
          labels: [],
          descriptionPreview: 'D'.repeat(1200),
          myComments: [
            { date: '2026-11-02T00:00:00Z', author: 'Ocean Nguyen', body: 'First reply with full details.' },
            { date: '2026-11-05T00:00:00Z', author: 'Ocean Nguyen', body: 'Follow-up confirming fix.' },
          ],
          myWorklogs: [
            { date: '2026-11-02T00:00:00Z', minutes: 45, comment: 'Investigated logs' },
          ],
          myTimeSpentSeconds: 2700,
          myActions: Array.from({ length: 12 }, (_, idx) => ({
            date: `2026-11-${String(idx + 1).padStart(2, '0')}T00:00:00Z`,
            type: 'status' as const,
            detail: `Status Step ${idx} -> Step ${idx + 1}`,
          })),
        },
      ],
    };

    const output = formatMyTicketsContextForPrompt(myCtx, Number.POSITIVE_INFINITY);
    expect(output).not.toContain('truncated');
    expect(output).toContain('First reply with full details.');
    expect(output).toContain('Follow-up confirming fix.');
    expect(output).toContain('**45 min**: Investigated logs');
    expect(output).toContain('Status Step 0 -> Step 1');
    expect(output).toContain('Status Step 11 -> Step 12');
  });

  it('strips accessibility (opens in new window/tab) suffixes from Copilot responses', () => {
    const raw = [
      'Lee Shi Min (shimin@kdf.org.sg(opens in new window))',
      'Fajardo Paul John (paul@kdf.org.sg (opens in a new window))',
      'Help link (opens in new tab)',
    ].join('\n');
    const cleaned = cleanCopilotResponseText(raw);
    expect(cleaned).toBe(
      [
        'Lee Shi Min (shimin@kdf.org.sg)',
        'Fajardo Paul John (paul@kdf.org.sg)',
        'Help link',
      ].join('\n')
    );
  });

  it('collapses double-bold markers and strips redundant bold inside headings', () => {
    expect(cleanCopilotResponseText('Check ****VPN status**** now')).toBe(
      'Check **VPN status** now'
    );
    expect(markdownToProseMirrorHtml('### **Summary**\n\nNormal text.')).toBe(
      '<h3>Summary</h3><p>Normal text.</p>'
    );
  });
});
