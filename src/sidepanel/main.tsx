import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { applyThemeToDocument, getCachedTheme } from './useTheme';
import './index.css';

// Apply cached theme immediately before React mounts to avoid flash of wrong theme
applyThemeToDocument(getCachedTheme());

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <StrictMode>
      <App />
    </StrictMode>
  );
}
