import {
  formatTicketContextForPrompt,
  markdownToProseMirrorHtml,
} from './context-formatter';
import type {
  EmailTemplateId,
  ExtensionSettings,
  JiraTicketContext,
  JiraUserInfo,
  RoutingTeam,
} from './types';

export interface EmailTemplateDynamicField {
  key: string;
  label: string;
  instruction: string;
}

export interface EmailTemplateDefinition {
  id: EmailTemplateId;
  name: string;
  description: string;
  requiresCopilot: boolean;
  hasCustomerMention: boolean;
  greetingPrefix?: string;
  dynamicFields: EmailTemplateDynamicField[];
}

export interface EmailTemplateVars {
  reporterName: string;
  currentUser: string;
  issueSummary: string;
  issueKey?: string;
  ticketUrl?: string;
}

export interface RenderedEmailTemplate {
  markdown: string;
  html: string;
  plainText: string;
  greetingPrefix: string;
  bodyAfterMentionHtml: string;
  bodyAfterMentionPlain: string;
  hasCustomerMention: boolean;
  teamsAnnouncement?: string;
}

export const MENTION_ID_PLACEHOLDER = '__MENTION_ID__';
export const MENTION_NAME_PLACEHOLDER = '__MENTION_NAME__';

export const EMAIL_TEMPLATES: EmailTemplateDefinition[] = [
  {
    id: 'first-response',
    name: '1st Response',
    description: 'Initial greeting with AI-drafted understanding and probing questions or resolution.',
    requiresCopilot: true,
    hasCustomerMention: true,
    greetingPrefix: 'Hello ',
    dynamicFields: [
      {
        key: 'understanding',
        label: 'Understanding of the issue',
        instruction:
          'Write a concise, clear summary of what the customer is experiencing based on the ticket description, comments, HTTP data, and all attached images.',
      },
      {
        key: 'probingOrResolution',
        label: 'Probing questions / Resolution',
        instruction:
          'Write clear bullet points of probing questions to gather missing details, OR the resolution/troubleshooting steps if already available from the ticket.',
      },
    ],
  },
  {
    id: 'acknowledgement-routing',
    name: 'Acknowledgement & Routing',
    description:
      'Professional acknowledgement confirming receipt and context of the request while routing to an available engineer.',
    requiresCopilot: true,
    hasCustomerMention: true,
    greetingPrefix: 'Hello ',
    dynamicFields: [
      {
        key: 'requestSummary',
        label: 'Summary of what the customer wants',
        instruction:
          'Write 1-2 concise, neutral sentences summarizing what the customer is requesting or experiencing based on the ticket description, comments, HTTP data, and all attached images.',
      },
    ],
  },
  {
    id: 'one-it-routing-nssg-itops',
    name: 'One IT - Route to NSSG / IT Ops',
    description:
      'AI-drafted One IT Helpdesk acknowledgement confirming receipt and request context while routing to the NSSG Apps or IT Ops team.',
    requiresCopilot: true,
    hasCustomerMention: true,
    greetingPrefix: 'Hello ',
    dynamicFields: [
      {
        key: 'requestSummary',
        label: 'Summary of what the customer wants',
        instruction:
          'Write 1-2 concise, neutral sentences summarizing what the customer is requesting or experiencing based on the ticket description, comments, HTTP data, and all attached images.',
      },
    ],
  },
  {
    id: 'status-follow-up',
    name: 'Current Status Follow Up',
    description:
      'AI-drafted update summarizing current ticket progress, next steps, and any pending customer action.',
    requiresCopilot: true,
    hasCustomerMention: true,
    greetingPrefix: 'Hi ',
    dynamicFields: [
      {
        key: 'currentStatus',
        label: 'Current status & progress',
        instruction:
          'Write a concise, factual summary of the current ticket status, investigation progress, and latest actions taken based on comments, changelog, HTTP data, and all attached images.',
      },
      {
        key: 'nextStepsOrNeeded',
        label: 'Next steps / Action required',
        instruction:
          'Write clear bullet points covering the next steps our team is taking and/or any specific update, confirmation, or information needed from the customer.',
      },
    ],
  },
  {
    id: 'first-follow-up',
    name: '1st Follow Up',
    description: 'Polite initial check-in asking for any updates from the customer.',
    requiresCopilot: false,
    hasCustomerMention: true,
    greetingPrefix: 'Hi ',
    dynamicFields: [],
  },
  {
    id: 'second-follow-up',
    name: '2nd Follow Up',
    description: 'Gentle reminder asking for approval to archive if no further concerns.',
    requiresCopilot: false,
    hasCustomerMention: true,
    greetingPrefix: 'Hi ',
    dynamicFields: [],
  },
  {
    id: 'third-follow-up',
    name: '3rd Follow Up',
    description: 'Temporary closure notice with AI-filled case summary (no signature/regards).',
    requiresCopilot: true,
    hasCustomerMention: true,
    greetingPrefix: 'Hello ',
    dynamicFields: [
      {
        key: 'issueDescription',
        label: 'Brief description',
        instruction: 'One concise sentence summarizing the reported issue.',
      },
      {
        key: 'tenantId',
        label: 'Subscription / Tenant ID',
        instruction:
          'Extract the Subscription ID or Tenant ID from the ticket text, comments, custom fields, or images. If not found, return "N/A".',
      },
      {
        key: 'resolutionOrInfo',
        label: 'Summary of resolution or pending info',
        instruction:
          'Summarize the resolution provided so far or the pending information required from the customer.',
      },
    ],
  },
  {
    id: 'cx-confirmed-closure',
    name: 'CX Confirmed Closure',
    description: 'Closure confirmation with issue summary and AI-drafted resolution summary.',
    requiresCopilot: true,
    hasCustomerMention: true,
    greetingPrefix: 'Hi ',
    dynamicFields: [
      {
        key: 'resolution',
        label: 'Summary of resolution provided',
        instruction:
          'Write a concise, clear summary of the resolution or fix provided in this ticket.',
      },
    ],
  },
  {
    id: 'wrong-ticket-reopen',
    name: 'Wrong Ticket Reopen - Process Email',
    description: 'Process reminder asking customers not to reply to closed/existing tickets.',
    requiresCopilot: false,
    hasCustomerMention: true,
    greetingPrefix: 'Hi ',
    dynamicFields: [],
  },
  {
    id: 'custom-email',
    name: 'Custom Email',
    description:
      'Type your own prompt — Copilot drafts a formatted customer email and prefills Jira with the customer tagged.',
    requiresCopilot: true,
    hasCustomerMention: true,
    greetingPrefix: 'Hi ',
    dynamicFields: [],
  },
];

export function getEmailTemplate(id?: EmailTemplateId): EmailTemplateDefinition {
  return EMAIL_TEMPLATES.find((t) => t.id === id) ?? EMAIL_TEMPLATES[0];
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function mentionHtmlSpan(): string {
  return `<span data-mention-id="${MENTION_ID_PLACEHOLDER}" data-access-level="CONTAINER">@${MENTION_NAME_PLACEHOLDER}</span>`;
}

function formatTextBlockToHtml(text: string): string {
  const cleaned = text.replace(/\r\n/g, '\n').trim();
  if (!cleaned) return '';

  const blocks = cleaned.split(/\n{2,}/);
  const htmlParts: string[] = [];

  for (const block of blocks) {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length === 0) continue;

    const allBullets = lines.every((l) => /^[-*•]\s+/.test(l));
    if (allBullets) {
      const items = lines
        .map((l) => `<li><p>${escapeHtml(l.replace(/^[-*•]\s+/, ''))}</p></li>`)
        .join('');
      htmlParts.push(`<ul>${items}</ul>`);
    } else {
      const joined = lines.map(escapeHtml).join('<br>');
      htmlParts.push(`<p>${joined}</p>`);
    }
  }

  return htmlParts.join('');
}

function cleanVal(val: string | undefined, fallback: string): string {
  const trimmed = (val ?? '').trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

export interface EmailTemplateRenderOptions {
  includeProbing?: boolean;
  attachedContextFilename?: string;
  routingTeam?: RoutingTeam;
  customPrompt?: string;
}

function stripAccidentalGreetingAndSignOff(markdown: string): string {
  let text = markdown.replace(/\r\n/g, '\n').trim();
  const outerFenceMatch = text.match(/^```(?:markdown|md)?\s*\n([\s\S]*?)\n```$/i);
  if (outerFenceMatch) {
    text = outerFenceMatch[1].trim();
  }
  text = text.replace(/^(?:hi|hello|dear)\b[^\n]{0,80},\s*\n+/i, '');
  text = text.replace(
    /\n+(?:best\s+regards|kind\s+regards|warm\s+regards|regards|sincerely|cheers),?(?:\s*\n[^\n]{0,80}){0,2}\s*$/i,
    ''
  );
  return text.trim();
}

export function getActiveDynamicFields(
  templateId: EmailTemplateId,
  options?: EmailTemplateRenderOptions
): EmailTemplateDynamicField[] {
  const template = getEmailTemplate(templateId);
  if (templateId === 'first-response' && options?.includeProbing !== true) {
    return template.dynamicFields.filter((f) => f.key !== 'probingOrResolution');
  }
  return template.dynamicFields;
}

export interface ReplyCommentEntry {
  author?: JiraUserInfo & { accountType?: string };
  isPublic?: boolean;
  created?: string;
}

function sameUser(a?: JiraUserInfo, b?: JiraUserInfo): boolean {
  if (!a || !b) return false;
  if (a.accountId && b.accountId) return a.accountId === b.accountId;
  if (a.emailAddress && b.emailAddress) {
    return a.emailAddress.trim().toLowerCase() === b.emailAddress.trim().toLowerCase();
  }
  return false;
}

function emailDomain(email?: string): string {
  if (!email) return '';
  const at = email.lastIndexOf('@');
  return at >= 0 ? email.slice(at + 1).trim().toLowerCase() : '';
}

export function resolveReplyRecipient(input: {
  reporter?: JiraUserInfo;
  participants?: JiraUserInfo[];
  currentUser?: JiraUserInfo;
  assignee?: JiraUserInfo;
  comments?: ReplyCommentEntry[];
}): JiraUserInfo | undefined {
  const { reporter, participants = [], currentUser, assignee, comments = [] } = input;
  const knownCustomers = [reporter, ...participants].filter(
    (u): u is JiraUserInfo => Boolean(u)
  );

  const enrichUser = (u: JiraUserInfo): JiraUserInfo => {
    const match = knownCustomers.find((kc) => sameUser(kc, u));
    return {
      accountId: u.accountId ?? match?.accountId,
      displayName: u.displayName ?? match?.displayName,
      emailAddress: u.emailAddress ?? match?.emailAddress,
    };
  };

  const currentDomain = emailDomain(currentUser?.emailAddress);
  const reporterDomain = emailDomain(reporter?.emailAddress);
  const agentDomain =
    currentDomain && reporterDomain && currentDomain !== reporterDomain ? currentDomain : '';

  const ordered = comments.map((comment, idx) => ({ comment, idx }));
  ordered.sort((a, b) => {
    const ta = a.comment.created ? Date.parse(a.comment.created) : Number.NaN;
    const tb = b.comment.created ? Date.parse(b.comment.created) : Number.NaN;
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
      return ta - tb;
    }
    return a.idx - b.idx;
  });

  for (let i = ordered.length - 1; i >= 0; i--) {
    const c = ordered[i].comment;
    if (!c.author || c.isPublic === false) continue;
    if (c.author.accountType === 'app') continue;
    if (sameUser(c.author, currentUser) || sameUser(c.author, assignee)) continue;

    if (knownCustomers.some((kc) => sameUser(kc, c.author))) {
      return enrichUser(c.author);
    }
    if (c.isPublic === true) {
      if (agentDomain && emailDomain(c.author.emailAddress) === agentDomain) continue;
      return enrichUser(c.author);
    }
  }

  return reporter;
}

function buildRecipientPromptNote(context: JiraTicketContext): string {
  const recipient = context.replyRecipient;
  if (!recipient || sameUser(recipient, context.reporter)) return '';
  const recipientName = recipient.displayName || recipient.emailAddress || 'the customer';
  const reporterName =
    context.reporter?.displayName || context.reporter?.emailAddress || 'the original reporter';
  return `Note: You are replying to ${recipientName} (the request participant who most recently replied on this ticket, rather than the original reporter ${reporterName}). Address the email to them.`;
}

function buildKnownPeopleBlock(context: JiraTicketContext): string {
  const raw = [context.reporter, ...(context.participants ?? [])].filter(
    (u): u is JiraUserInfo => Boolean(u && (u.displayName || u.emailAddress))
  );
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const u of raw) {
    const key = u.accountId
      ? `id:${u.accountId}`
      : u.emailAddress
        ? `em:${u.emailAddress.trim().toLowerCase()}`
        : `nm:${(u.displayName ?? '').trim().toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const label =
      u.displayName && u.emailAddress
        ? `${u.displayName} <${u.emailAddress}>`
        : u.displayName || u.emailAddress || '';
    if (label) lines.push(`- ${label}`);
  }
  return lines.length > 0 ? `Known ticket people:\n${lines.join('\n')}` : '';
}

export function extractRecipientOverride(rawResponse: string): {
  recipientQuery?: string;
  body: string;
} {
  const normalized = rawResponse.replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');
  let firstIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim().length > 0) {
      firstIdx = i;
      break;
    }
  }
  if (firstIdx < 0) return { body: rawResponse };
  const match = lines[firstIdx].trim().match(/^(?:\*\*)?recipient(?:\*\*)?\s*:\s*(.+)$/i);
  if (!match) return { body: rawResponse };
  let value = match[1].trim().replace(/^["'`]+|["'`]+$/g, '').trim();
  if (value.startsWith('<') && value.endsWith('>')) {
    value = value.slice(1, -1).trim();
  }
  if (!value || /^(?:none|default|n\/a|reporter)$/i.test(value)) {
    return { body: lines.slice(firstIdx + 1).join('\n').trim() };
  }
  return {
    recipientQuery: value,
    body: lines.slice(firstIdx + 1).join('\n').trim(),
  };
}

export function resolveTargetRecipientFromOverride(
  query: string | undefined,
  candidates: JiraUserInfo[]
): JiraUserInfo | undefined {
  const raw = (query ?? '').trim();
  if (!raw) return undefined;

  const emailMatch = raw.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i);
  const extractedEmail = emailMatch ? emailMatch[0].toLowerCase() : '';
  const cleanedName = raw
    .replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, '')
    .replace(/[<>"'`(),@]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (extractedEmail) {
    const byEmail = candidates.find(
      (c) => c.emailAddress?.trim().toLowerCase() === extractedEmail
    );
    if (byEmail) return byEmail;
  }

  const lowerName = (cleanedName || raw.replace(/^@+/, '')).toLowerCase();
  if (lowerName) {
    const exactName = candidates.find(
      (c) => c.displayName?.trim().toLowerCase() === lowerName
    );
    if (exactName) return exactName;

    const partial = candidates.find((c) => {
      const dn = c.displayName?.trim().toLowerCase() ?? '';
      const local = (c.emailAddress?.split('@')[0] ?? '').toLowerCase();
      return (
        (dn && (dn.includes(lowerName) || lowerName.includes(dn))) ||
        (local && local === lowerName)
      );
    });
    if (partial) return partial;
  }

  if (extractedEmail) {
    return {
      emailAddress: emailMatch![0],
      displayName: cleanedName || emailMatch![0],
    };
  }
  return { displayName: raw.replace(/^@+/, '') };
}

export function resolveRequestedRecipientFromPrompt(
  prompt: string | undefined,
  candidates: JiraUserInfo[]
): JiraUserInfo | undefined {
  const text = (prompt ?? '').trim();
  if (!text) return undefined;

  // Direct email mention anywhere in the prompt takes top priority
  const anyEmail = text.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i);
  if (anyEmail) {
    return resolveTargetRecipientFromOverride(anyEmail[0], candidates);
  }

  // Targeted phrase such as "reply to Charlie", "email Alice Tan", "tag Bob"
  const phraseMatch = text.match(
    /(?:reply\s+to|respond\s+to|email|write\s+to|address\s+to|tag|mention|tell|inform|ask|notify|for)\s+@?([a-z][a-z.'-]*(?:\s+[a-z][a-z.'-]*){0,2})/i
  );
  if (phraseMatch) {
    const words = phraseMatch[1].trim().split(/\s+/);
    for (let len = words.length; len >= 1; len--) {
      const target = words.slice(0, len).join(' ');
      const matched = resolveTargetRecipientFromOverride(target, candidates);
      if (
        matched &&
        candidates.some(
          (c) =>
            (matched.accountId && c.accountId === matched.accountId) ||
            (matched.emailAddress &&
              c.emailAddress?.toLowerCase() === matched.emailAddress.toLowerCase()) ||
            (matched.displayName &&
              c.displayName?.toLowerCase() === matched.displayName.toLowerCase())
        )
      ) {
        return matched;
      }
    }
  }

  return undefined;
}

export function buildEmailTemplatePrompt(
  templateId: EmailTemplateId,
  context: JiraTicketContext,
  settings: ExtensionSettings,
  isFollowUp: boolean,
  options?: EmailTemplateRenderOptions
): string {
  const recipientNote = buildRecipientPromptNote(context);

  if (templateId === 'custom-email') {
    const userRequest = (options?.customPrompt ?? '').trim();
    const knownPeopleBlock = buildKnownPeopleBlock(context);
    const header = [
      'Draft a professional, well-formatted customer support email body based on the ticket context and the user request below.',
      ...(recipientNote ? [recipientNote] : []),
      ...(knownPeopleBlock ? ['', knownPeopleBlock] : []),
      '',
      'User request:',
      userRequest || 'Write a clear, helpful customer update based on the latest ticket context.',
      '',
      'Formatting rules:',
      '- If the user\'s request specifies replying to a particular person (even if they have not replied before), put a single first line `RECIPIENT: <their exact email or full name>` before the email body. If the user did not specify a particular person, omit the RECIPIENT line.',
      '- Return ONLY the email body in clean Markdown. Use plain normal text for regular sentences; keep bolding minimal (only short section labels or key terms when truly needed — NEVER bold whole sentences or excessive words mid-sentence). Use `- ` bullets or numbered lists for steps.',
      '- Do NOT wrap the response in JSON or a code block.',
      '- Do NOT include any opening greeting (e.g., "Hi ...", "Hello ...", "Dear ...") — the customer @mention greeting is added automatically.',
      '- Do NOT include any closing signature or sign-off (e.g., "Best regards", "Regards", "Thanks") — the engineer has their own signature.',
    ].join('\n');

    if (isFollowUp) {
      return [
        `Using the context and images already shared in this chat for ${context.issueKey ?? 'this ticket'}:`,
        '',
        header,
      ].join('\n');
    }

    const formattedContext = options?.attachedContextFilename
      ? `The complete, untruncated Jira ticket context is attached as \`${options.attachedContextFilename}\`. Read the entire attached file carefully before drafting the email.`
      : formatTicketContextForPrompt(context, {
          includeRawHttp: settings.includeRawHttp,
          maxChars: settings.maxContextChars,
        });

    const imageInstruction =
      context.images.length > 0
        ? `There are ${context.images.length} attached ticket image(s). Inspect every attached image carefully for error details, IDs, or screenshots.`
        : 'No images were found on this ticket.';

    return [
      'You are an aCloud Support assistant.',
      imageInstruction,
      '',
      header,
      '',
      '---',
      formattedContext,
    ].join('\n');
  }

  const template = getEmailTemplate(templateId);
  const fields = getActiveDynamicFields(templateId, options);
  const schemaLines = fields
    .map((f) => `  "${f.key}": "<${f.instruction}>"`)
    .join(',\n');

  const keys = fields.map((f) => f.key);
  const header = [
    `Fill ONLY the dynamic fields for the "${template.name}" aCloud Support email template.`,
    ...(recipientNote ? [recipientNote] : []),
    'Do NOT include greetings, signatures, or "Best Regards".',
    'Keep each value concise, accurate, and ready to paste into a customer email.',
    'Keep formatting natural and restrained: use plain normal text for sentences and avoid excessive **bold** formatting.',
    'Use `- ` bullets when listing multiple items or probing questions.',
    '',
    `Return ONLY a valid JSON object inside a \`\`\`json code block with these exact keys (${keys.join(', ')}):`,
    '```json',
    '{',
    schemaLines,
    '}',
    '```',
  ].join('\n');

  if (isFollowUp) {
    return [
      `Using the context and images already shared in this chat for ${context.issueKey ?? 'this ticket'}:`,
      '',
      header,
    ].join('\n');
  }

  const formattedContext = options?.attachedContextFilename
    ? `The complete, untruncated Jira ticket context is attached as \`${options.attachedContextFilename}\`. Read the entire attached file carefully before filling the JSON fields.`
    : formatTicketContextForPrompt(context, {
        includeRawHttp: settings.includeRawHttp,
        maxChars: settings.maxContextChars,
      });

  const imageInstruction =
    context.images.length > 0
      ? `There are ${context.images.length} attached ticket image(s). Inspect every attached image carefully for error details, IDs, or screenshots.`
      : 'No images were found on this ticket.';

  return [
    'You are an aCloud Support assistant.',
    imageInstruction,
    '',
    header,
    '',
    '---',
    formattedContext,
  ].join('\n');
}

export function renderEmailTemplate(
  templateId: EmailTemplateId,
  vars: EmailTemplateVars,
  dynamicValues?: Record<string, string>,
  options?: EmailTemplateRenderOptions
): RenderedEmailTemplate {
  const reporter = vars.reporterName.trim() || 'Customer';
  const agent = vars.currentUser.trim() || 'aCloud Support Associate';
  const summary = vars.issueSummary.trim() || 'Support Request';
  const mentionMd = `@${reporter}`;

  const wrapWithGreeting = (
    greetingPrefix: string,
    afterMentionMd: string,
    afterMentionHtml: string,
    afterMentionPlain: string
  ): RenderedEmailTemplate => {
    const greetingMd = `${greetingPrefix}${mentionMd},`;
    const markdown = `${greetingMd}\n\n${afterMentionMd.trim()}`;
    const html = `<p>${escapeHtml(greetingPrefix)}${mentionHtmlSpan()},</p>${afterMentionHtml}`;
    const plainText = `${greetingMd}\n\n${afterMentionPlain.trim()}`;
    return {
      markdown,
      html,
      plainText,
      greetingPrefix,
      bodyAfterMentionHtml: `<p>,</p>${afterMentionHtml}`,
      bodyAfterMentionPlain: `,\n\n${afterMentionPlain.trim()}`,
      hasCustomerMention: true,
    };
  };

  switch (templateId) {
    case 'first-response': {
      const includeProbing = options?.includeProbing === true;
      const understanding = cleanVal(
        dynamicValues?.understanding,
        summary
      );
      const probing = includeProbing
        ? cleanVal(
            dynamicValues?.probingOrResolution,
            '- Could you please share any additional details or screenshots that might help us investigate further?'
          )
        : '';

      const bodyMd = [
        'Greetings from **aCloud Support**!',
        `My name is **${agent}**, and I am the Cloud Support Associate who will be assisting you with this support request.`,
        'Based on the case description, we understand that:',
        understanding,
        ...(probing ? [probing] : []),
        'We are working on your request and will get back to you with an update soon.',
        'Please feel free to reach out if you have any queries or concerns.',
        'Looking forward to hearing from you.',
      ].join('\n\n');

      const bodyHtml = [
        '<p>Greetings from <strong>aCloud Support</strong>!</p>',
        `<p>My name is <strong>${escapeHtml(agent)}</strong>, and I am the Cloud Support Associate who will be assisting you with this support request.</p>`,
        '<p>Based on the case description, we understand that:</p>',
        formatTextBlockToHtml(understanding),
        ...(probing ? [formatTextBlockToHtml(probing)] : []),
        '<p>We are working on your request and will get back to you with an update soon.</p>',
        '<p>Please feel free to reach out if you have any queries or concerns.</p>',
        '<p>Looking forward to hearing from you.</p>',
      ].join('');

      const bodyPlain = [
        'Greetings from aCloud Support!',
        `My name is ${agent}, and I am the Cloud Support Associate who will be assisting you with this support request.`,
        'Based on the case description, we understand that:',
        understanding,
        ...(probing ? [probing] : []),
        'We are working on your request and will get back to you with an update soon.',
        'Please feel free to reach out if you have any queries or concerns.',
        'Looking forward to hearing from you.',
      ].join('\n\n');

      return wrapWithGreeting('Hello ', bodyMd, bodyHtml, bodyPlain);
    }

    case 'acknowledgement-routing': {
      const requestSummary = cleanVal(
        dynamicValues?.requestSummary,
        `We have received your request regarding "${summary}".`
      );

      const bodyMd = [
        'Greetings from **aCloud Support**!',
        'Thank you for reaching out. We have received your support request regarding:',
        requestSummary,
        'Your ticket is currently being routed to the next available engineer who will assist you further. We kindly appreciate your patience and will get back to you with an update as soon as possible.',
        'In the meantime, please feel free to reply to this email if you have any additional details, screenshots, or updates to share.',
        'Thank you for your understanding and patience.',
      ].join('\n\n');

      const bodyHtml = [
        '<p>Greetings from <strong>aCloud Support</strong>!</p>',
        '<p>Thank you for reaching out. We have received your support request regarding:</p>',
        formatTextBlockToHtml(requestSummary),
        '<p>Your ticket is currently being routed to the next available engineer who will assist you further. We kindly appreciate your patience and will get back to you with an update as soon as possible.</p>',
        '<p>In the meantime, please feel free to reply to this email if you have any additional details, screenshots, or updates to share.</p>',
        '<p>Thank you for your understanding and patience.</p>',
      ].join('');

      const bodyPlain = [
        'Greetings from aCloud Support!',
        'Thank you for reaching out. We have received your support request regarding:',
        requestSummary,
        'Your ticket is currently being routed to the next available engineer who will assist you further. We kindly appreciate your patience and will get back to you with an update as soon as possible.',
        'In the meantime, please feel free to reply to this email if you have any additional details, screenshots, or updates to share.',
        'Thank you for your understanding and patience.',
      ].join('\n\n');

      return wrapWithGreeting('Hello ', bodyMd, bodyHtml, bodyPlain);
    }

    case 'one-it-routing-nssg-itops': {
      const isItOps = options?.routingTeam === 'it-ops';
      const emailTeamLabel = isItOps ? 'IT Ops team' : 'NSSG Apps team';
      const teamsGreeting = isItOps ? 'Hi IT Ops Team,' : 'Hi NSSG Apps Team,';
      const requestSummary = cleanVal(
        dynamicValues?.requestSummary,
        `We have received your request regarding "${summary}".`
      );

      const bodyMd = [
        'Thank you for contacting **One IT Helpdesk**.',
        'We acknowledge receipt of your request regarding:',
        requestSummary,
        `Our team has reviewed the initial details and is routing your ticket to the **${emailTeamLabel}** for further review and assistance.`,
        'We will keep you updated as soon as there is progress. In the meantime, please feel free to reply to this email if you have any additional details to share.',
        'Thank you for your patience and understanding.',
      ].join('\n\n');

      const bodyHtml = [
        '<p>Thank you for contacting <strong>One IT Helpdesk</strong>.</p>',
        '<p>We acknowledge receipt of your request regarding:</p>',
        formatTextBlockToHtml(requestSummary),
        `<p>Our team has reviewed the initial details and is routing your ticket to the <strong>${emailTeamLabel}</strong> for further review and assistance.</p>`,
        '<p>We will keep you updated as soon as there is progress. In the meantime, please feel free to reply to this email if you have any additional details to share.</p>',
        '<p>Thank you for your patience and understanding.</p>',
      ].join('');

      const bodyPlain = [
        'Thank you for contacting One IT Helpdesk.',
        'We acknowledge receipt of your request regarding:',
        requestSummary,
        `Our team has reviewed the initial details and is routing your ticket to the ${emailTeamLabel} for further review and assistance.`,
        'We will keep you updated as soon as there is progress. In the meantime, please feel free to reply to this email if you have any additional details to share.',
        'Thank you for your patience and understanding.',
      ].join('\n\n');

      const teamsLines = [
        teamsGreeting,
        '',
        vars.issueKey
          ? `I have routed ticket ${vars.issueKey} to your queue for further review and assistance.`
          : 'I have routed 1 ticket to your queue for further review and assistance.',
        `Summary: ${requestSummary}`,
        ...(vars.ticketUrl ? ['', vars.ticketUrl] : []),
        '',
        'Please help take a look when available. Thank you!',
      ];

      return {
        ...wrapWithGreeting('Hello ', bodyMd, bodyHtml, bodyPlain),
        teamsAnnouncement: teamsLines.join('\n'),
      };
    }

    case 'status-follow-up': {
      const currentStatus = cleanVal(
        dynamicValues?.currentStatus,
        `We are continuing to work on "${summary}" and will share a further update as soon as progress is made.`
      );
      const nextSteps = cleanVal(
        dynamicValues?.nextStepsOrNeeded,
        '- Please let us know if you have any updates or additional details from your side.'
      );

      const bodyMd = [
        'Hope you are doing well.',
        'I wanted to share a quick update on the current status of this ticket:',
        '**Current Status:**',
        currentStatus,
        '**Next Steps / Action Required:**',
        nextSteps,
        'Please feel free to reach out if you have any questions or concerns. Looking forward to your update.',
      ].join('\n\n');

      const bodyHtml = [
        '<p>Hope you are doing well.</p>',
        '<p>I wanted to share a quick update on the current status of this ticket:</p>',
        '<p><strong>Current Status:</strong></p>',
        formatTextBlockToHtml(currentStatus),
        '<p><strong>Next Steps / Action Required:</strong></p>',
        formatTextBlockToHtml(nextSteps),
        '<p>Please feel free to reach out if you have any questions or concerns. Looking forward to your update.</p>',
      ].join('');

      const bodyPlain = [
        'Hope you are doing well.',
        'I wanted to share a quick update on the current status of this ticket:',
        'Current Status:',
        currentStatus,
        'Next Steps / Action Required:',
        nextSteps,
        'Please feel free to reach out if you have any questions or concerns. Looking forward to your update.',
      ].join('\n\n');

      return wrapWithGreeting('Hi ', bodyMd, bodyHtml, bodyPlain);
    }

    case 'first-follow-up': {
      const bodyMd = [
        'Hope you are doing well.',
        'I just wanted to follow up on my previous communication regarding this ticket and check if there are any updates from your side.',
        'Should you have any questions or require any further assistance, please feel free to let us know. We look forward to hearing from you.',
      ].join('\n\n');

      const bodyHtml = [
        '<p>Hope you are doing well.</p>',
        '<p>I just wanted to follow up on my previous communication regarding this ticket and check if there are any updates from your side.</p>',
        '<p>Should you have any questions or require any further assistance, please feel free to let us know. We look forward to hearing from you.</p>',
      ].join('');

      return wrapWithGreeting('Hi ', bodyMd, bodyHtml, bodyMd);
    }

    case 'second-follow-up': {
      const bodyMd = [
        'Hope you are doing well.',
        'Not to rush you at all, but I just wanted to check if you had a chance to go through my previous communication.',
        'If there are no further queries or concerns from your side, I would kindly request your approval to proceed with archiving this case.',
        'Looking forward to your response.',
      ].join('\n\n');

      const bodyHtml = [
        '<p>Hope you are doing well.</p>',
        '<p>Not to rush you at all, but I just wanted to check if you had a chance to go through my previous communication.</p>',
        '<p>If there are no further queries or concerns from your side, I would kindly request your approval to proceed with archiving this case.</p>',
        '<p>Looking forward to your response.</p>',
      ].join('');

      return wrapWithGreeting('Hi ', bodyMd, bodyHtml, bodyMd);
    }

    case 'third-follow-up': {
      const issueDescription = cleanVal(dynamicValues?.issueDescription, summary);
      const tenantId = cleanVal(dynamicValues?.tenantId, 'N/A');
      const resolutionOrInfo = cleanVal(
        dynamicValues?.resolutionOrInfo,
        'Pending further update from customer.'
      );

      const bodyMd = [
        'Good day!',
        'We have been trying to reach out to you over the past few days but have not heard back. We completely understand that you may be occupied with other priorities.',
        'As we have not heard back from you, we would like to proceed with a temporary closure of this case. Please note that you can reopen this ticket at any time by simply replying to this email.',
        'I will proceed with archiving this case by the end of business today. However, the communication channels remain open — please feel free to reach out.',
        '**Case Summary for your records:**',
        `- **Issue Description:** ${issueDescription}\n- **Subscription / Tenant ID:** ${tenantId}\n- **Resolution / Info Required:** ${resolutionOrInfo}`,
        'It was a pleasure working with you. We look forward to serving you again!',
      ].join('\n\n');

      const bodyHtml = [
        '<p>Good day!</p>',
        '<p>We have been trying to reach out to you over the past few days but have not heard back. We completely understand that you may be occupied with other priorities.</p>',
        '<p>As we have not heard back from you, we would like to proceed with a temporary closure of this case. Please note that you can reopen this ticket at any time by simply replying to this email.</p>',
        '<p>I will proceed with archiving this case by the end of business today. However, the communication channels remain open — please feel free to reach out.</p>',
        '<p><strong>Case Summary for your records:</strong></p>',
        `<ul><li><p><strong>Issue Description:</strong> ${escapeHtml(issueDescription)}</p></li><li><p><strong>Subscription / Tenant ID:</strong> ${escapeHtml(tenantId)}</p></li><li><p><strong>Resolution / Info Required:</strong> ${escapeHtml(resolutionOrInfo)}</p></li></ul>`,
        '<p>It was a pleasure working with you. We look forward to serving you again!</p>',
      ].join('');

      const bodyPlain = [
        'Good day!',
        'We have been trying to reach out to you over the past few days but have not heard back. We completely understand that you may be occupied with other priorities.',
        'As we have not heard back from you, we would like to proceed with a temporary closure of this case. Please note that you can reopen this ticket at any time by simply replying to this email.',
        'I will proceed with archiving this case by the end of business today. However, the communication channels remain open — please feel free to reach out.',
        'Case Summary for your records:',
        `- Issue Description: ${issueDescription}\n- Subscription / Tenant ID: ${tenantId}\n- Resolution / Info Required: ${resolutionOrInfo}`,
        'It was a pleasure working with you. We look forward to serving you again!',
      ].join('\n\n');

      return wrapWithGreeting('Hello ', bodyMd, bodyHtml, bodyPlain);
    }

    case 'cx-confirmed-closure': {
      const resolution = cleanVal(
        dynamicValues?.resolution,
        'Issue addressed and confirmed resolved by customer.'
      );

      const bodyMd = [
        'Thank you for the confirmation. I will now proceed with resolving this ticket.',
        'Below is a summary of the case for your records:',
        `- **Issue Description:** ${summary}\n- **Resolution:** ${resolution}`,
        'Should you experience any further issues within the scope of this request, please do not hesitate to reopen the support ticket within the next 3 days.',
        'We are delighted to have you as a valued customer and look forward to assisting you again.',
        'Once this ticket is closed, you will receive a quick survey, and we would be grateful for your feedback on our service.',
        'Thank you for contacting **aCloud Support**!',
      ].join('\n\n');

      const bodyHtml = [
        '<p>Thank you for the confirmation. I will now proceed with resolving this ticket.</p>',
        '<p>Below is a summary of the case for your records:</p>',
        `<ul><li><p><strong>Issue Description:</strong> ${escapeHtml(summary)}</p></li><li><p><strong>Resolution:</strong> ${escapeHtml(resolution)}</p></li></ul>`,
        '<p>Should you experience any further issues within the scope of this request, please do not hesitate to reopen the support ticket within the next 3 days.</p>',
        '<p>We are delighted to have you as a valued customer and look forward to assisting you again.</p>',
        '<p>Once this ticket is closed, you will receive a quick survey, and we would be grateful for your feedback on our service.</p>',
        '<p>Thank you for contacting <strong>aCloud Support</strong>!</p>',
      ].join('');

      const bodyPlain = [
        'Thank you for the confirmation. I will now proceed with resolving this ticket.',
        'Below is a summary of the case for your records:',
        `- Issue Description: ${summary}\n- Resolution: ${resolution}`,
        'Should you experience any further issues within the scope of this request, please do not hesitate to reopen the support ticket within the next 3 days.',
        'We are delighted to have you as a valued customer and look forward to assisting you again.',
        'Once this ticket is closed, you will receive a quick survey, and we would be grateful for your feedback on our service.',
        'Thank you for contacting aCloud Support!',
      ].join('\n\n');

      return wrapWithGreeting('Hi ', bodyMd, bodyHtml, bodyPlain);
    }

    case 'wrong-ticket-reopen': {
      const bodyMd = [
        'We have noticed that some new support requests are being submitted by replying to previously closed or existing ticket emails.',
        'Please note that our ticketing system uses email metadata to track conversations. Even if the content of the original email is removed, replying to an existing ticket email may cause the new request to be linked to a previous ticket.',
        'To ensure your request is routed and tracked correctly, please use one of the following methods when raising a new issue:',
        '- Send a brand-new email to our support mailbox\n- Submit a new request through the support portal',
        'Please only reply to an existing ticket email when providing additional information or updates related to that specific ticket.',
        'Following this process helps us avoid delays, maintain accurate reporting, and ensure your request is assigned to the appropriate engineer promptly.',
        'Thank you for your cooperation and support.',
      ].join('\n\n');

      const bodyHtml = [
        '<p>We have noticed that some new support requests are being submitted by replying to previously closed or existing ticket emails.</p>',
        '<p>Please note that our ticketing system uses email metadata to track conversations. Even if the content of the original email is removed, replying to an existing ticket email may cause the new request to be linked to a previous ticket.</p>',
        '<p>To ensure your request is routed and tracked correctly, please use one of the following methods when raising a new issue:</p>',
        '<ul><li><p>Send a brand-new email to our support mailbox</p></li><li><p>Submit a new request through the support portal</p></li></ul>',
        '<p>Please only reply to an existing ticket email when providing additional information or updates related to that specific ticket.</p>',
        '<p>Following this process helps us avoid delays, maintain accurate reporting, and ensure your request is assigned to the appropriate engineer promptly.</p>',
        '<p>Thank you for your cooperation and support.</p>',
      ].join('');

      const bodyPlain = [
        'We have noticed that some new support requests are being submitted by replying to previously closed or existing ticket emails.',
        'Please note that our ticketing system uses email metadata to track conversations. Even if the content of the original email is removed, replying to an existing ticket email may cause the new request to be linked to a previous ticket.',
        'To ensure your request is routed and tracked correctly, please use one of the following methods when raising a new issue:',
        '- Send a brand-new email to our support mailbox\n- Submit a new request through the support portal',
        'Please only reply to an existing ticket email when providing additional information or updates related to that specific ticket.',
        'Following this process helps us avoid delays, maintain accurate reporting, and ensure your request is assigned to the appropriate engineer promptly.',
        'Thank you for your cooperation and support.',
      ].join('\n\n');

      return wrapWithGreeting('Hi ', bodyMd, bodyHtml, bodyPlain);
    }

    case 'custom-email': {
      const rawBody = cleanVal(
        dynamicValues?.body,
        'Thank you for reaching out. We are reviewing your request and will get back to you shortly.'
      );
      const bodyMd = stripAccidentalGreetingAndSignOff(rawBody);
      const bodyHtml = markdownToProseMirrorHtml(bodyMd);
      const bodyPlain = bodyMd
        .replace(/\*\*(.*?)\*\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1');
      return wrapWithGreeting('Hi ', bodyMd, bodyHtml, bodyPlain);
    }
  }
}
