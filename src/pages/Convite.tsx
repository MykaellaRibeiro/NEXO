import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Navigate, useNavigate, useParams } from 'react-router-dom';
import { Lock, UserRound } from 'lucide-react';
import { CarregandoRota } from '@/components/layout/CarregandoRota';
import { BOTAO_LARGO, Campo, TelaPublica } from '@/components/layout/TelaPublica';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { setActiveTenantId } from '@/lib/activeTenant';
import {
  CHAVE_AVISO_PENDENTE,
  CHAVE_CONVITE_PENDENTE,
  erroDoLinkNaEntrada,
  papelDoConvite,
  telaDoConvite,
  TEXTO_DO_ERRO_DO_ACEITE,
  validarContaNova,
  type Convite as ConviteLido,
  type ErrosDaContaNova,
} from '@/lib/convite';
import { aceitarConvite, definirNomeESenha, lerConvite } from '@/services/api';

const guardar = (chave: string, valor: string) => {
  try {
    sessionStorage.setItem(chave, valor);
  } catch {
    /* sem storage: a pessoa volta ao convite pelo link do e-mail */
  }
};
const apagar = (chave: string) => {
  try {
    sessionStorage.removeItem(chave);
  } catch {
    /* sem storage */
  }
};

// Carregando num componente próprio, com a mesma cara: quando o convite chega, a tela é
// montada de novo em vez de o bloco centralizado crescer e empurrar tudo (CLS 0,167 na
// Lighthouse do celular).
function CarregandoConvite() {
  return (
    <TelaPublica titulo="Convite" tituloDaAba="Convite">
      <p role="status" className="text-body text-text-muted">
        Carregando convite...
      </p>
    </TelaPublica>
  );
}

function Aviso({ titulo, texto, children }: { titulo: string; texto: ReactNode; children?: ReactNode }) {
  return (
    <TelaPublica titulo={titulo} tituloDaAba="Convite">
      <div role="alert" className="flex flex-col gap-4">
        <p className="text-body text-text">{texto}</p>
        {children}
      </div>
    </TelaPublica>
  );
}

// docs/03-FLUXO.md §3 · Convite (/convite/:token), igual a src/pages/AcceptInvite.tsx
// (origin/main): o convite só é lido com sessão (a conta nova chega pelo link do e-mail,
// já com a sessão; quem tem conta e está fora vai ao login e volta). Conta nova define
// nome e senha antes de aceitar. Tela pública: o aviso de sucesso vai para a primeira
// tela logada (o toast só existe dentro do SoLogado).
export default function Convite() {
  const { token = '' } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const { estado, session, sair, tentarDeNovo } = useAuth();
  const [leitura, setLeitura] = useState<'carregando' | 'erro' | ConviteLido>('carregando');
  const [tentativa, setTentativa] = useState(0);
  const [nome, setNome] = useState('');
  const [senha, setSenha] = useState('');
  const [confirmar, setConfirmar] = useState('');
  const [erros, setErros] = useState<ErrosDaContaNova>({});
  const [erroDoAceite, setErroDoAceite] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  const [erroAoSair, setErroAoSair] = useState(false);
  const userId = session?.user.id ?? null;

  useEffect(() => {
    if (!token || !userId) return;
    // De volta ao convite com sessão: o token guardado não pode desviar um login futuro.
    apagar(CHAVE_CONVITE_PENDENTE);
    let vivo = true;
    setLeitura('carregando');
    lerConvite(token).then((r) => vivo && setLeitura('error' in r ? 'erro' : r.convite));
    return () => {
      vivo = false;
    };
  }, [token, userId, tentativa]);

  useEffect(() => {
    const doPerfil = session?.user.user_metadata?.full_name;
    if (typeof doPerfil === 'string' && doPerfil.trim()) setNome((n) => n || doPerfil.trim());
  }, [session]);

  if (!token) return <Navigate to="/" replace />;

  const sessao = estado === 'carregando' ? 'carregando' : session ? 'com' : 'sem';
  const tela = telaDoConvite(sessao, !!erroDoLinkNaEntrada(token), leitura);

  if (tela.tipo === 'carregando') return sessao === 'carregando' ? <CarregandoRota /> : <CarregandoConvite />;
  if (tela.tipo === 'ir-para-login') {
    // O token vai só no sessionStorage, nunca na URL; o Entrar volta para cá.
    guardar(CHAVE_CONVITE_PENDENTE, token);
    return <Navigate to="/login" replace />;
  }
  if (tela.tipo === 'link-vencido')
    return <Aviso titulo="Link expirado" texto="Este link de convite venceu ou já foi usado. Peça a quem convidou para reenviar o convite." />;
  if (tela.tipo === 'erro-de-leitura')
    return (
      <Aviso titulo="Convite" texto="Não deu pra carregar o convite.">
        <Button variant="primary" className={BOTAO_LARGO} onClick={() => setTentativa((n) => n + 1)}>
          Tentar de novo
        </Button>
      </Aviso>
    );
  if (tela.tipo === 'invalido') return <Aviso titulo="Convite inválido" texto="Este convite não existe, foi cancelado ou já foi utilizado." />;
  if (tela.tipo === 'expirado') return <Aviso titulo="Convite expirado" texto="Peça ao administrador para gerar um novo convite." />;
  if (tela.tipo === 'outra-conta')
    return (
      <Aviso
        titulo="Convite para outra conta"
        texto={
          <>
            Este convite é para <strong className="font-bold text-primary-text">{tela.emailMascarado}</strong>. Saia e entre com essa conta para aceitar.
          </>
        }
      >
        {/* Saída que falhou: a sessão continua, então fica aqui e não guarda o convite (CX1111). */}
        <div aria-live="polite" className="empty:hidden">
          {erroAoSair && (
            <p role="alert" className="text-small text-danger">
              Não deu pra sair. Tente de novo.
            </p>
          )}
        </div>
        <Button
          variant="primary"
          className={BOTAO_LARGO}
          onClick={async () => {
            setErroAoSair(false);
            const r = await sair();
            if (!r.ok) {
              apagar(CHAVE_CONVITE_PENDENTE);
              setErroAoSair(true);
              return;
            }
            guardar(CHAVE_CONVITE_PENDENTE, token);
            navigate('/login', { replace: true });
          }}
        >
          Sair e entrar com outra conta
        </Button>
      </Aviso>
    );

  const { contaNova, convite } = tela;

  // Ordem do antigo (AcceptInvite.tsx:134-182): nome e senha, depois o aceite. Repetir é
  // seguro: a senha regrava e o aceite de quem já entrou volta o mesmo erro tratado.
  const aceitar = async () => {
    setErroDoAceite(null);
    if (contaNova) {
      const novos = validarContaNova({ nome, senha, confirmar });
      setErros(novos);
      const primeiro = (['nome', 'senha', 'confirmar'] as const).find((c) => novos[c]);
      if (primeiro) {
        document.getElementById(`convite-${primeiro}`)?.focus();
        return;
      }
    }
    setEnviando(true);
    if (contaNova) {
      const r = await definirNomeESenha(nome, senha);
      if ('error' in r) {
        setEnviando(false);
        setErroDoAceite(r.error === 'sem_sessao' ? TEXTO_DO_ERRO_DO_ACEITE.not_authenticated : TEXTO_DO_ERRO_DO_ACEITE.unknown);
        return;
      }
    }
    const r = await aceitarConvite(token);
    if ('error' in r) {
      setEnviando(false);
      setErroDoAceite(TEXTO_DO_ERRO_DO_ACEITE[r.error]);
      return;
    }
    // A empresa nova vira a ativa e o papel é relido; o aviso sai na primeira tela logada.
    setActiveTenantId(r.tenantId);
    guardar(CHAVE_AVISO_PENDENTE, `Você entrou em ${convite.empresa ?? 'sua empresa'}!`);
    tentarDeNovo();
    navigate('/', { replace: true });
  };

  const aoEnviar = (e: FormEvent) => {
    e.preventDefault();
    void aceitar();
  };

  return (
    <TelaPublica titulo={`Convite para ${convite.empresa ?? 'a empresa'}`} tituloDaAba="Convite">
      <form noValidate onSubmit={aoEnviar} className="flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <p className="text-body text-text">
            Você foi convidado como <strong className="font-bold text-primary-text">{papelDoConvite(convite.papel)}</strong>.
          </p>
          <p className="text-small text-text-muted">Destinatário: {convite.emailMascarado}</p>
        </div>
        {contaNova && (
          <>
            <Campo
              id="convite-nome"
              rotulo="Seu nome"
              icone={UserRound}
              autoComplete="name"
              value={nome}
              onChange={(e) => setNome(e.target.value)}
              erro={erros.nome}
            />
            <Campo
              id="convite-senha"
              rotulo="Crie sua senha"
              icone={Lock}
              type="password"
              autoComplete="new-password"
              value={senha}
              onChange={(e) => setSenha(e.target.value)}
              erro={erros.senha}
              {...(erros.senha ? {} : { 'aria-describedby': 'convite-senha-ajuda' })}
            />
            {!erros.senha && (
              <p id="convite-senha-ajuda" className="-mt-2 text-small text-text-muted">
                Pelo menos 8 caracteres.
              </p>
            )}
            <Campo
              id="convite-confirmar"
              rotulo="Confirmar senha"
              icone={Lock}
              type="password"
              autoComplete="new-password"
              value={confirmar}
              onChange={(e) => setConfirmar(e.target.value)}
              erro={erros.confirmar}
            />
          </>
        )}
        <div aria-live="polite" className="empty:hidden">
          {erroDoAceite && (
            <p role="alert" className="text-small text-danger">
              {erroDoAceite}
            </p>
          )}
        </div>
        <Button type="submit" variant="primary" carregando={enviando} className={BOTAO_LARGO}>
          {enviando ? 'Entrando...' : contaNova ? 'Definir senha e entrar' : 'Entrar na empresa'}
        </Button>
      </form>
    </TelaPublica>
  );
}
