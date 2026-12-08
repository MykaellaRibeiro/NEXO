import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { problemaDasCredenciais, type CredenciaisDaApiOficial } from '@/lib/apiOficialNaTela';
import { api } from '@/services/api';

const VAZIO: CredenciaisDaApiOficial = { appId: '', appSecret: '', phoneNumberId: '', wabaId: '', accessToken: '' };
const CAMPOS: { campo: keyof CredenciaisDaApiOficial; rotulo: string; segredo?: boolean; dica?: string }[] = [
  { campo: 'appId', rotulo: 'ID do app (App ID)' },
  { campo: 'appSecret', rotulo: 'Chave secreta do app (App Secret)', segredo: true },
  { campo: 'phoneNumberId', rotulo: 'ID do número de telefone (Phone number ID)' },
  { campo: 'wabaId', rotulo: 'ID da conta do WhatsApp Business (WABA ID)' },
  { campo: 'accessToken', rotulo: 'Token de acesso', segredo: true, dica: 'Token de usuário de sistema, que não expira.' },
];

// D18.3b · F101 · "Usar a API oficial da Meta" (owner/admin), igual a
// settings/ApiOficialSetup.tsx da origin/main: as 5 informações vão para a Edge
// `whatsapp-cloud-setup` (`api.configurarApiOficial` da main), que confere na Meta e grava.
// Segredo é campo de senha, sem autocompletar, e some da tela depois do envio; nada volta
// do servidor. O endereço do webhook e o verify token aparecem UMA vez (o token só vem
// nesta resposta), com "Copiar"; "Pronto" os apaga da tela. Quem tranca é a Edge. A página
// remonta este componente na troca de empresa (nada do formulário fica).
export function ApiOficialDaMeta({ aoConcluir }: { aoConcluir: () => void }) {
  const [aberto, setAberto] = useState(false);
  const [campos, setCampos] = useState<CredenciaisDaApiOficial>(VAZIO);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [resultado, setResultado] = useState<{ webhookUrl: string; verifyToken: string } | null>(null);
  const [copiado, setCopiado] = useState<'url' | 'token' | null>(null);

  const enviar = async () => {
    const problema = problemaDasCredenciais(campos);
    if (problema) return setErro(problema);
    setErro(null);
    setEnviando(true);
    const r = await api.configurarApiOficial(campos);
    setEnviando(false);
    if ('mensagem' in r) return setErro(r.mensagem);
    setCampos(VAZIO);
    setResultado({ webhookUrl: r.webhookUrl, verifyToken: r.verifyToken });
  };

  const copiar = async (qual: 'url' | 'token', texto: string) => {
    try {
      await navigator.clipboard.writeText(texto);
      setCopiado(qual);
      window.setTimeout(() => setCopiado(null), 2000);
    } catch {
      /* sem permissão: o texto está no campo */
    }
  };

  if (resultado) {
    return (
      <div className="flex flex-col gap-3 rounded-tile border border-divisor bg-field p-4">
        <p role="status" className="text-body-strong text-text">
          API oficial configurada. Agora, no app da Meta:
        </p>
        <ol className="list-decimal pl-5 text-small text-text-muted">
          <li>WhatsApp → Configuração → Webhook → Editar.</li>
          <li>Cole o endereço e o verify token abaixo e clique em "Verificar e salvar".</li>
          <li>Em "Campos do webhook", assine messages.</li>
        </ol>
        {[
          { qual: 'url' as const, rotulo: 'Endereço do webhook', valor: resultado.webhookUrl },
          { qual: 'token' as const, rotulo: 'Verify token', valor: resultado.verifyToken },
        ].map((x) => (
          <div key={x.qual} className="flex flex-col gap-1.5">
            <span className="text-label text-text-muted">{x.rotulo}</span>
            <div className="flex gap-2">
              <Input readOnly value={x.valor} aria-label={x.rotulo} autoComplete="off" spellCheck={false} className="h-10 bg-surface font-mono text-small" />
              <Button type="button" variant="secondary" onClick={() => void copiar(x.qual, x.valor)}>
                {copiado === x.qual ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                {copiado === x.qual ? 'Copiado' : 'Copiar'}
              </Button>
            </div>
          </div>
        ))}
        <p className="text-small text-warning">
          O verify token aparece só agora: copie antes de sair. Se este app da Meta for o mesmo do ManyChat, trocar o webhook tira o ManyChat do ar; confira antes.
        </p>
        <div>
          <Button
            type="button"
            variant="primary"
            onClick={() => {
              setResultado(null);
              setAberto(false);
              aoConcluir();
            }}
          >
            Pronto, já colei no app da Meta
          </Button>
        </div>
      </div>
    );
  }

  if (!aberto) {
    return (
      <div>
        <Button type="button" variant="secondary" onClick={() => setAberto(true)}>
          Usar a API oficial da Meta
        </Button>
      </div>
    );
  }

  return (
    <form
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault();
        void enviar();
      }}
      className="flex flex-col gap-3 rounded-tile border border-divisor bg-field p-4"
    >
      <p className="text-small text-text-muted">As 5 informações estão no app da Meta (developers.facebook.com → seu app → WhatsApp). Os segredos não aparecem de novo depois de enviados.</p>
      {CAMPOS.map((c) => (
        <label key={c.campo} className="flex flex-col gap-1.5">
          <span className="text-label text-text-muted">{c.rotulo}</span>
          <Input
            type={c.segredo ? 'password' : 'text'}
            autoComplete="off"
            spellCheck={false}
            value={campos[c.campo]}
            onChange={(e) => setCampos((atual) => ({ ...atual, [c.campo]: e.target.value }))}
            className="h-10 bg-surface max-md:text-[16px]"
          />
          {c.dica && <span className="text-small text-text-faint">{c.dica}</span>}
        </label>
      ))}
      {erro && (
        <p role="alert" className="text-small text-danger">
          {erro}
        </p>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button
          type="button"
          variant="ghost"
          disabled={enviando}
          onClick={() => {
            setAberto(false);
            setCampos(VAZIO);
            setErro(null);
          }}
        >
          Cancelar
        </Button>
        <Button type="submit" variant="primary" carregando={enviando} disabled={enviando}>
          {enviando ? 'Conferindo na Meta…' : 'Conectar pela API oficial'}
        </Button>
      </div>
    </form>
  );
}
