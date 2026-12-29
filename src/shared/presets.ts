import {
  formatMyTicketsContextForPrompt,
  formatTicketContextForPrompt,
} from './context-formatter';
import type {
  ExtensionSettings,
  JiraTicketContext,
  MyTicketsContext,
  PresetId,
} from './types';

export interface PresetDefinition {
  id: PresetId;
  label: string;
  shortDescription: string;
  quickPrompts?: string[];
}

export const PRESETS: PresetDefinition[] = [
  {
    id: 'fill-template-email',
    label: 'Fill Template Email',
    shortDescription:
      'Analyze the full ticket context and all attached images, then generate structured email fields ready to fill into your template.',
  },
  {
    id: 'ask-question',
    label: 'Ask Question',
    shortDescription:
      'Ask anything about this ticket. All captured HTTP context and images are automatically included.',
    quickPrompts: [
      'Summarize the ticket, timeline, and everything visible in the screenshots.',
      'Identify the likely root cause and recommend concrete next steps.',
      'List open action items, blockers, and any missing information needed from the customer.',
      'Draft a clear, concise status update for the customer.',
    ],
  },
  {
    id: 'internal-note',
    label: 'Internal Note',
    shortDescription:
      'Generate a structured engineering internal note and prefill Jira\'s "Add internal note" box (never saves).',
  },
  {
    id: 'my-tickets',
    label: 'My Tickets',
    shortDescription:
      'Ask Copilot across ALL Jira tickets assigned to you (summary, priorities, blockers, status report, etc.).',
  },
];

export function buildPromptForPreset(
  presetId: PresetId,
  context: JiraTicketContext,
  settings: ExtensionSettings,
  customQuestion?: string,
  attachedContextFilename?: string
): string {
  const formattedContext = attachedContextFilename
    ? `The complete, untruncated Jira ticket context (all fields, comments, changelog, and HTTP data) is attached as \`${attachedContextFilename}\`. Read the entire attached file carefully before answering.`
    : formatTicketContextForPrompt(context, {
        includeRawHttp: settings.includeRawHttp,
        maxChars: settings.maxContextChars,
      });

  const imageInstruction =
    context.images.length > 0
      ? `There are ${context.images.length} attached ticket image(s). Always examine every attached image carefully and incorporate details from the screenshots into your answer.`
      : 'No images were found on this ticket.';

  if (presetId === 'fill-template-email') {
    const keys = settings.emailFieldMappings.map((m) => m.key).filter(Boolean);
    const schemaLines = settings.emailFieldMappings
      .filter((m) => m.key)
      .map((m) => `  "${m.key}": "<${m.label}>"`)
      .join(',\n');

    return [
      'You are an assistant helping with a Jira Service Management / Jira Cloud ticket.',
      imageInstruction,
      '',
      settings.emailTemplatePrompt.trim(),
      '',
      `Return ONLY a valid JSON object inside a \`\`\`json code block containing these keys (${keys.join(', ')}):`,
      '```json',
      '{',
      schemaLines || '  "subject": "<Email Subject>",\n  "body": "<Email Body>"',
      '}',
      '```',
      '',
      'Do not omit any factual detail from the ticket or attached images.',
      '',
      '---',
      formattedContext,
    ].join('\n');
  }

  const question = (customQuestion ?? '').trim() || 'Summarize this ticket and all attached images.';
  return [
    'You are an assistant analyzing a Jira Service Management / Jira Cloud ticket.',
    imageInstruction,
    'Format your response in clean Markdown (headings, bullet lists, tables, and code blocks where helpful).',
    '',
    '### User Question',
    question,
    '',
    '---',
    formattedContext,
  ].join('\n');
}

export function buildPromptForMyTickets(
  ctx: MyTicketsContext,
  settings: ExtensionSettings,
  customQuestion?: string,
  attachedContextFilename?: string
): string {
  const formatted = attachedContextFilename
    ? [
        ctx.stats
          ? [
              '### Pre-Computed Activity & Report Metrics (exact)',
              `- Total Cases in Period: ${ctx.stats.totalTouched}`,
              `- Open — Assigned to Me: ${ctx.stats.openAssignedToMe}`,
              `- Resolved / Closed — Assigned to Me: ${ctx.stats.resolvedAssignedToMe}`,
              `- Escalated / Reassigned Away: ${ctx.stats.escalatedOrReassignedCount}`,
              `- Other Contributed (Not Assigned to Me): ${ctx.stats.contributedOtherCount}`,
              `- My Comments (in period): ${ctx.stats.myCommentsCount}`,
              `- My Status Transitions (in period): ${ctx.stats.myTransitionsCount}`,
              ...(ctx.stats.myWorklogMinutes > 0
                ? [
                    `- My Time Logged (in period): ${ctx.stats.myWorklogMinutes} min (${(ctx.stats.myWorklogMinutes / 60).toFixed(1)}h)`,
                  ]
                : []),
            ].join('\n')
          : '',
        `The complete, untruncated list of all ${ctx.tickets.length} Jira cases with full action history, escalations, comments, and worklogs is attached as \`${attachedContextFilename}\`. Read the entire attached file carefully before answering.`,
      ]
        .filter(Boolean)
        .join('\n\n')
    : formatMyTicketsContextForPrompt(ctx, settings.maxContextChars);
  const question =
    (customQuestion ?? '').trim() ||
    [
      'Build a structured **Case Handling Report** covering this timeframe using these sections:',
      '1. **Executive Summary** (use the exact pre-computed metrics — do not recount or estimate)',
      '2. **SLA Performance & Breaches** (compliance %, met vs. breached, and list every breached/at-risk case)',
      '3. **Resolved / Closed Cases**',
      '4. **Escalations & Handoffs** (who cases were escalated/reassigned to and when)',
      '5. **Open / Pending Cases & Blockers**',
      '6. **Key Activity Highlights** (status transitions, comments, time logged, notable patterns)',
    ].join('\n');

  return [
    'You are an assistant building accurate Jira case handling reports from the user\'s complete Jira activity (assigned, resolved, escalated/reassigned, status-changed, SLA compliance, and worklog-authored tickets).',
    'Always cite the exact numbers from the "Pre-Computed Activity & Report Metrics" section when reporting counts.',
    'Format your response in clean Markdown (headings, bullet lists, and tables where helpful).',
    '',
    '### User Question / Report Request',
    question,
    '',
    '---',
    formatted,
  ].join('\n');
}

/**
 * Lightweight prompt for consecutive follow-up turns on the SAME ticket or
 * My Tickets scope in the same Copilot chat (skips resending context & images).
 */
export function buildFollowUpPrompt(
  presetId: PresetId,
  settings: ExtensionSettings,
  customQuestion?: string,
  scopeLabel = 'this ticket'
): string {
  if (presetId === 'fill-template-email') {
    const keys = settings.emailFieldMappings.map((m) => m.key).filter(Boolean);
    const schemaLines = settings.emailFieldMappings
      .filter((m) => m.key)
      .map((m) => `  "${m.key}": "<${m.label}>"`)
      .join(',\n');

    return [
      `Using the context and images already shared in this chat for ${scopeLabel}:`,
      '',
      settings.emailTemplatePrompt.trim(),
      '',
      `Return ONLY a valid JSON object inside a \`\`\`json code block containing these keys (${keys.join(', ')}):`,
      '```json',
      '{',
      schemaLines || '  "subject": "<Email Subject>",\n  "body": "<Email Body>"',
      '}',
      '```',
    ].join('\n');
  }

  const question =
    (customQuestion ?? '').trim() ||
    `Provide any additional helpful details based on ${scopeLabel}.`;

  return [
    `Based on the context already shared in this chat for ${scopeLabel}, answer in clean Markdown:`,
    '',
    question,
  ].join('\n');
}

/**
 * Prompt builder for generating a concise, structured engineering Internal Note
 * for Jira Service Management's "Add internal note" tab.
 */
export function buildInternalNotePrompt(
  context: JiraTicketContext | null,
  settings: ExtensionSettings,
  isFollowUp: boolean,
  extraNotes?: string,
  attachedContextFilename?: string
): string {
  const instructions = [
    'Write a concise, factual **Internal Note** for support engineers (NOT customer-facing).',
    'Do NOT include customer greetings, apologies, or signatures.',
    'Format in clean Markdown using these exact sections (skip a section only if completely empty):',
    '### Summary',
    '### Key Findings',
    '### Actions Taken',
    '### Next Steps',
    ...(extraNotes?.trim()
      ? ['', '### Additional Engineer Notes to Include', extraNotes.trim()]
      : []),
  ].join('\n');

  if (isFollowUp || !context) {
    return [
      'Using the ticket context and images already shared in this chat:',
      '',
      instructions,
    ].join('\n');
  }

  const formattedContext = attachedContextFilename
    ? `The complete, untruncated Jira ticket context (all fields, comments, changelog, and HTTP data) is attached as \`${attachedContextFilename}\`. Read the entire attached file carefully before writing the internal note.`
    : formatTicketContextForPrompt(context, {
        includeRawHttp: settings.includeRawHttp,
        maxChars: settings.maxContextChars,
      });

  const imageInstruction =
    context.images.length > 0
      ? `There are ${context.images.length} attached ticket image(s). Inspect every attached image carefully for technical details, error codes, or IDs.`
      : 'No images were found on this ticket.';

  return [
    'You are an internal support engineering assistant.',
    imageInstruction,
    '',
    instructions,
    '',
    '---',
    formattedContext,
  ].join('\n');
}
