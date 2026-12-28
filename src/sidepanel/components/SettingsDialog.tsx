import { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Select from '@radix-ui/react-select';
import { ChevronDown, X } from 'lucide-react';
import type { ExtensionSettings, ThemeMode } from '../../shared/types';

interface SettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: ExtensionSettings;
  isLocked: boolean;
  onSave: (settings: ExtensionSettings) => Promise<boolean>;
}

const COPILOT_TARGETS = [
  { label: 'M365 Copilot (m365.cloud.microsoft/chat)', value: 'https://m365.cloud.microsoft/chat' },
  { label: 'Copilot (copilot.microsoft.com)', value: 'https://copilot.microsoft.com/' },
];

const THEME_OPTIONS: Array<{ label: string; value: ThemeMode }> = [
  { label: 'System (Default)', value: 'system' },
  { label: 'Light', value: 'light' },
  { label: 'Dark', value: 'dark' },
];

export function SettingsDialog({
  open,
  onOpenChange,
  settings,
  isLocked,
  onSave,
}: SettingsDialogProps) {
  const [copilotUrl, setCopilotUrl] = useState(settings.copilotUrl);
  const [theme, setTheme] = useState<ThemeMode>(settings.theme);
  const [emailTemplatePrompt, setEmailTemplatePrompt] = useState(settings.emailTemplatePrompt);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setCopilotUrl(settings.copilotUrl);
      setTheme(settings.theme);
      setEmailTemplatePrompt(settings.emailTemplatePrompt);
    }
  }, [open, settings]);

  const handleSave = async () => {
    if (isLocked) return;
    setSaving(true);
    const ok = await onSave({
      ...settings,
      copilotUrl,
      theme,
      emailTemplatePrompt,
    });
    setSaving(false);
    if (ok) onOpenChange(false);
  };

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-slate-900/50 backdrop-blur-[1px] dark:bg-black/65" />
        <Dialog.Content className="fixed inset-x-3 top-1/2 z-50 mx-auto max-w-sm -translate-y-1/2 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xl focus:outline-none dark:border-slate-700 dark:bg-slate-900">
          <div className="flex items-center justify-between border-b border-slate-200 px-3.5 py-2.5 dark:border-slate-800">
            <Dialog.Title className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Settings
            </Dialog.Title>
            <Dialog.Close asChild>
              <button
                type="button"
                aria-label="Close"
                className="rounded-md p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </Dialog.Close>
          </div>

          <div className="space-y-4 p-3.5 text-xs">
            <div className="space-y-1.5">
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                Theme
              </label>
              <Select.Root
                value={theme}
                onValueChange={(v) => setTheme(v as ThemeMode)}
                disabled={isLocked}
              >
                <Select.Trigger className="flex w-full items-center justify-between rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100">
                  <Select.Value />
                  <Select.Icon>
                    <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                  </Select.Icon>
                </Select.Trigger>
                <Select.Portal>
                  <Select.Content className="z-[60] overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg dark:border-slate-700 dark:bg-slate-800">
                    <Select.Viewport className="p-1">
                      {THEME_OPTIONS.map((t) => (
                        <Select.Item
                          key={t.value}
                          value={t.value}
                          className="cursor-pointer rounded-md px-2.5 py-1.5 text-xs text-slate-800 outline-none data-[highlighted]:bg-blue-50 data-[highlighted]:text-blue-700 dark:text-slate-100 dark:data-[highlighted]:bg-blue-950/70 dark:data-[highlighted]:text-blue-300"
                        >
                          <Select.ItemText>{t.label}</Select.ItemText>
                        </Select.Item>
                      ))}
                    </Select.Viewport>
                  </Select.Content>
                </Select.Portal>
              </Select.Root>
            </div>

            <div className="space-y-1.5">
              <label className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300">
                Copilot URL
              </label>
              <Select.Root
                value={copilotUrl}
                onValueChange={setCopilotUrl}
                disabled={isLocked}
              >
                <Select.Trigger className="flex w-full items-center justify-between rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-800 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100">
                  <Select.Value />
                  <Select.Icon>
                    <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
                  </Select.Icon>
                </Select.Trigger>
                <Select.Portal>
                  <Select.Content className="z-[60] overflow-hidden rounded-lg border border-slate-200 bg-white shadow-lg dark:border-slate-700 dark:bg-slate-800">
                    <Select.Viewport className="p-1">
                      {COPILOT_TARGETS.map((t) => (
                        <Select.Item
                          key={t.value}
                          value={t.value}
                          className="cursor-pointer rounded-md px-2.5 py-1.5 text-xs text-slate-800 outline-none data-[highlighted]:bg-blue-50 data-[highlighted]:text-blue-700 dark:text-slate-100 dark:data-[highlighted]:bg-blue-950/70 dark:data-[highlighted]:text-blue-300"
                        >
                          <Select.ItemText>{t.label}</Select.ItemText>
                        </Select.Item>
                      ))}
                    </Select.Viewport>
                  </Select.Content>
                </Select.Portal>
              </Select.Root>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="email-prompt"
                className="block text-[11px] font-semibold text-slate-700 dark:text-slate-300"
              >
                Email Template Instructions
              </label>
              <textarea
                id="email-prompt"
                rows={4}
                disabled={isLocked}
                value={emailTemplatePrompt}
                onChange={(e) => setEmailTemplatePrompt(e.target.value)}
                className="w-full resize-y rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
              />
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-slate-200 bg-slate-50 px-3.5 py-2.5 dark:border-slate-800 dark:bg-slate-950/60">
            <Dialog.Close asChild>
              <button
                type="button"
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
              >
                Cancel
              </button>
            </Dialog.Close>
            <button
              type="button"
              disabled={isLocked || saving}
              onClick={() => void handleSave()}
              className="rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:bg-slate-400 dark:bg-blue-600 dark:hover:bg-blue-500 dark:disabled:bg-slate-700 dark:disabled:text-slate-400"
            >
              {saving ? 'Saving...' : 'Save'}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
