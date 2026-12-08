import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import './index.css';

// O script de entrada rodou: a recarga automática do index.html (arquivo antigo
// depois de uma publicação) fica liberada de novo para a próxima vez.
try { sessionStorage.removeItem('nexo.recarga-entrada'); } catch { /* sem storage: nada a liberar */ }

// O tema já foi aplicado pelo script inline do index.html, antes do CSS.
const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error('Could not find root element to mount to');
}

ReactDOM.createRoot(rootElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
