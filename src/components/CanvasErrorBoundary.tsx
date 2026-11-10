import React, { Component, ErrorInfo, ReactNode } from 'react';
import { RefreshCw, AlertTriangle } from 'lucide-react';
import i18n from '../i18n';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class CanvasErrorBoundary extends React.Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
    };
  }

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('[ErrorBoundary]', error.message, errorInfo.componentStack);
    console.error('CanvasErrorBoundary caught an unhandled error inside Canvas:', error, errorInfo);
  }

  private handleReload = () => {
    window.location.reload();
  };

  public render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen w-full bg-[#fbfbf9] text-neutral-800 flex flex-col justify-center items-center px-6 selection:bg-neutral-200">
          <div className="w-full max-w-md bg-white border border-neutral-200 p-8 rounded-xl shadow-[0_1px_3px_rgba(0,0,0,0.02)] text-center">
            <div className="w-12 h-12 bg-amber-50 border border-amber-200/60 rounded-full flex items-center justify-center mx-auto mb-4 text-amber-600">
              <AlertTriangle className="w-6 h-6" />
            </div>
            <h2 className="text-lg font-medium text-neutral-900 mb-2">{i18n.t('errors.canvasErrorTitle', 'An error occurred on the canvas')}</h2>
            <p className="text-sm text-neutral-500 font-light mb-6 leading-relaxed">
              {i18n.t('errors.canvasErrorDesc', 'Unable to display the canvas. Your data is safely stored on the server. Please reload the page to continue.')}
            </p>
            <button
              type="button"
              id="btn-reload-canvas"
              onClick={this.handleReload}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-neutral-900 hover:bg-neutral-800 active:bg-black text-white text-sm font-medium rounded-lg transition-colors cursor-pointer w-full"
            >
              <RefreshCw className="w-4 h-4" />
              <span>{i18n.t('common.refresh', 'Reload page')}</span>
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
