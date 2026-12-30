import { describe, expect, it } from 'vitest';
import {
  EMAIL_TEMPLATES,
  MENTION_ID_PLACEHOLDER,
  MENTION_NAME_PLACEHOLDER,
  buildEmailTemplatePrompt,
  extractRecipientOverride,
  getEmailTemplate,
  renderEmailTemplate,
  resolveReplyRecipient,
  resolveRequestedRecipientFromPrompt,
  resolveTargetRecipientFromOverride,
} from '../email-templates';
import { DEFAULT_SETTINGS } from '../storage';
import type { JiraTicketContext } from '../types';

const SAMPLE_VARS = {
  reporterName: 'Alice Tan',
  currentUser: 'Ocean Nguyen',
  issueSummary: 'Cannot connect to office VPN',
};

describe('EMAIL_TEMPLATES', () => {
  it('defines all 10 unique templates with exact AI vs Instant flags', () => {
    expect(EMAIL_TEMPLATES.map((t) => t.id)).toEqual([
      'first-response',
      'acknowledgement-routing',
      'one-it-routing-nssg-itops',
      'status-follow-up',
      'first-follow-up',
      'second-follow-up',
      'third-follow-up',
      'cx-confirmed-closure',
      'wrong-ticket-reopen',
      'custom-email',
    ]);

    expect(getEmailTemplate('first-response').requiresCopilot).toBe(true);
    expect(getEmailTemplate('acknowledgement-routing').requiresCopilot).toBe(true);
    expect(getEmailTemplate('one-it-routing-nssg-itops').requiresCopilot).toBe(true);
    expect(getEmailTemplate('status-follow-up').requiresCopilot).toBe(true);
    expect(getEmailTemplate('third-follow-up').requiresCopilot).toBe(true);
    expect(getEmailTemplate('cx-confirmed-closure').requiresCopilot).toBe(true);
    expect(getEmailTemplate('custom-email').requiresCopilot).toBe(true);

    expect(getEmailTemplate('first-follow-up').requiresCopilot).toBe(false);
    expect(getEmailTemplate('second-follow-up').requiresCopilot).toBe(false);
    expect(getEmailTemplate('wrong-ticket-reopen').requiresCopilot).toBe(false);
  });

  it('never includes Regards/Best Regards signatures and fixes typos', () => {
    for (const tpl of EMAIL_TEMPLATES) {
      const rendered = renderEmailTemplate(tpl.id, SAMPLE_VARS, {
        understanding: 'VPN times out after Windows update.',
        probingOrResolution: '- Which OS build are you running?\n- Does LAN work?',
        issueDescription: 'VPN timeout after update.',
        tenantId: 'tenant-123',
        resolutionOrInfo: 'Pending LAN test.',
        resolution: 'Reset VPN profile and verified connection.',
        body: 'Here is an update on your **VPN** issue.\n\n- Step 1\n- Step 2',
      });

      expect(rendered.markdown.toLowerCase()).not.toContain('best regards');
      expect(rendered.markdown.toLowerCase()).not.toContain('regards,');
      expect(rendered.html).toContain(`data-mention-id="${MENTION_ID_PLACEHOLDER}"`);
      expect(rendered.html).toContain(`@${MENTION_NAME_PLACEHOLDER}`);
      expect(rendered.markdown).toContain('@Alice Tan');
      expect(rendered.plainText).not.toContain('the the ');
      expect(rendered.html).not.toContain('the the ');
    }
  });

  it('substitutes dynamic fields and formats HTML/Markdown properly', () => {
    const first = renderEmailTemplate(
      'first-response',
      SAMPLE_VARS,
      {
        understanding: 'User sees error 809 on VPN.',
        probingOrResolution: '- Confirm public IP\n- Test from another network',
      },
      { includeProbing: true }
    );
    expect(first.markdown).toContain('**Ocean Nguyen**');
    expect(first.html).toContain('<strong>aCloud Support</strong>');
    expect(first.html).toContain('<ul><li><p>Confirm public IP</p></li>');

    const closure = renderEmailTemplate('cx-confirmed-closure', SAMPLE_VARS, {
      resolution: 'Updated firewall NAT rule.',
    });
    expect(closure.markdown).toContain('Cannot connect to office VPN');
    expect(closure.markdown).toContain('Updated firewall NAT rule.');

    const third = renderEmailTemplate('third-follow-up', SAMPLE_VARS, {
      issueDescription: 'VPN error 809',
      tenantId: 'abc-999',
      resolutionOrInfo: 'Awaiting logs',
    });
    expect(third.markdown).toContain('abc-999');
    expect(third.html).toContain('<strong>Subscription / Tenant ID:</strong> abc-999');
  });

  it('builds compact follow-up prompts for dynamic templates', () => {
    const ctx: JiraTicketContext = {
      issueKey: 'MSS-2387',
      pageUrl: 'https://acloud-asia.atlassian.net/browse/MSS-2387',
      pageTitle: 'MSS-2387',
      capturedAt: Date.now(),
      httpResponses: [],
      images: [],
    };
    const followUp = buildEmailTemplatePrompt('third-follow-up', ctx, DEFAULT_SETTINGS, true);
    expect(followUp).toContain('MSS-2387');
    expect(followUp).toContain('"tenantId"');
    expect(followUp).not.toContain('## Jira Ticket Context');
  });

  it('omits probing questions by default and includes them only when enabled', () => {
    const ctx: JiraTicketContext = {
      issueKey: 'MSS-2387',
      pageUrl: 'https://acloud-asia.atlassian.net/browse/MSS-2387',
      pageTitle: 'MSS-2387',
      capturedAt: Date.now(),
      httpResponses: [],
      images: [],
    };
    const defaultPrompt = buildEmailTemplatePrompt(
      'first-response',
      ctx,
      DEFAULT_SETTINGS,
      true
    );
    expect(defaultPrompt).toContain('"understanding"');
    expect(defaultPrompt).not.toContain('"probingOrResolution"');

    const defaultRendered = renderEmailTemplate('first-response', SAMPLE_VARS, {
      understanding: 'User sees Error 67.',
    });
    expect(defaultRendered.markdown).toContain('User sees Error 67.');
    expect(defaultRendered.markdown).not.toContain('Could you please share any additional details');
    expect(defaultRendered.html).not.toContain('Could you please share any additional details');

    const routing = renderEmailTemplate('acknowledgement-routing', SAMPLE_VARS, {
      requestSummary: 'You need assistance resetting MFA for your Microsoft 365 account.',
    });
    expect(routing.markdown).toContain('@Alice Tan');
    expect(routing.markdown).toContain('**aCloud Support**');
    expect(routing.markdown).toContain('resetting MFA for your Microsoft 365 account');
    expect(routing.markdown.toLowerCase()).toContain('routed to the next available engineer');
    expect(routing.html).toContain('<strong>aCloud Support</strong>');
    expect(routing.markdown.toLowerCase()).not.toContain('best regards');

    const oneItRouting = renderEmailTemplate(
      'one-it-routing-nssg-itops',
      {
        ...SAMPLE_VARS,
        issueKey: 'OIT-1822',
        ticketUrl: 'https://acloud-asia.atlassian.net/browse/OIT-1822',
      },
      {
        requestSummary: 'You requested firewall access to the staging server.',
      }
    );
    expect(oneItRouting.markdown).toContain('@Alice Tan');
    expect(oneItRouting.markdown).toContain('**One IT Helpdesk**');
    expect(oneItRouting.markdown).toContain('firewall access to the staging server');
    expect(oneItRouting.markdown).toContain('**NSSG Apps team**');
    expect(oneItRouting.html).toContain('firewall access to the staging server');
    expect(oneItRouting.html).toContain('<strong>NSSG Apps team</strong>');
    expect(oneItRouting.markdown.toLowerCase()).not.toContain('best regards');
    expect(oneItRouting.teamsAnnouncement).toContain('Hi NSSG Apps Team,');
    expect(oneItRouting.teamsAnnouncement).toContain('OIT-1822');
    expect(oneItRouting.teamsAnnouncement).toContain('firewall access to the staging server');
    expect(oneItRouting.teamsAnnouncement).toContain(
      'https://acloud-asia.atlassian.net/browse/OIT-1822'
    );
    expect(oneItRouting.html).not.toContain('Hi NSSG Apps Team,');
    expect(oneItRouting.html).not.toContain('routed ticket OIT-1822');

    const oneItRoutingItOps = renderEmailTemplate(
      'one-it-routing-nssg-itops',
      {
        ...SAMPLE_VARS,
        issueKey: 'OIT-1822',
        ticketUrl: 'https://acloud-asia.atlassian.net/browse/OIT-1822',
      },
      {
        requestSummary: 'You requested firewall access to the staging server.',
      },
      { routingTeam: 'it-ops' }
    );
    expect(oneItRoutingItOps.markdown).toContain('**IT Ops team**');
    expect(oneItRoutingItOps.html).toContain('<strong>IT Ops team</strong>');
    expect(oneItRoutingItOps.teamsAnnouncement).toContain('Hi IT Ops Team,');
    expect(oneItRoutingItOps.teamsAnnouncement).toContain('OIT-1822');
    expect(oneItRoutingItOps.teamsAnnouncement).toContain('firewall access to the staging server');
    expect(oneItRoutingItOps.teamsAnnouncement).toContain(
      'https://acloud-asia.atlassian.net/browse/OIT-1822'
    );
    expect(oneItRoutingItOps.html).not.toContain('Hi IT Ops Team,');

    const statusUpdate = renderEmailTemplate('status-follow-up', SAMPLE_VARS, {
      currentStatus: 'We reproduced the VPN timeout and escalated to the firewall team.',
      nextStepsOrNeeded: '- Share your public IP\n- Confirm availability for a remote session',
    });
    expect(statusUpdate.markdown).toContain('@Alice Tan');
    expect(statusUpdate.markdown).toContain('**Current Status:**');
    expect(statusUpdate.markdown).toContain('We reproduced the VPN timeout');
    expect(statusUpdate.markdown).toContain('**Next Steps / Action Required:**');
    expect(statusUpdate.html).toContain('<strong>Current Status:</strong>');
    expect(statusUpdate.html).toContain('<ul><li><p>Share your public IP</p></li>');
    expect(statusUpdate.markdown.toLowerCase()).not.toContain('best regards');

    const withProbingPrompt = buildEmailTemplatePrompt(
      'first-response',
      ctx,
      DEFAULT_SETTINGS,
      true,
      { includeProbing: true }
    );
    expect(withProbingPrompt).toContain('"probingOrResolution"');
  });

  it('builds Markdown prompt and strips duplicate greeting/sign-off for custom-email', () => {
    const ctx: JiraTicketContext = {
      issueKey: 'MSS-2387',
      pageUrl: 'https://acloud-asia.atlassian.net/browse/MSS-2387',
      pageTitle: 'MSS-2387',
      capturedAt: Date.now(),
      httpResponses: [],
      images: [],
    };
    const customPrompt = buildEmailTemplatePrompt(
      'custom-email',
      ctx,
      DEFAULT_SETTINGS,
      true,
      { customPrompt: 'Ask customer to confirm VPN client version and schedule a call.' }
    );
    expect(customPrompt).toContain('Ask customer to confirm VPN client version and schedule a call.');
    expect(customPrompt).not.toContain('```json');

    const rendered = renderEmailTemplate('custom-email', SAMPLE_VARS, {
      body: 'Hello Alice,\n\nWe checked the **VPN logs** and found:\n\n- Error 809 on gateway\n- Firewall port blocked\n\nBest regards,\nOcean',
    });
    expect(rendered.markdown).toContain('Hi @Alice Tan,');
    expect(rendered.markdown).not.toContain('Hello Alice,');
    expect(rendered.markdown.toLowerCase()).not.toContain('best regards');
    expect(rendered.html).toContain('<strong>VPN logs</strong>');
    expect(rendered.html).toContain('<ul><li><p>Error 809 on gateway</p></li>');
  });
});

describe('resolveReplyRecipient', () => {
  const reporter = {
    accountId: 'rep-1',
    displayName: 'Original Reporter',
    emailAddress: 'reporter@customer.com',
  };
  const participant = {
    accountId: 'part-1',
    displayName: 'Active Participant',
    emailAddress: 'colleague@customer.com',
  };
  const agent = {
    accountId: 'agent-1',
    displayName: 'Ocean Nguyen',
    emailAddress: 'ocean@acloud.asia',
  };
  const assignee = {
    accountId: 'agent-2',
    displayName: 'Jatin Rajput',
    emailAddress: 'jatin@acloud.asia',
  };

  it('returns the latest responding request participant over the original reporter', () => {
    const resolved = resolveReplyRecipient({
      reporter,
      participants: [participant],
      currentUser: agent,
      assignee,
      comments: [
        { author: reporter, isPublic: true, created: '2026-12-28T01:00:00Z' },
        { author: agent, isPublic: true, created: '2026-12-28T02:00:00Z' },
        { author: participant, isPublic: true, created: '2026-12-28T03:00:00Z' },
      ],
    });
    expect(resolved?.emailAddress).toBe('colleague@customer.com');
  });

  it('ignores internal notes, bots, and agent/assignee replies', () => {
    const resolved = resolveReplyRecipient({
      reporter,
      participants: [participant],
      currentUser: agent,
      assignee,
      comments: [
        { author: participant, isPublic: true, created: '2026-12-28T03:00:00Z' },
        { author: reporter, isPublic: false, created: '2026-12-28T04:00:00Z' },
        { author: assignee, isPublic: true, created: '2026-12-28T05:00:00Z' },
        {
          author: { accountId: 'bot-1', displayName: 'Jira Bot', accountType: 'app' },
          isPublic: true,
          created: '2026-12-28T06:00:00Z',
        },
        {
          author: {
            accountId: 'other-agent',
            displayName: 'Another Engineer',
            emailAddress: 'helper@acloud.asia',
          },
          isPublic: true,
          created: '2026-12-28T07:00:00Z',
        },
      ],
    });
    expect(resolved?.emailAddress).toBe('colleague@customer.com');
  });

  it('falls back to reporter when no customer comments exist', () => {
    const resolved = resolveReplyRecipient({
      reporter,
      participants: [participant],
      currentUser: agent,
      assignee,
      comments: [{ author: agent, isPublic: true, created: '2026-12-28T02:00:00Z' }],
    });
    expect(resolved?.emailAddress).toBe('reporter@customer.com');
  });

  it('adds participant addressing note to prompts when replyRecipient differs from reporter', () => {
    const ctx: JiraTicketContext = {
      issueKey: 'MSS-2405',
      pageUrl: 'https://acloud-asia.atlassian.net/browse/MSS-2405',
      pageTitle: 'MSS-2405',
      capturedAt: Date.now(),
      reporter,
      replyRecipient: participant,
      participants: [participant],
      httpResponses: [],
      images: [],
    };
    const prompt = buildEmailTemplatePrompt('custom-email', ctx, DEFAULT_SETTINGS, true, {
      customPrompt: 'Confirm licence assignment.',
    });
    expect(prompt).toContain('Active Participant');
    expect(prompt).toContain('Original Reporter');
  });

  it('extracts RECIPIENT override line and resolves requested recipients flexibly', () => {
    const extracted = extractRecipientOverride(
      'RECIPIENT: Charlie Lim <charlie@customer.com>\n\nPlease confirm your availability.'
    );
    expect(extracted.recipientQuery).toBe('Charlie Lim <charlie@customer.com>');
    expect(extracted.body).toBe('Please confirm your availability.');

    const noOverride = extractRecipientOverride('Normal email body.');
    expect(noOverride.recipientQuery).toBeUndefined();
    expect(noOverride.body).toBe('Normal email body.');

    const charlie = {
      accountId: 'p-2',
      displayName: 'Charlie Lim',
      emailAddress: 'charlie@customer.com',
    };
    const candidates = [reporter, participant, charlie];

    expect(resolveTargetRecipientFromOverride('charlie@customer.com', candidates)?.accountId).toBe(
      'p-2'
    );
    expect(resolveTargetRecipientFromOverride('Charlie', candidates)?.accountId).toBe('p-2');
    expect(resolveTargetRecipientFromOverride('shimin@kdf.org.sg', candidates)).toEqual({
      emailAddress: 'shimin@kdf.org.sg',
      displayName: 'shimin@kdf.org.sg',
    });

    expect(
      resolveRequestedRecipientFromPrompt('Please reply to Charlie about the schedule', candidates)
        ?.accountId
    ).toBe('p-2');
    expect(
      resolveRequestedRecipientFromPrompt(
        'Email shimin@kdf.org.sg with the licence count',
        candidates
      )?.emailAddress
    ).toBe('shimin@kdf.org.sg');
  });
});
