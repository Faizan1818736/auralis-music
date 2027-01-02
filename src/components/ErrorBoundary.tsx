import { Component, type ErrorInfo, type ReactNode } from 'react';
import { Capacitor } from '@capacitor/core';
import { LiveUpdate } from '@capawesome/capacitor-live-update';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
  stack: string;
}

export function sanitizeCrashText(raw: string): string {
  return String(raw || '')
    .replace(/SAPISID[^;\s]*/gi, '[redacted]')
    .replace(/__Secure-[13]P[^;\s]*/gi, '[redacted]')
    .replace(/Cookie:\s*[^\n]+/gi, 'Cookie: [redacted]')
    .replace(/Authorization:\s*[^\n]+/gi, 'Authorization: [redacted]');
}

export function formatTopStack(stack?: string): string {
  if (!stack) return '';
  return sanitizeCrashText(stack)
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 3)
    .join('\n');
}

export function clearYtCacheAndReload(): void {
  try {
    localStorage.removeItem('auralis_yt_auth_lib_cache_v1');
  } catch {
    // ignore
  }
  window.location.reload();
}

export async function resetOtaAndReload(): Promise<void> {
  try {
    localStorage.removeItem('auralis_last_bundle_id');
  } catch {
    // ignore
  }
  if (Capacitor.isNativePlatform()) {
    try {
      await LiveUpdate.reset();
    } catch {
      // ignore if unsupported
    }
    try {
      await LiveUpdate.reload();
      return;
    } catch {
      // fall through
    }
  }
  window.location.reload();
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = {
    hasError: false,
    message: '',
    stack: '',
  };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: sanitizeCrashText(error?.message || String(error)),
      stack: formatTopStack(error?.stack),
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Auralis ErrorBoundary caught:', sanitizeCrashText(error?.message || ''), info?.componentStack?.slice(0, 240));
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div
        style={{
          minHeight: '100vh',
          background: '#08090d',
          color: '#f8fafc',
          padding: '24px 20px',
          fontFamily: 'system-ui, -apple-system, sans-serif',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
        }}
      >
        <div
          style={{
            background: 'rgba(255,255,255,0.06)',
            border: '1px solid rgba(255,255,255,0.14)',
            borderRadius: '20px',
            padding: '20px',
            maxWidth: '480px',
            width: '100%',
            margin: '0 auto',
          }}
        >
          <h1 style={{ fontSize: '19px', fontWeight: 800, margin: '0 0 8px' }}>
            Auralis hit a startup error
          </h1>
          <p style={{ fontSize: '13.5px', color: '#fda4af', margin: '0 0 12px', wordBreak: 'break-word' }}>
            {this.state.message}
          </p>
          {this.state.stack && (
            <pre
              style={{
                fontSize: '11px',
                color: 'rgba(255,255,255,0.68)',
                background: 'rgba(0,0,0,0.45)',
                borderRadius: '12px',
                padding: '10px 12px',
                overflowX: 'auto',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                margin: '0 0 14px',
              }}
            >
              {this.state.stack}
            </pre>
          )}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <button
              type="button"
              onClick={() => clearYtCacheAndReload()}
              style={{
                width: '100%',
                padding: '11px 14px',
                borderRadius: '13px',
                border: 'none',
                background: '#5eb5ff',
                color: '#06090e',
                fontWeight: 700,
                fontSize: '13.5px',
              }}
            >
              Clear YT Cache &amp; Reload
            </button>
            <button
              type="button"
              onClick={() => void resetOtaAndReload()}
              style={{
                width: '100%',
                padding: '11px 14px',
                borderRadius: '13px',
                border: '1px solid rgba(255,255,255,0.18)',
                background: 'rgba(255,255,255,0.08)',
                color: '#f8fafc',
                fontWeight: 700,
                fontSize: '13.5px',
              }}
            >
              Reset OTA Update &amp; Reload
            </button>
          </div>
        </div>
      </div>
    );
  }
}
