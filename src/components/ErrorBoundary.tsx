import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  message: string;
  stack: string;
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
      message: error?.message || String(error),
      stack: error?.stack || '',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Auralis ErrorBoundary caught:', error, info);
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
          gap: '16px',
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
          <h1 style={{ fontSize: '20px', fontWeight: 800, margin: '0 0 8px' }}>
            Auralis hit a runtime error
          </h1>
          <p style={{ fontSize: '14px', color: '#fda4af', margin: '0 0 12px', wordBreak: 'break-word' }}>
            {this.state.message}
          </p>
          {this.state.stack && (
            <pre
              style={{
                fontSize: '11px',
                color: 'rgba(255,255,255,0.65)',
                background: 'rgba(0,0,0,0.45)',
                borderRadius: '12px',
                padding: '12px',
                overflowX: 'auto',
                whiteSpace: 'pre-wrap',
                wordBreak: 'break-word',
                maxHeight: '220px',
                margin: '0 0 14px',
              }}
            >
              {this.state.stack}
            </pre>
          )}
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              width: '100%',
              padding: '12px',
              borderRadius: '14px',
              border: 'none',
              background: '#5eb5ff',
              color: '#06090e',
              fontWeight: 700,
              fontSize: '14px',
            }}
          >
            Reload App
          </button>
        </div>
      </div>
    );
  }
}
