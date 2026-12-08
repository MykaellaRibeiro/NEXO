import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';

// F143 · "há alteração não salva" para a área logada inteira. A página com formulário (Sua IA,
// Atendimento) avisa enquanto tem alteração (`useAlteracaoNaoSalva`); a troca de aba, a trilha e
// os links da Lateral perguntam antes de navegar ("Descartar alterações?", foco em "Continuar
// editando"), e o navegador avisa ao recarregar ou fechar (beforeunload). O "voltar" do
// navegador passa sem aviso: o `BrowserRouter` não bloqueia navegação (F144, roteador de dados
// depois do lançamento). A confirmação baixa só quando é preciso.

type Pendente = { descartar: () => void };
interface NaoSalvo {
  registrar: (p: Pendente | null) => void;
  /** Navegação pela tela (troca de aba): com alteração, pergunta antes de `ir`. */
  trocar: (ir: () => void) => void;
  /** Clique num link: com alteração, segura o link e pergunta antes de `ir`. */
  antesDoLink: (e: MouseEvent, ir: () => void) => void;
}
const Contexto = createContext<NaoSalvo | null>(null);
const ConfirmarDescarte = lazy(() => import('@/components/layout/ConfirmarDescarte'));

export function ProvedorNaoSalvo({ children }: { children: ReactNode }) {
  const pendente = useRef<Pendente | null>(null);
  const [pedido, setPedido] = useState<{ ir: () => void } | null>(null);
  const [usado, setUsado] = useState(false);

  useEffect(() => {
    const aoSair = (e: BeforeUnloadEvent) => {
      if (!pendente.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', aoSair);
    return () => window.removeEventListener('beforeunload', aoSair);
  }, []);

  const valor = useMemo<NaoSalvo>(() => {
    const pedir = (ir: () => void) => {
      setUsado(true);
      setPedido({ ir });
    };
    return {
      registrar: (p) => void (pendente.current = p),
      trocar: (ir) => (pendente.current ? pedir(ir) : ir()),
      antesDoLink: (e, ir) => {
        // Nova aba ou janela (Ctrl, ⌘, Shift, botão do meio) não sai desta tela.
        if (!pendente.current || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        pedir(ir);
      },
    };
  }, []);

  const descartar = useCallback(() => {
    const ir = pedido?.ir;
    pendente.current?.descartar();
    pendente.current = null;
    setPedido(null);
    ir?.();
  }, [pedido]);

  return (
    <Contexto.Provider value={valor}>
      {children}
      {usado && (
        <Suspense fallback={null}>
          <ConfirmarDescarte aberto={pedido !== null} aoContinuar={() => setPedido(null)} aoDescartar={descartar} />
        </Suspense>
      )}
    </Contexto.Provider>
  );
}

/** A página com formulário: enquanto `sujo`, sair pela tela pede confirmação; `descartar` volta ao salvo. */
export function useAlteracaoNaoSalva(sujo: boolean, descartar: () => void) {
  const ctx = useContext(Contexto);
  const atual = useRef(descartar);
  atual.current = descartar;
  useEffect(() => {
    if (!ctx) return;
    ctx.registrar(sujo ? { descartar: () => atual.current() } : null);
    return () => ctx.registrar(null);
  }, [ctx, sujo]);
}

const SEM_PROVEDOR: NaoSalvo = { registrar: () => undefined, trocar: (ir) => ir(), antesDoLink: () => undefined };
export const useNaoSalvo = (): NaoSalvo => useContext(Contexto) ?? SEM_PROVEDOR;
