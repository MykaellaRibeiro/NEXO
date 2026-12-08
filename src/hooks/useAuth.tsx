import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import type { Session } from '@supabase/supabase-js';
import { carregarSupabase } from '@/lib/carregarSupabase';
import { setActiveTenantId } from '@/lib/activeTenant';
import type { MeuTenant, Papel } from '@/lib/tenantRole';

// `falha-cliente`: o chunk do supabase-js não baixou; sem ele não há como saber da sessão.
export type EstadoSessao = 'carregando' | 'sem-sessao' | 'com-sessao' | 'falha-cliente';

interface Auth {
  estado: EstadoSessao;
  session: Session | null;
  tenant: MeuTenant | null;
  // true até saber se há sessão e, havendo, de qual tenant ela é.
  carregando: boolean;
  // A sessão acabou pelo botão Sair: vai para /login sem ?next (FLUXO, padrões globais).
  saiu: boolean;
  // Falha ao ler o tenant não é "usuário sem tenant": as rotas só abrem depois de carregar.
  erroTenant: boolean;
  tentarDeNovo: () => void;
  // Relê o papel e a empresa sem esvaziar a sessão (a tela não desmonta): o papel antigo
  // vale até o novo chegar. D19: depois de entregar a empresa, o dono vira admin na hora.
  relerPapel: () => void;
  // Seletor de empresa (S2): troca na hora (nome e papel já vêm na lista de empresas) e
  // relê para confirmar. Empresa que não está na lista: nada muda.
  trocarEmpresa: (tenantId: string) => void;
  // Empresa que ainda não está na lista (acabou de ser criada ou restaurada): entra na hora
  // com o nome e o papel conhecidos (criada: owner; restaurada: viewer, o menor acesso, até a
  // releitura dizer o papel de verdade), sem desmontar a tela (o toast fica).
  entrarNaEmpresa: (tenantId: string, empresa: { nome: string; papel: Papel }) => void;
  // ok:false = a saída falhou e a sessão continua (CX1111): quem chama decide o aviso.
  sair: () => Promise<{ ok: true } | { ok: false }>;
}

const AuthContext = createContext<Auth | null>(null);

// Atalho para a tela pública pintar sem esperar o supabase-js: sem token salvo e sem
// retorno de login na URL (confirmação, recuperação, OAuth), não há sessão a ler.
// A chave `sb-<projeto>-auth-token` é o formato do supabase-js; se ele mudar, o pior
// caso é o formulário aparecer e, com a sessão lida, ir para "/". Storage bloqueado
// conta como "pode haver sessão": espera o cliente.
function semSessaoNaPartida(): boolean {
  if (/(access_token|refresh_token|error|code)=/.test(window.location.hash + window.location.search)) return false;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      if (/^sb-.+-auth-token$/.test(localStorage.key(i) ?? '')) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [sessaoLida, setSessaoLida] = useState(false);
  const [semSessaoSalva] = useState(semSessaoNaPartida);
  // O tenant guarda de qual usuário ele é: resposta de outro usuário não vale.
  const [lido, setLido] = useState<{ userId: string; tenant: MeuTenant | null; falhou: boolean } | null>(null);
  const [tentativa, setTentativa] = useState(0);
  // O cliente chega por import(): se o chunk não baixar, as rotas mostram o erro de carga.
  const [falhaCliente, setFalhaCliente] = useState(false);
  const [saiu, setSaiu] = useState(false);

  useEffect(() => {
    let vivo = true;
    let cancelar: (() => void) | undefined;
    carregarSupabase()
      .then((supabase) => {
        if (!vivo) return;
        const { data: { subscription } } = supabase.auth.onAuthStateChange((_evento, nova) => {
          setSession(nova);
          setSessaoLida(true);
          if (nova) setSaiu(false);
        });
        cancelar = () => subscription.unsubscribe();
      })
      .catch(() => {
        if (vivo) setFalhaCliente(true);
      });
    return () => {
      vivo = false;
      cancelar?.();
    };
  }, []);

  // Depende de `user.id`, não do objeto: cada refresh de token entrega um `user` novo.
  const userId = session?.user.id ?? null;
  useEffect(() => {
    if (!userId) return;
    let vivo = true;
    import('@/lib/tenantRole')
      .then((m) => m.getMyTenantRole(userId))
      .then((tenant) => {
        if (vivo) setLido({ userId, tenant, falhou: false });
      })
      .catch(() => {
        if (vivo) setLido({ userId, tenant: null, falhou: true });
      });
    return () => {
      vivo = false;
    };
  }, [userId, tentativa]);

  // `scope: 'local'`: sai só deste navegador, sem revogar a sessão nos outros aparelhos.
  // A marca vem antes do signOut: o SIGNED_OUT chega antes de ele resolver, e o
  // SoLogado redireciona nesse mesmo instante. Se a saída falhar, a marca sai.
  const sair = async (): Promise<{ ok: true } | { ok: false }> => {
    setSaiu(true);
    try {
      const supabase = await carregarSupabase();
      const { error } = await supabase.auth.signOut({ scope: 'local' });
      if (!error) return { ok: true };
    } catch {
      /* rede ou cliente que não carregou: a sessão continua */
    }
    setSaiu(false);
    return { ok: false };
  };

  const tentarDeNovo = () => {
    // O navegador guarda o import() que falhou: só recarregar a página baixa de novo.
    if (falhaCliente) {
      window.location.reload();
      return;
    }
    setLido(null);
    setTentativa((n) => n + 1);
  };

  const relerPapel = () => setTentativa((n) => n + 1);
  const trocarEmpresa = (id: string) => {
    const atual = lido && lido.userId === userId ? lido.tenant : null;
    const nova = atual?.empresas.find((e) => e.tenantId === id);
    if (!atual || !nova || atual.tenantId === id) return;
    // A camada de dados passa a ler da nova empresa no mesmo instante em que a tela muda de
    // empresa: as telas marcadas por empresa não guardam nada lido da nova como da antiga.
    setActiveTenantId(id);
    setLido({ userId: userId as string, falhou: false, tenant: { ...atual, tenantId: id, tenantName: nova.nome, role: nova.papel } });
    setTentativa((n) => n + 1);
  };
  const entrarNaEmpresa = (id: string, empresa: { nome: string; papel: Papel }) => {
    const atual = lido && lido.userId === userId ? lido.tenant : null;
    setActiveTenantId(id);
    if (atual) {
      const empresas = atual.empresas.some((e) => e.tenantId === id) ? atual.empresas : [...atual.empresas, { tenantId: id, ...empresa }];
      setLido({ userId: userId as string, falhou: false, tenant: { ...atual, tenantId: id, tenantName: empresa.nome, role: empresa.papel, empresas } });
    } else setLido(null);
    setTentativa((n) => n + 1);
  };

  const estado: EstadoSessao = falhaCliente
    ? 'falha-cliente'
    : !sessaoLida
      ? semSessaoSalva
        ? 'sem-sessao'
        : 'carregando'
      : session
        ? 'com-sessao'
        : 'sem-sessao';
  const tenantAtual = lido && lido.userId === userId ? lido : null;
  const carregando = estado === 'carregando' || (estado === 'com-sessao' && tenantAtual === null);
  const erroTenant = tenantAtual?.falhou ?? false;

  return (
    <AuthContext.Provider value={{ estado, saiu, session, tenant: tenantAtual?.tenant ?? null, carregando, erroTenant, tentarDeNovo, relerPapel, trocarEmpresa, entrarNaEmpresa, sair }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): Auth {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth fora do AuthProvider');
  return ctx;
}
