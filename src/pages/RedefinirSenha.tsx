import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { CarregandoRota } from '@/components/layout/CarregandoRota';
import { Lock } from 'lucide-react';
import { BOTAO_LARGO, Campo, TelaPublica } from '@/components/layout/TelaPublica';
import { Button } from '@/components/ui/button';
import { carregarSupabase } from '@/lib/carregarSupabase';
import { useAuth } from '@/hooks/useAuth';
import { ehErroDeRede, useConexao } from '@/hooks/useConexao';

// O Supabase volta do link de recuperação com `error`/`error_code` no hash ou na
// query quando o link expirou ou já foi usado; com sucesso, o supabase-js lê o
// `#access_token…&type=recovery` (detectSessionInUrl) e cria a sessão.
function linkComErro(): boolean {
  const hash = new URLSearchParams(window.location.hash.slice(1));
  const query = new URLSearchParams(window.location.search);
  return hash.has('error') || hash.has('error_code') || query.has('error') || query.has('error_code');
}

type Erros = { senha?: string; confirmar?: string };

// docs/03-FLUXO.md §2 · Redefinir senha (/redefinir-senha)
export default function RedefinirSenha() {
  const navigate = useNavigate();
  const { session, carregando } = useAuth();
  const { falhou } = useConexao();
  const [erroNoLink] = useState(linkComErro);
  const [expirado, setExpirado] = useState(false);
  const [senha, setSenha] = useState('');
  const [confirmar, setConfirmar] = useState('');
  const [erros, setErros] = useState<Erros>({});
  const [salvando, setSalvando] = useState(false);

  if (carregando && !erroNoLink) return <CarregandoRota />;

  const salvar = async () => {
    const novos: Erros = {
      senha: senha.length >= 8 ? undefined : 'A senha precisa ter pelo menos 8 caracteres.',
      confirmar: confirmar === senha ? undefined : 'As senhas não coincidem.',
    };
    setErros(novos);
    if (novos.senha || novos.confirmar) {
      document.getElementById(novos.senha ? 'senha' : 'confirmar')?.focus();
      return;
    }
    setSalvando(true);
    const supabase = await carregarSupabase().catch(() => null);
    if (!supabase) {
      setSalvando(false);
      falhou(salvar);
      return;
    }
    const { error } = await supabase.auth.updateUser({ password: senha });
    if (error) {
      setSalvando(false);
      if (ehErroDeRede(error)) falhou(salvar);
      else setExpirado(true);
      return;
    }
    await sairParaEntrar();
  };

  // A sessão de recuperação sai: a pessoa entra de novo com a senha nova. Só vai para
  // /login com o aviso depois do signOut confirmado; se falhar, fica aqui com o botão
  // em carregando (a senha já mudou) e a barra de sem conexão repete só a saída.
  const sairParaEntrar = async () => {
    const supabase = await carregarSupabase().catch(() => null);
    const falhouSaida = supabase ? (await supabase.auth.signOut({ scope: 'local' })).error : true;
    if (falhouSaida) {
      falhou(sairParaEntrar);
      return;
    }
    navigate('/login', { replace: true, state: { senhaAlterada: true } });
  };

  const aoEnviar = (e: FormEvent) => {
    e.preventDefault();
    void salvar();
  };

  if (erroNoLink || expirado || !session) {
    return (
      <TelaPublica titulo="Criar senha nova" tituloDaAba="Criar senha nova">
        <div role="alert" className="flex flex-col gap-4">
          <p className="text-body text-text">Esse link expirou. Peça um novo.</p>
          <Button asChild variant="primary" className={BOTAO_LARGO}>
            <Link to="/esqueci-senha">Pedir novo link</Link>
          </Button>
        </div>
      </TelaPublica>
    );
  }

  return (
    <TelaPublica titulo="Criar senha nova" tituloDaAba="Criar senha nova">
      <form noValidate onSubmit={aoEnviar} className="flex flex-col gap-4">
        <Campo
          id="senha"
          rotulo="Nova senha"
          icone={Lock}
          type="password"
          autoComplete="new-password"
          value={senha}
          onChange={(e) => setSenha(e.target.value)}
          erro={erros.senha}
        />
        <Campo
          id="confirmar"
          rotulo="Confirmar senha"
          icone={Lock}
          type="password"
          autoComplete="new-password"
          value={confirmar}
          onChange={(e) => setConfirmar(e.target.value)}
          erro={erros.confirmar}
        />
        <Button type="submit" variant="primary" carregando={salvando} className={BOTAO_LARGO}>
          Salvar senha
        </Button>
      </form>
    </TelaPublica>
  );
}
