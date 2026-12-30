import { useEffect, useRef, useState } from 'react';
import * as Select from '@radix-ui/react-select';
import * as Switch from '@radix-ui/react-switch';
import * as Tabs from '@radix-ui/react-tabs';
import {
  Briefcase,
  ChevronDown,
  Download,
  Lock,
  Mail,
  MessageSquareText,
  Send,
  Sparkles,
  StickyNote,
  Zap,
} from 'lucide-react';
import { EMAIL_TEMPLATES, getEmailTemplate } from '../../shared/email-templates';
import type {
  EmailTemplateId,
  JobResult,
  MyTicketsTimeframe,
  PresetId,
  RoutingTeam,
} from '../../shared/types';

const TIMEFRAME_OPTIONS: Array<{ value: MyTicketsTimeframe; label: string }> = [
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '60d', label: 'Last 60 days' },
  { value: '90d', label: 'Last 90 days' },
  { value: 'all', label: 'All time' },
];

interface ActionPanelProps {
  isLocked: boolean;
  hasIssueKey: boolean;
  isJiraTab: boolean;
  isCopilotConnected: boolean;
  lastResult: JobResult | null;
  onRunPreset: (
    presetId: PresetId,
    customQuestion?: string,
    templateId?: EmailTemplateId,
    includeProbing?: boolean,
    timeframe?: MyTicketsTimeframe,
    routingTeam?: RoutingTeam
  ) => void;
}

export function ActionPanel({
  isLocked,
  hasIssueKey,
  isJiraTab,
  isCopilotConnected,
  lastResult,
  onRunPreset,
}: ActionPanelProps) {
  const [activeTab, setActiveTab] = useState<PresetId>('fill-template-email');
  const [selectedTemplateId, setSelectedTemplateId] =
    useState<EmailTemplateId>('first-response');
  const [includeProbing, setIncludeProbing] = useState(false);
  const [routingTeam, setRoutingTeam] = useState<RoutingTeam>('nssg-apps');
  const [customEmailPrompt, setCustomEmailPrompt] = useState('');
  const [internalNotes, setInternalNotes] = useState('');
  const [question, setQuestion] = useState('');
  const [myTicketsQuestion, setMyTicketsQuestion] = useState('');
  const [timeframe, setTimeframe] = useState<MyTicketsTimeframe>('30d');
  const lastClearedJobIdRef = useRef<string | null>(lastResult?.jobId ?? null);

  useEffect(() => {
    if (!lastResult || lastResult.jobId === lastClearedJobIdRef.current) return;
    lastClearedJobIdRef.current = lastResult.jobId;
    if (lastResult.feature === 'ask-question') {
      setQuestion('');
    } else if (lastResult.feature === 'internal-note') {
      setInternalNotes('');
    } else if (lastResult.feature === 'fill-template-email') {
      setCustomEmailPrompt('');
    } else if (lastResult.feature === 'my-tickets') {
      setMyTicketsQuestion('');
    }
  }, [lastResult]);

  const selectedTemplate = getEmailTemplate(selectedTemplateId);
  const emailBlocked =
    isLocked ||
    !hasIssueKey ||
    (selectedTemplate.requiresCopilot && !isCopilotConnected) ||
    (selectedTemplateId === 'custom-email' && !customEmailPrompt.trim());
  const ticketBlocked = isLocked || !hasIssueKey || !isCopilotConnected;
  const myTicketsBlocked = isLocked || !isJiraTab;

  const handleSubmitEmail = () => {
    if (emailBlocked) return;
    onRunPreset(
      'fill-template-email',
      selectedTemplateId === 'custom-email' ? customEmailPrompt.trim() : undefined,
      selectedTemplateId,
      selectedTemplateId === 'first-response' ? includeProbing : undefined,
      undefined,
      selectedTemplateId === 'one-it-routing-nssg-itops' ? routingTeam : undefined
    );
  };

  const handleSubmitInternalNote = () => {
    if (ticketBlocked) return;
    onRunPreset('internal-note', internalNotes.trim() || undefined);
  };

  const handleSubmitQuestion = () => {
    if (ticketBlocked || !question.trim()) return;
    onRunPreset('ask-question', question.trim());
  };

  const handleSubmitMyTickets = () => {
    if (myTicketsBlocked) return;
    onRunPreset(
      'my-tickets',
      myTicketsQuestion.trim() || undefined,
      undefined,
      undefined,
      timeframe
    );
  };

  return (
    <section
      aria-busy={isLocked}
      className="shrink-0 rounded-xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900"
    >
      <Tabs.Root
        value={activeTab}
        onValueChange={(val) => setActiveTab(val as PresetId)}
      >
        <Tabs.List
          aria-label="Actions"
          className="grid grid-cols-4 rounded-t-xl border-b border-slate-200 bg-slate-50/80 p-1 dark:border-slate-800 dark:bg-slate-950/60"
        >
          <Tabs.Trigger
            value="fill-template-email"
            disabled={isLocked}
            className="inline-flex items-center justify-center gap-1 rounded-lg px-1 py-1.5 text-[11px] font-medium text-slate-600 transition data-[state=active]:bg-white data-[state=active]:text-blue-700 data-[state=active]:shadow-xs disabled:opacity-50 dark:text-slate-400 dark:data-[state=active]:bg-slate-800 dark:data-[state=active]:text-blue-400"
          >
            <Mail className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Email</span>
          </Tabs.Trigger>
          <Tabs.Trigger
            value="internal-note"
            disabled={isLocked}
            className="inline-flex items-center justify-center gap-1 rounded-lg px-1 py-1.5 text-[11px] font-medium text-slate-600 transition data-[state=active]:bg-white data-[state=active]:text-blue-700 data-[state=active]:shadow-xs disabled:opacity-50 dark:text-slate-400 dark:data-[state=active]:bg-slate-800 dark:data-[state=active]:text-blue-400"
          >
            <StickyNote className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Note</span>
          </Tabs.Trigger>
          <Tabs.Trigger
            value="ask-question"
            disabled={isLocked}
            className="inline-flex items-center justify-center gap-1 rounded-lg px-1 py-1.5 text-[11px] font-medium text-slate-600 transition data-[state=active]:bg-white data-[state=active]:text-blue-700 data-[state=active]:shadow-xs disabled:opacity-50 dark:text-slate-400 dark:data-[state=active]:bg-slate-800 dark:data-[state=active]:text-blue-400"
          >
            <MessageSquareText className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Ticket</span>
          </Tabs.Trigger>
          <Tabs.Trigger
            value="my-tickets"
            disabled={isLocked}
            className="inline-flex items-center justify-center gap-1 rounded-lg px-1 py-1.5 text-[11px] font-medium text-slate-600 transition data-[state=active]:bg-white data-[state=active]:text-blue-700 data-[state=active]:shadow-xs disabled:opacity-50 dark:text-slate-400 dark:data-[state=active]:bg-slate-800 dark:data-[state=active]:text-blue-400"
          >
            <Briefcase className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">Mine</span>
          </Tabs.Trigger>
        </Tabs.List>

        <div className="p-3">
          <Tabs.Content value="fill-template-email" className="space-y-2.5 outline-none">
            <div className="space-y-1">
              <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Template
              </label>
              <Select.Root
                value={selectedTemplateId}
                onValueChange={(v) => setSelectedTemplateId(v as EmailTemplateId)}
                disabled={isLocked}
              >
                <Select.Trigger className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:disabled:bg-slate-800/50 dark:disabled:text-slate-500">
                  <span className="flex min-w-0 items-center gap-1.5">
                    {selectedTemplate.requiresCopilot ? (
                      <Sparkles className="h-3 w-3 shrink-0 text-indigo-600 dark:text-indigo-400" />
                    ) : (
                      <Zap className="h-3 w-3 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    )}
                    <span className="truncate font-medium">
                      <Select.Value />
                    </span>
                  </span>
                  <Select.Icon>
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  </Select.Icon>
                </Select.Trigger>
                <Select.Portal>
                  <Select.Content className="z-[60] max-h-72 overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg dark:border-slate-700 dark:bg-slate-800">
                    <Select.Viewport className="p-1">
                      {EMAIL_TEMPLATES.map((tpl) => (
                        <Select.Item
                          key={tpl.id}
                          value={tpl.id}
                          className="flex cursor-pointer items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-xs text-slate-800 outline-none data-[highlighted]:bg-blue-50 data-[highlighted]:text-blue-700 dark:text-slate-100 dark:data-[highlighted]:bg-blue-950/70 dark:data-[highlighted]:text-blue-300"
                        >
                          <Select.ItemText>{tpl.name}</Select.ItemText>
                          <span
                            className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-semibold ${
                              tpl.requiresCopilot
                                ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/80 dark:text-indigo-300'
                                : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/80 dark:text-emerald-300'
                            }`}
                          >
                            {tpl.requiresCopilot ? 'AI' : 'Instant'}
                          </span>
                        </Select.Item>
                      ))}
                    </Select.Viewport>
                  </Select.Content>
                </Select.Portal>
              </Select.Root>
            </div>

            <p className="text-[11px] leading-snug text-slate-600 dark:text-slate-400">
              {selectedTemplate.description}
            </p>

            {selectedTemplateId === 'first-response' && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 dark:border-slate-700/80 dark:bg-slate-800/60">
                <label
                  htmlFor="include-probing-switch"
                  className="text-[11px] font-medium text-slate-700 dark:text-slate-200"
                >
                  Include probing questions / resolution
                </label>
                <Switch.Root
                  id="include-probing-switch"
                  checked={includeProbing}
                  onCheckedChange={setIncludeProbing}
                  disabled={isLocked}
                  className="relative inline-flex h-4 w-8 shrink-0 items-center rounded-full bg-slate-300 transition data-[state=checked]:bg-blue-600 disabled:opacity-50 dark:bg-slate-700 dark:data-[state=checked]:bg-blue-500"
                >
                  <Switch.Thumb className="block h-3 w-3 translate-x-0.5 rounded-full bg-white shadow transition-transform data-[state=checked]:translate-x-4" />
                </Switch.Root>
              </div>
            )}

            {selectedTemplateId === 'one-it-routing-nssg-itops' && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 dark:border-slate-700/80 dark:bg-slate-800/60">
                <span className="text-[11px] font-medium text-slate-700 dark:text-slate-200">
                  Route to
                </span>
                <div
                  role="radiogroup"
                  aria-label="Route to team"
                  className="inline-flex rounded-md border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-900"
                >
                  {(
                    [
                      { value: 'nssg-apps', label: 'NSSG Apps' },
                      { value: 'it-ops', label: 'IT Ops' },
                    ] as const
                  ).map((opt) => {
                    const active = routingTeam === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        disabled={isLocked}
                        onClick={() => setRoutingTeam(opt.value)}
                        className={`rounded px-2 py-0.5 text-[11px] font-medium transition disabled:opacity-50 ${
                          active
                            ? 'bg-blue-600 text-white shadow-xs dark:bg-blue-500'
                            : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {selectedTemplateId === 'custom-email' && (
              <textarea
                rows={3}
                value={customEmailPrompt}
                disabled={isLocked || !hasIssueKey || !isCopilotConnected}
                onChange={(e) => setCustomEmailPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    handleSubmitEmail();
                  }
                }}
                placeholder="Describe what you want Copilot to write in this email... (Enter to send, Shift+Enter for new line)"
                className="w-full resize-y rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 disabled:bg-slate-100 disabled:text-slate-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500 dark:disabled:bg-slate-800/60 dark:disabled:text-slate-500"
              />
            )}

            <button
              type="button"
              onClick={handleSubmitEmail}
              disabled={emailBlocked}
              aria-busy={isLocked}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500/40 disabled:bg-slate-300 disabled:text-slate-500 dark:bg-blue-600 dark:hover:bg-blue-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-500"
            >
              {isLocked ? (
                <>
                  <Lock className="h-3.5 w-3.5" />
                  Processing...
                </>
              ) : selectedTemplate.requiresCopilot ? (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  Draft &amp; Fill Reply
                </>
              ) : (
                <>
                  <Zap className="h-3.5 w-3.5" />
                  Fill Reply on Jira
                </>
              )}
            </button>
          </Tabs.Content>

          <Tabs.Content value="internal-note" className="space-y-2.5 outline-none">
            <p className="text-[11px] leading-snug text-slate-600 dark:text-slate-400">
              Drafts a structured engineering note and prefills Jira&apos;s &ldquo;Add internal note&rdquo; tab (never saves).
            </p>
            <textarea
              rows={3}
              value={internalNotes}
              disabled={ticketBlocked}
              onChange={(e) => setInternalNotes(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  handleSubmitInternalNote();
                }
              }}
              placeholder="Optional: extra findings or handoff notes... (Enter to send, Shift+Enter for new line)"
              className="w-full resize-y rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 disabled:bg-slate-100 disabled:text-slate-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500 dark:disabled:bg-slate-800/60 dark:disabled:text-slate-500"
            />
            <button
              type="button"
              onClick={handleSubmitInternalNote}
              disabled={ticketBlocked}
              aria-busy={isLocked}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500/40 disabled:bg-slate-300 disabled:text-slate-500 dark:bg-blue-600 dark:hover:bg-blue-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-500"
            >
              {isLocked ? (
                <>
                  <Lock className="h-3.5 w-3.5" />
                  Processing...
                </>
              ) : (
                <>
                  <StickyNote className="h-3.5 w-3.5" />
                  Generate &amp; Fill Note
                </>
              )}
            </button>
          </Tabs.Content>

          <Tabs.Content value="ask-question" className="space-y-2.5 outline-none">
            <textarea
              rows={3}
              value={question}
              disabled={ticketBlocked}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  handleSubmitQuestion();
                }
              }}
              placeholder="Ask anything about this ticket... (Enter to send, Shift+Enter for new line)"
              className="w-full resize-y rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 disabled:bg-slate-100 disabled:text-slate-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500 dark:disabled:bg-slate-800/60 dark:disabled:text-slate-500"
            />
            <button
              type="button"
              onClick={handleSubmitQuestion}
              disabled={ticketBlocked || !question.trim()}
              aria-busy={isLocked}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500/40 disabled:bg-slate-300 disabled:text-slate-500 dark:bg-blue-600 dark:hover:bg-blue-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-500"
            >
              {isLocked ? (
                <>
                  <Lock className="h-3.5 w-3.5" />
                  Processing...
                </>
              ) : (
                <>
                  <Send className="h-3.5 w-3.5" />
                  Ask Copilot
                </>
              )}
            </button>
          </Tabs.Content>

          <Tabs.Content value="my-tickets" className="space-y-2.5 outline-none">
            <div className="space-y-1">
              <label className="block text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                Timeframe
              </label>
              <Select.Root
                value={timeframe}
                onValueChange={(v) => setTimeframe(v as MyTicketsTimeframe)}
                disabled={isLocked}
              >
                <Select.Trigger className="flex w-full items-center justify-between gap-2 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:disabled:bg-slate-800/50 dark:disabled:text-slate-500">
                  <span className="truncate font-medium">
                    <Select.Value />
                  </span>
                  <Select.Icon>
                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                  </Select.Icon>
                </Select.Trigger>
                <Select.Portal>
                  <Select.Content className="z-[60] overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg dark:border-slate-700 dark:bg-slate-800">
                    <Select.Viewport className="p-1">
                      {TIMEFRAME_OPTIONS.map((opt) => (
                        <Select.Item
                          key={opt.value}
                          value={opt.value}
                          className="cursor-pointer rounded-md px-2.5 py-1.5 text-xs text-slate-800 outline-none data-[highlighted]:bg-blue-50 data-[highlighted]:text-blue-700 dark:text-slate-100 dark:data-[highlighted]:bg-blue-950/70 dark:data-[highlighted]:text-blue-300"
                        >
                          <Select.ItemText>{opt.label}</Select.ItemText>
                        </Select.Item>
                      ))}
                    </Select.Viewport>
                  </Select.Content>
                </Select.Portal>
              </Select.Root>
            </div>
            <p className="text-[11px] leading-snug text-slate-600 dark:text-slate-400">
              Exports every case with activity in the selected timeframe (untruncated history, comments, worklogs &amp; KPIs) plus all compressed screenshots as a single <code>.zip</code> file.
            </p>
            <textarea
              rows={3}
              value={myTicketsQuestion}
              disabled={myTicketsBlocked}
              onChange={(e) => setMyTicketsQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  handleSubmitMyTickets();
                }
              }}
              placeholder="Optional: custom report prompt to include at the top of the .md file... (Enter to download, Shift+Enter for new line)"
              className="w-full resize-y rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 disabled:bg-slate-100 disabled:text-slate-500 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100 dark:placeholder:text-slate-500 dark:disabled:bg-slate-800/60 dark:disabled:text-slate-500"
            />
            <button
              type="button"
              onClick={handleSubmitMyTickets}
              disabled={myTicketsBlocked}
              aria-busy={isLocked}
              className="flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white shadow-xs transition hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-blue-500/40 disabled:bg-slate-300 disabled:text-slate-500 dark:bg-blue-600 dark:hover:bg-blue-500 dark:disabled:bg-slate-800 dark:disabled:text-slate-500"
            >
              {isLocked ? (
                <>
                  <Lock className="h-3.5 w-3.5" />
                  Exporting...
                </>
              ) : (
                <>
                  <Download className="h-3.5 w-3.5" />
                  Download Report + Images (.zip)
                </>
              )}
            </button>
          </Tabs.Content>

          {!isLocked &&
            activeTab === 'fill-template-email' &&
            selectedTemplate.requiresCopilot &&
            !isCopilotConnected && (
              <p className="mt-2 text-center text-[11px] text-amber-600 dark:text-amber-400">
                Sign in to Copilot above for AI-drafted templates.
              </p>
            )}
          {!isLocked &&
            activeTab !== 'fill-template-email' &&
            activeTab !== 'my-tickets' &&
            !isCopilotConnected && (
              <p className="mt-2 text-center text-[11px] text-amber-600 dark:text-amber-400">
                Sign in to Copilot above to enable actions.
              </p>
            )}
          {!isLocked && activeTab === 'my-tickets' && !isJiraTab && (
            <p className="mt-2 text-center text-[11px] text-slate-500 dark:text-slate-400">
              Switch to any Jira tab (*.atlassian.net) to export your cases.
            </p>
          )}
          {!isLocked && activeTab !== 'my-tickets' && !hasIssueKey && (
            <p className="mt-2 text-center text-[11px] text-slate-500 dark:text-slate-400">
              Switch to a Jira ticket tab (*.atlassian.net) to enable actions.
            </p>
          )}
        </div>
      </Tabs.Root>
    </section>
  );
}
