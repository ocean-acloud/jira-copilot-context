import { useEffect } from 'react';
import type { ThemeMode } from '../shared/types';

export const THEME_CACHE_KEY = 'jira_copilot_theme';

export function resolveIsDark(theme: ThemeMode): boolean {
  if (theme === 'dark') return true;
  if (theme === 'light') return false;
  return window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function applyThemeToDocument(theme: ThemeMode): void {
  const isDark = resolveIsDark(theme);
  document.documentElement.classList.toggle('dark', isDark);
  try {
    localStorage.setItem(THEME_CACHE_KEY, theme);
  } catch {
    // ignore storage quota errors
  }
}

export function getCachedTheme(): ThemeMode {
  try {
    const val = localStorage.getItem(THEME_CACHE_KEY);
    if (val === 'light' || val === 'dark' || val === 'system') return val;
  } catch {
    // ignore
  }
  return 'system';
}

export function useTheme(theme: ThemeMode): void {
  useEffect(() => {
    applyThemeToDocument(theme);
    if (theme !== 'system') return;

    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => applyThemeToDocument('system');
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [theme]);
}
