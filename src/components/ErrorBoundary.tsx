import React from 'react';
import { Button } from '@/components/ui/button';

/**
 * Erro de RENDER em qualquer tela: sem isto o React desmonta a árvore inteira
 * e sobra tela branca. Não pega erro assíncrono (fetch, timer): esses
 * continuam no toast de quem chamou. A saída é recarregar a página.
 */
export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, { erro: boolean }> {
  state = { erro: false };

  static getDerivedStateFromError() {
    return { erro: true };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo) {
    console.error('[ErrorBoundary] Erro de tela', error, info.componentStack);
  }

  render() {
    if (!this.state.erro) return this.props.children;
    return (
      <div className="flex min-h-[100dvh] items-center justify-center bg-bg p-6">
        <div role="alert" className="flex max-w-sm flex-col items-center gap-4 text-center">
          <p className="text-body text-text">Algo deu errado.</p>
          <Button type="button" variant="primary" onClick={() => window.location.reload()}>
            Recarregar
          </Button>
        </div>
      </div>
    );
  }
}
