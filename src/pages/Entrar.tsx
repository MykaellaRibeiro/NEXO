import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowRight, Lock, Mail } from 'lucide-react';
import { BOTAO_LARGO, Campo, LINK, TelaPublica, destinoSeguro } from '@/components/layout/TelaPublica';
import { Button } from '@/components/ui/button';
import { carregarSupabase } from '@/lib/carregarSupabase';
import { CHAVE_CONVITE_PENDENTE, destinoDepoisDoLogin } from '@/lib/convite';
import { ehErroDeRede, useConexao } from '@/hooks/useConexao';

// docs/03-FLUXO.md §2 · Entrar (/login)
export default function Entrar() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // Vindo do Redefinir senha: aviso de senha alterada (FLUXO §2).
  const senhaAlterada = (useLocation().state as { senhaAlterada?: boolean } | null)?.senhaAlterada === true;
  const { falhou } = useConexao();
  const [email, setEmail] = useState('');
  const [senha, setSenha] = useState('');
  const [erros, setErros] = useState<{ email?: string; senha?: string }>({});
  const [erroCredencial, setErroCredencial] = useState(false);
  const [enviando, setEnviando] = useState(false);

  const entrar = async () => {
    const vazios = {
      email: email.trim() ? undefined : 'Digite seu email',
      senha: senha ? undefined : 'Digite sua senha',
    };
    setErros(vazios);
    setErroCredencial(false);
    if (vazios.email || vazios.senha) {
      document.getElementById(vazios.email ? 'email' : 'senha')?.focus();
      return;
    }
    setEnviando(true);
    const supabase = await carregarSupabase().catch(() => null);
    if (!supabase) {
      setEnviando(false);
      falhou(entrar);
      return;
    }
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password: senha });
    setEnviando(false);
    if (!error) {
      // D04c: convite guardado (Auth.tsx:61-69 da main) vence o ?next= e sai ao usar.
      let pendente: string | null = null;
      try {
        pendente = sessionStorage.getItem(CHAVE_CONVITE_PENDENTE);
        sessionStorage.removeItem(CHAVE_CONVITE_PENDENTE);
      } catch {
        /* sem storage */
      }
      navigate(destinoDepoisDoLogin(pendente, destinoSeguro(params.get('next'))), { replace: true });
    } else if (ehErroDeRede(error)) {
      falhou(entrar);
    } else {
      setErroCredencial(true);
    }
  };

  const aoEnviar = (e: FormEvent) => {
    e.preventDefault();
    void entrar();
  };

  return (
    <TelaPublica
      titulo="Entre no Wolf Nexo"
      tituloDaAba={null}
      rotulo="Acessar plataforma"
      subtitulo="Continue de onde parou. Seu pipeline te espera."
      termos
    >
      {senhaAlterada && (
        <p role="status" className="text-small text-success">
          Senha alterada. Entre com a senha nova.
        </p>
      )}
      <form noValidate onSubmit={aoEnviar} className="flex flex-col gap-4">
        <Campo
          id="email"
          rotulo="E-mail"
          icone={Mail}
          type="email"
          autoComplete="email"
          inputMode="email"
          spellCheck={false}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          erro={erros.email}
        />
        <Campo
          id="senha"
          rotulo="Senha"
          icone={Lock}
          type="password"
          autoComplete="current-password"
          alternarVisibilidade
          acaoDoRotulo={
            <Link to="/esqueci-senha" className={`text-small ${LINK}`}>
              Esqueci a senha
            </Link>
          }
          value={senha}
          onChange={(e) => setSenha(e.target.value)}
          erro={erros.senha}
        />
        {erroCredencial && (
          <p role="alert" className="text-small text-danger">
            Email ou senha incorretos. Se você acabou de criar a conta, confirme o email antes.
          </p>
        )}
        <Button type="submit" variant="primary" carregando={enviando} className={BOTAO_LARGO}>
          Entrar
          <ArrowRight aria-hidden="true" />
        </Button>
      </form>
    </TelaPublica>
  );
}
