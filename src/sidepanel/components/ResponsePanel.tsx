import { useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Check, Copy, Image as ImageIcon, Trash2 } from 'lucide-react';
import type { JobResult } from '../../shared/types';

interface ResponsePanelProps {
  result: JobResult | null;
  isLocked: boolean;
  onClear: () => void;
}

function MarkdownContent({ content }: { content: string }) {
  return (
    <div className="space-y-2 break-words text-xs leading-relaxed text-slate-800 dark:text-slate-200">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: ({ children }) => (
            <h1 className="mt-2 text-sm font-bold text-slate-900 first:mt-0 dark:text-slate-100">
              {children}
            </h1>
          ),
          h2: ({ children }) => (
            <h2 className="mt-2 text-xs font-bold text-slate-900 first:mt-0 dark:text-slate-100">
              {children}
            </h2>
          ),
          h3: ({ children }) => (
            <h3 className="mt-1.5 text-xs font-semibold text-slate-900 first:mt-0 dark:text-slate-100">
              {children}
            </h3>
          ),
          p: ({ children }) => <p className="whitespace-pre-wrap">{children}</p>,
          ul: ({ children }) => <ul className="list-disc space-y-0.5 pl-4">{children}</ul>,
          ol: ({ children }) => <ol className="list-decimal space-y-0.5 pl-4">{children}</ol>,
          li: ({ children }) => <li className="leading-snug">{children}</li>,
          strong: ({ children }) => (
            <strong className="font-semibold text-slate-900 dark:text-white">{children}</strong>
          ),
          blockquote: ({ children }) => (
            <blockquote className="border-l-2 border-blue-300 bg-blue-50/50 py-0.5 pl-2.5 italic text-slate-700 dark:border-blue-500/60 dark:bg-blue-950/40 dark:text-slate-300">
              {children}
            </blockquote>
          ),
          code: ({ className, children, ...props }) => {
            const isBlock = Boolean(className?.includes('language-'));
            if (isBlock) {
              return (
                <code className="block font-mono text-[11px] leading-relaxed" {...props}>
                  {children}
                </code>
              );
            }
            return (
              <code
                className="rounded bg-slate-200/80 px-1 py-0.5 font-mono text-[11px] text-slate-900 dark:bg-slate-800 dark:text-slate-100"
                {...props}
              >
                {children}
              </code>
            );
          },
          pre: ({ children }) => (
            <pre className="overflow-x-auto rounded-lg border border-slate-800 bg-slate-900 p-2.5 text-slate-100 dark:bg-slate-950">
              {children}
            </pre>
          ),
          table: ({ children }) => (
            <div className="overflow-x-auto rounded-lg border border-slate-200 dark:border-slate-700">
              <table className="w-full border-collapse text-[11px]">{children}</table>
            </div>
          ),
          thead: ({ children }) => (
            <thead className="bg-slate-100 dark:bg-slate-800/80">{children}</thead>
          ),
          th: ({ children }) => (
            <th className="border-b border-slate-200 px-2 py-1 text-left font-semibold text-slate-700 dark:border-slate-700 dark:text-slate-200">
              {children}
            </th>
          ),
          td: ({ children }) => (
            <td className="border-b border-slate-100 px-2 py-1 align-top text-slate-700 dark:border-slate-800 dark:text-slate-300">
              {children}
            </td>
          ),
          a: ({ href, children }) => (
            <a
              href={href}
              target="_blank"
              rel="noreferrer"
              className="font-medium text-blue-600 underline hover:text-blue-800 dark:text-blue-400 dark:hover:text-blue-300"
            >
              {children}
            </a>
          ),
          hr: () => <hr className="my-2 border-slate-200 dark:border-slate-800" />,
        }}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}

export function ResponsePanel({ result, isLocked, onClear }: ResponsePanelProps) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  if (!result) return null;

  const copyText = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const hasEmailFields =
    result.parsedEmailFields && Object.keys(result.parsedEmailFields).length > 0;

  return (
    <section className="flex min-h-0 flex-1 flex-col rounded-xl border border-slate-200 bg-white p-3 shadow-xs dark:border-slate-800 dark:bg-slate-900">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-slate-100 pb-2 dark:border-slate-800">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <h2 className="text-xs font-semibold text-slate-900 dark:text-slate-100">
            Response
          </h2>
          {result.imagesSentCount > 0 && (
            <span className="inline-flex items-center gap-1 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:bg-indigo-950/80 dark:text-indigo-300">
              <ImageIcon className="h-2.5 w-2.5" />
              {result.imagesSentCount} image{result.imagesSentCount === 1 ? '' : 's'}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={() => void copyText('all', result.responseText)}
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-slate-700 transition hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            {copiedKey === 'all' ? (
              <>
                <Check className="h-3 w-3 text-emerald-600 dark:text-emerald-400" />
                Copied
              </>
            ) : (
              <>
                <Copy className="h-3 w-3" />
                Copy MD
              </>
            )}
          </button>

          <button
            type="button"
            disabled={isLocked}
            onClick={onClear}
            title="Clear all results"
            aria-label="Clear all results"
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-600 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-rose-800 dark:hover:bg-rose-950/60 dark:hover:text-rose-300"
          >
            <Trash2 className="h-3 w-3" />
            Clear
          </button>
        </div>
      </div>

      {hasEmailFields && result.parsedEmailFields ? (
        <div className="mt-2.5 min-h-0 flex-1 space-y-2 overflow-y-auto pr-0.5">
          {Object.entries(result.parsedEmailFields).map(([key, value]) => (
            <div
              key={key}
              className="rounded-lg border border-slate-200 bg-slate-50/70 p-2 dark:border-slate-700 dark:bg-slate-800/60"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                  {key}
                </span>
                <button
                  type="button"
                  onClick={() => void copyText(key, value)}
                  className="inline-flex items-center gap-1 text-[10px] font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-100"
                >
                  {copiedKey === key ? (
                    <Check className="h-2.5 w-2.5 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy className="h-2.5 w-2.5" />
                  )}
                  {copiedKey === key ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div className="mt-1">
                {key === 'body' || key === 'Customer Email' ? (
                  <MarkdownContent content={value} />
                ) : (
                  <p className="whitespace-pre-wrap break-words text-xs text-slate-800 dark:text-slate-200">
                    {value}
                  </p>
                )}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-2.5 min-h-0 flex-1 overflow-y-auto rounded-lg border border-slate-100 bg-slate-50 p-2.5 dark:border-slate-800 dark:bg-slate-950/60">
          <MarkdownContent content={result.responseText} />
        </div>
      )}
    </section>
  );
}
