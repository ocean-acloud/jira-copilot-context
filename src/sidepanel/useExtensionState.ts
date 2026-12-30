import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_LOCK_STATE, DEFAULT_SETTINGS, STORAGE_KEYS } from '../shared/storage';
import {
  buildZip,
  dataUrlToUint8Array,
  textToUint8Array,
} from '../shared/zip-builder';
import type {
  CopilotStatus,
  EmailTemplateId,
  ExportedImageFile,
  ExtensionSettings,
  ExtensionStateSnapshot,
  JiraTicketContext,
  JobResult,
  LockState,
  MyTicketsTimeframe,
  PresetId,
  RoutingTeam,
  StateUpdatedMessage,
} from '../shared/types';

const DEFAULT_COPILOT_STATUS: CopilotStatus = {
  state: 'checking',
  message: 'Checking Copilot...',
  tabId: null,
  url: null,
  checkedAt: 0,
};

export function useExtensionState() {
  const [lock, setLock] = useState<LockState>(DEFAULT_LOCK_STATE);
  const [context, setContext] = useState<JiraTicketContext | null>(null);
  const [lastResult, setLastResult] = useState<JobResult | null>(null);
  const [settings, setSettings] = useState<ExtensionSettings>(DEFAULT_SETTINGS);
  const [activeTabIssueKey, setActiveTabIssueKey] = useState<string | null>(null);
  const [isJiraTab, setIsJiraTab] = useState(false);
  const [copilotStatus, setCopilotStatus] = useState<CopilotStatus>(DEFAULT_COPILOT_STATUS);
  const [loading, setLoading] = useState(true);
  const [localError, setLocalError] = useState<string | null>(null);

  const loadState = useCallback(async () => {
    try {
      const snapshot = (await chrome.runtime.sendMessage({
        type: 'GET_STATE',
      })) as ExtensionStateSnapshot | undefined;
      if (snapshot) {
        if (snapshot.lock) setLock(snapshot.lock);
        setContext(snapshot.context ?? null);
        setLastResult(snapshot.lastResult ?? null);
        setActiveTabIssueKey(snapshot.activeTabIssueKey ?? null);
        setIsJiraTab(Boolean(snapshot.isJiraTab));
        if (snapshot.copilotStatus) setCopilotStatus(snapshot.copilotStatus);
        if (snapshot.settings) setSettings(snapshot.settings);
      }
    } catch (err) {
      setLocalError(
        err instanceof Error ? err.message : 'Unable to connect to extension background.'
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadState();

    const onFocus = () => void loadState();
    window.addEventListener('focus', onFocus);

    const onMessage = (message: StateUpdatedMessage) => {
      if (!message || message.type !== 'STATE_UPDATED') return;
      if (message.lock) setLock(message.lock);
      if ('context' in message && message.context !== undefined) {
        setContext(message.context);
      }
      if ('lastResult' in message && message.lastResult !== undefined) {
        setLastResult(message.lastResult);
      }
      if ('activeTabIssueKey' in message && message.activeTabIssueKey !== undefined) {
        setActiveTabIssueKey(message.activeTabIssueKey);
      }
      if ('isJiraTab' in message && message.isJiraTab !== undefined) {
        setIsJiraTab(message.isJiraTab);
      }
      if (message.copilotStatus) {
        setCopilotStatus(message.copilotStatus);
      }
      if (message.settings) {
        setSettings(message.settings);
      }
    };

    const onStorageChange = (
      changes: { [key: string]: chrome.storage.StorageChange },
      areaName: string
    ) => {
      if (areaName === 'session') {
        if (changes[STORAGE_KEYS.lock]?.newValue) {
          setLock(changes[STORAGE_KEYS.lock].newValue as LockState);
        }
        if (STORAGE_KEYS.context in changes) {
          setContext((changes[STORAGE_KEYS.context].newValue as JiraTicketContext | null) ?? null);
        }
        if (STORAGE_KEYS.lastResult in changes) {
          setLastResult((changes[STORAGE_KEYS.lastResult].newValue as JobResult | null) ?? null);
        }
      } else if (areaName === 'local' && changes[STORAGE_KEYS.settings]?.newValue) {
        setSettings(changes[STORAGE_KEYS.settings].newValue as ExtensionSettings);
      }
    };

    chrome.runtime.onMessage.addListener(onMessage);
    chrome.storage.onChanged.addListener(onStorageChange);
    return () => {
      window.removeEventListener('focus', onFocus);
      chrome.runtime.onMessage.removeListener(onMessage);
      chrome.storage.onChanged.removeListener(onStorageChange);
    };
  }, [loadState]);

  const runPreset = useCallback(
    async (
      presetId: PresetId,
      customQuestion?: string,
      templateId?: EmailTemplateId,
      includeProbing?: boolean,
      timeframe?: MyTicketsTimeframe,
      routingTeam?: RoutingTeam
    ) => {
      setLocalError(null);
      const res = (await chrome.runtime.sendMessage({
        type: 'RUN_PRESET',
        presetId,
        customQuestion,
        templateId,
        includeProbing,
        timeframe,
        routingTeam,
        refreshContext: true,
      })) as {
        ok?: boolean;
        error?: string;
        downloadBundle?: {
          zipFilename: string;
          mdFilename: string;
          mdContent: string;
          images: ExportedImageFile[];
        };
      };
      if (res?.ok && res.downloadBundle) {
        const { zipFilename, mdFilename, mdContent, images } = res.downloadBundle;
        let blob: Blob;
        let downloadName: string;

        if (images.length > 0) {
          const zipBytes = buildZip([
            { path: mdFilename, data: textToUint8Array(mdContent) },
            ...images.map((img) => ({
              path: img.path,
              data: dataUrlToUint8Array(img.dataUrl),
            })),
          ]);
          blob = new Blob([zipBytes as BlobPart], { type: 'application/zip' });
          downloadName = zipFilename;
        } else {
          blob = new Blob([mdContent], { type: 'text/markdown;charset=utf-8' });
          downloadName = mdFilename;
        }

        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = downloadName;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      if (res && res.ok === false && res.error) {
        setLocalError(res.error);
      }
    },
    []
  );

  const cancelJob = useCallback(async () => {
    await chrome.runtime.sendMessage({ type: 'CANCEL_JOB' });
  }, []);

  const focusCopilotTab = useCallback(async () => {
    await chrome.runtime.sendMessage({ type: 'FOCUS_COPILOT_TAB' });
  }, []);

  const startNewCopilotChat = useCallback(async () => {
    setLocalError(null);
    const res = (await chrome.runtime.sendMessage({
      type: 'NEW_COPILOT_CHAT',
    })) as { ok?: boolean; error?: string };
    if (res && res.ok === false && res.error) {
      setLocalError(res.error);
    }
  }, []);

  const deleteCopilotChat = useCallback(async () => {
    setLocalError(null);
    const res = (await chrome.runtime.sendMessage({
      type: 'DELETE_COPILOT_CHAT',
    })) as { ok?: boolean; error?: string };
    if (res && res.ok === false && res.error) {
      setLocalError(res.error);
    }
  }, []);

  const checkCopilotStatus = useCallback(
    async (openIfClosed = false, reloadTab = false) => {
      setCopilotStatus((prev) => ({
        ...prev,
        state: 'checking',
        message: reloadTab ? 'Reloading Copilot tab...' : 'Checking Copilot...',
      }));
      const res = (await chrome.runtime.sendMessage({
        type: 'CHECK_COPILOT_STATUS',
        openIfClosed,
        reloadTab,
      })) as { ok?: boolean; copilotStatus?: CopilotStatus };
      if (res?.copilotStatus) {
        setCopilotStatus(res.copilotStatus);
      }
    },
    []
  );

  const clearStatus = useCallback(async () => {
    setLocalError(null);
    await chrome.runtime.sendMessage({ type: 'CLEAR_STATUS' });
  }, []);

  const clearResults = useCallback(async () => {
    setLocalError(null);
    const res = (await chrome.runtime.sendMessage({
      type: 'CLEAR_RESULTS',
    })) as { ok?: boolean; error?: string };
    if (res?.ok) {
      setContext(null);
      setLastResult(null);
    } else if (res?.error) {
      setLocalError(res.error);
    }
  }, []);

  const copyLogs = useCallback(async (): Promise<boolean> => {
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'GET_LOGS',
      })) as { ok?: boolean; text?: string };
      if (!res?.ok || !res.text) return false;
      await navigator.clipboard.writeText(res.text);
      return true;
    } catch {
      return false;
    }
  }, []);

  const updateSettings = useCallback(async (next: ExtensionSettings) => {
    setLocalError(null);
    const res = (await chrome.runtime.sendMessage({
      type: 'UPDATE_SETTINGS',
      settings: next,
    })) as { ok?: boolean; settings?: ExtensionSettings; error?: string };
    if (res?.ok && res.settings) {
      setSettings(res.settings);
      return true;
    }
    if (res?.error) setLocalError(res.error);
    return false;
  }, []);

  return {
    loading,
    isLocked: lock.isLocked,
    lock,
    context,
    lastResult,
    settings,
    activeIssueKey: activeTabIssueKey ?? context?.issueKey ?? null,
    isJiraTab,
    copilotStatus,
    localError,
    runPreset,
    cancelJob,
    focusCopilotTab,
    startNewCopilotChat,
    deleteCopilotChat,
    checkCopilotStatus,
    clearStatus,
    clearResults,
    copyLogs,
    updateSettings,
  };
}
