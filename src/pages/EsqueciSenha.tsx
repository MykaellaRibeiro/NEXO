import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Mail } from 'lucide-react';
import { BOTAO_LARGO, Campo, LINK, TelaPublica } from '@/components/layout/TelaPublica';
import { Button } from '@/components/ui/button';
import { carregarSupabase } from '@/lib/carregarSupabase';
import { ehErroDeRede, useConexao } from '@/hooks/useConexao';

// docs/03-FLUXO.md §2 · Esqueci a senha (/esqueci-senha)
export default function EsqueciSenha() {
  const { falhou } = useConexao();
  const [email, setEmail] = useState('');
  const [erroCampo, setErroCampo] = useState<string>();
  const [erroEnvio, setErroEnvio] = useState(false);
  const [enviado, setEnviado] = useState(false);
  const [enviando, setEnviando] = useState(false);

  const enviar = async () => {
    setErroEnvio(false);
    if (!email.trim()) {
      setErroCampo('Digite seu email');
      document.getElementById('email')?.focus();
      return;
    }
    setErroCampo(undefined);
    setEnviando(true);
    const supabase = await carregarSupabase().catch(() => null);
    if (!supabase) {
      setEnviando(false);
      falhou(enviar);
      return;
    }
    // O link do email volta para /redefinir-senha, que troca a senha com a sessão de recuperação.
    const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), {
      redirectTo: `${window.location.origin}/redefinir-senha`,
    });
    setEnviando(false);
    if (!error) setEnviado(true);
    else if (ehErroDeRede(error)) falhou(enviar);
    else setErroEnvio(true);
  };

  const aoEnviar = (e: FormEvent) => {
    e.preventDefault();
    void enviar();
  };

  return (
    <TelaPublica
      titulo="Redefinir senha"
      tituloDaAba="Esqueci a senha"
      subtitulo="Digite seu email e enviamos um link pra criar uma senha nova."
      rodape={
        <Link to="/login" className={LINK}>
          Voltar pra entrar
        </Link>
      }
    >
      {enviado ? (
        <p role="status" className="text-body text-text">
          Se esse email tiver conta, o link já foi enviado. Confira a caixa de entrada.
        </p>
      ) : (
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
            erro={erroCampo}
          />
          {erroEnvio && (
            <p role="alert" className="text-small text-danger">
              Não conseguimos enviar o email agora. Tente de novo em alguns minutos.
            </p>
          )}
          <Button type="submit" variant="primary" carregando={enviando} className={BOTAO_LARGO}>
            Enviar link
          </Button>
        </form>
      )}
    </TelaPublica>
  );
}
