import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { isDesktopEdition } from './desktop/desktopMode';
import { applyDocumentTheme, getStoredTheme } from './contexts/ThemeContext';
import './index.css';

applyDocumentTheme(getStoredTheme());

if (typeof window !== 'undefined' && window.location.protocol !== 'file:' && !isDesktopEdition()) {
  registerSW({ immediate: true });
}

createRoot(document.getElementById('root')!).render(<App />);
