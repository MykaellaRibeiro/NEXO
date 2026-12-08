import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

// Padrão global de erro de rede (docs/03-FLUXO.md, "Padrões globais"): quem
// falhou por rede chama `falhou(tentarDeNovo)`; a barra aparece, a ação é
// repetida quando a conexão volta ou no "Tentar agora".
interface Conexao {
  semConexao: boolean;
  falhou: (tentarDeNovo: () => void) => void;
  tentarAgora: () => void;
}

const ConexaoContext = createContext<Conexao | null>(null);

export function ConexaoProvider({ children }: { children: ReactNode }) {
  const [semConexao, setSemConexao] = useState(() => !navigator.onLine);
  const repetir = useRef<(() => void) | null>(null);

  const tentarAgora = useCallback(() => {
    setSemConexao(!navigator.onLine);
    const acao = repetir.current;
    repetir.current = null;
    acao?.();
  }, []);

  const falhou = useCallback((tentarDeNovo: () => void) => {
    repetir.current = tentarDeNovo;
    setSemConexao(true);
  }, []);

  useEffect(() => {
    const offline = () => setSemConexao(true);
    window.addEventListener('online', tentarAgora);
    window.addEventListener('offline', offline);
    return () => {
      window.removeEventListener('online', tentarAgora);
      window.removeEventListener('offline', offline);
    };
  }, [tentarAgora]);

  return <ConexaoContext.Provider value={{ semConexao, falhou, tentarAgora }}>{children}</ConexaoContext.Provider>;
}

export function useConexao(): Conexao {
  const ctx = useContext(ConexaoContext);
  if (!ctx) throw new Error('useConexao fora do ConexaoProvider');
  return ctx;
}

// supabase-js devolve falha de rede como `AuthRetryableFetchError` (status 0)
// ou deixa o `TypeError` do fetch passar.
export function ehErroDeRede(erro: unknown): boolean {
  if (erro instanceof TypeError) return true;
  const e = erro as { name?: string; status?: number } | null;
  return e?.name === 'AuthRetryableFetchError' || e?.status === 0;
}
