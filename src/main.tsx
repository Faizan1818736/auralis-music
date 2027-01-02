import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import {
  clearYtCacheAndReload,
  ErrorBoundary,
  formatTopStack,
  resetOtaAndReload,
  sanitizeCrashText,
} from './components/ErrorBoundary';

let mounted = false;

function renderFatalFallback(err: unknown) {
  if (document.getElementById('auralis-fatal-fallback')) return;
  const e = err instanceof Error ? err : new Error(String(err || 'Unknown startup error'));
  const msg = sanitizeCrashText(e.message || 'Unknown startup error');
  const stack = formatTopStack(e.stack);

  const root = document.getElementById('root') || document.body;
  const box = document.createElement('div');
  box.id = 'auralis-fatal-fallback';
  box.style.cssText =
    'position:fixed;inset:0;z-index:2147483647;background:#08090d;color:#f8fafc;padding:24px 20px;font-family:system-ui,-apple-system,sans-serif;display:flex;align-items:center;justify-content:center;';

  const card = document.createElement('div');
  card.style.cssText =
    'background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.14);border-radius:20px;padding:20px;max-width:480px;width:100%;';

  const h1 = document.createElement('h1');
  h1.textContent = 'Auralis hit a startup error';
  h1.style.cssText = 'font-size:19px;font-weight:800;margin:0 0 8px;';

  const p = document.createElement('p');
  p.textContent = msg;
  p.style.cssText = 'font-size:13.5px;color:#fda4af;margin:0 0 12px;word-break:break-word;';

  card.appendChild(h1);
  card.appendChild(p);

  if (stack) {
    const pre = document.createElement('pre');
    pre.textContent = stack;
    pre.style.cssText =
      'font-size:11px;color:rgba(255,255,255,0.68);background:rgba(0,0,0,0.45);border-radius:12px;padding:10px 12px;overflow-x:auto;white-space:pre-wrap;word-break:break-word;margin:0 0 14px;';
    card.appendChild(pre);
  }

  const btn1 = document.createElement('button');
  btn1.type = 'button';
  btn1.textContent = 'Clear YT Cache & Reload';
  btn1.style.cssText =
    'width:100%;padding:11px 14px;border-radius:13px;border:none;background:#5eb5ff;color:#06090e;font-weight:700;font-size:13.5px;margin-bottom:8px;';
  btn1.onclick = () => clearYtCacheAndReload();

  const btn2 = document.createElement('button');
  btn2.type = 'button';
  btn2.textContent = 'Reset OTA Update & Reload';
  btn2.style.cssText =
    'width:100%;padding:11px 14px;border-radius:13px;border:1px solid rgba(255,255,255,0.18);background:rgba(255,255,255,0.08);color:#f8fafc;font-weight:700;font-size:13.5px;';
  btn2.onclick = () => void resetOtaAndReload();

  card.appendChild(btn1);
  card.appendChild(btn2);
  box.appendChild(card);
  root.appendChild(box);
}

window.addEventListener('error', (ev) => {
  if (!mounted) {
    renderFatalFallback(ev.error || ev.message);
  }
});

window.addEventListener('unhandledrejection', (ev) => {
  if (!mounted) {
    renderFatalFallback(ev.reason);
  }
});

try {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
  mounted = true;
} catch (err) {
  renderFatalFallback(err);
}
