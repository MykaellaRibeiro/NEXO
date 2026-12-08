import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Code2, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { CLIENTE_FALA, clienteFalaValido, MODOS_DA_IA, numeroDoCampo, type ModoDaIa } from '@/lib/configuracoesDaIa';
import { textoDoErro } from '@/lib/textoDoErro';
import { gerarPromptDeNovo, type AgentStepForm } from '@/services/api';
import { LinhaDoCartao } from './PecasDaConfiguracao';

type Falha = { tipo: 'perfil' } | { tipo: 'texto'; texto: string };

// docs/03-FLUXO.md §14 · Sua IA (D18.2a) e docs/design/v15/configuracoes-ia: "Gerar de
// novo" a partir das respostas SALVAS (o antigo não mostra o prompt: sem "Ver e editar") e
// o modo da IA, que entra na barra de salvar da página.
export function CartaoDoPrompt({
  salvo,
  nomeDaIa,
  temAlteracoesNoPerfil,
  modo,
  aoMudarModo,
  modoCarregado,
}: {
  salvo: AgentStepForm | null;
  nomeDaIa: string;
  temAlteracoesNoPerfil: boolean;
  modo: ModoDaIa;
  aoMudarModo: (m: ModoDaIa) => void;
  modoCarregado: 'carregando' | 'erro' | 'pronto';
}) {
  const [clienteFala, setClienteFala] = useState<number>(CLIENTE_FALA.padrao);
  const [confirmando, setConfirmando] = useState(false);
  const [gerando, setGerando] = useState(false);
  const [falha, setFalha] = useState<Falha | null>(null);
  const ia = nomeDaIa.trim() || 'IA';

  const gerar = async () => {
    if (!salvo) return;
    setGerando(true);
    setFalha(null);
    const r = await gerarPromptDeNovo(salvo, clienteFalaValido(clienteFala));
    setGerando(false);
    if ('error' in r) {
      if (r.error === 'invalid_input') return setFalha({ tipo: 'perfil' });
      return setFalha({ tipo: 'texto', texto: r.error === 'timeout' ? 'Demorou demais para gerar. Tente de novo.' : textoDoErro(r) });
    }
    setConfirmando(false);
    toast.success(`Instruções novas da ${ia} salvas.`);
  };

  return (
    <section aria-labelledby="cfg-prompt" className="vidro flex flex-col gap-4 p-5 max-md:p-4">
      <header className="flex items-start gap-3">
        <span className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-[13px] bg-field text-text-muted">
          <Code2 className="size-[18px]" aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h2 id="cfg-prompt" className="text-h2 text-text">
            Prompt da IA
          </h2>
          <p className="text-small text-text-muted">Montado a partir das respostas salvas desta página.</p>
        </div>
      </header>

      <LinhaDoCartao idRotulo="cfg-cliente-fala" rotulo="Quanto o cliente fala" ajuda="De cada 10 mensagens, quantas são do cliente. Vale só para esta geração.">
        <div className="flex flex-wrap items-center gap-3">
          <input
            type="number"
            inputMode="numeric"
            aria-labelledby="cfg-cliente-fala"
            min={CLIENTE_FALA.min}
            max={CLIENTE_FALA.max}
            step={1}
            value={Number.isNaN(clienteFala) ? '' : clienteFala}
            onChange={(e) => setClienteFala(numeroDoCampo(e.target.value))}
            onBlur={() => setClienteFala((n) => clienteFalaValido(n))}
            className="h-11 w-[84px] rounded-control border border-border bg-field px-3 text-center text-body-strong tabular-nums text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:text-[16px]"
          />
          <span className="text-body text-text-muted">de 10</span>
        </div>
      </LinhaDoCartao>

      <LinhaDoCartao idRotulo="cfg-gerar" rotulo="Instruções da IA" ajuda="Gere de novo depois de mudar e salvar as respostas acima.">
        <div className="flex flex-col items-start gap-2">
          <Button variant="primary" disabled={!salvo || temAlteracoesNoPerfil} onClick={() => setConfirmando(true)}>
            <Sparkles aria-hidden="true" />
            Gerar de novo
          </Button>
          {temAlteracoesNoPerfil && <p className="text-small text-text-muted">Salve ou descarte as alterações antes: a geração usa as respostas salvas.</p>}
        </div>
      </LinhaDoCartao>

      <LinhaDoCartao idRotulo="cfg-modo" rotulo="Modo da IA" ajuda="Quanto ela pensa antes de responder.">
        {modoCarregado === 'erro' ? (
          <p className="text-body text-text-muted">Não carregou o modo da IA.</p>
        ) : (
          <Select value={modo} onValueChange={(v) => aoMudarModo(v as ModoDaIa)} disabled={modoCarregado !== 'pronto'}>
            <SelectTrigger aria-labelledby="cfg-modo" className="h-10 max-w-[360px] bg-field">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {MODOS_DA_IA.map((m) => (
                <SelectItem key={m.valor} value={m.valor}>
                  {m.rotulo}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
      </LinhaDoCartao>

      <AlertDialog
        open={confirmando}
        onOpenChange={(aberto) => {
          if (gerando) return;
          setConfirmando(aberto);
          setFalha(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogTitle className="text-body-strong">
            Gerar de novo cria instruções novas para a {ia} a partir das respostas salvas e substitui as atuais.
          </AlertDialogTitle>
          <AlertDialogDescription>Quanto o cliente fala: {clienteFalaValido(clienteFala)} de 10, só nesta geração.</AlertDialogDescription>
          <div aria-live="polite" className="empty:hidden">
            {falha?.tipo === 'perfil' && (
              <p className="text-small text-danger">
                Preencha a página{' '}
                <Link to="/configuracoes/ia" onClick={() => setConfirmando(false)} className="font-bold underline underline-offset-4">
                  Sua IA
                </Link>{' '}
                antes de gerar.
              </p>
            )}
            {falha?.tipo === 'texto' && <p className="text-small text-danger">{falha.texto}</p>}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" disabled={gerando} onClick={() => setConfirmando(false)}>
              Cancelar
            </Button>
            <Button variant="primary" carregando={gerando} disabled={gerando} onClick={() => void gerar()}>
              {gerando ? 'Gerando…' : 'Gerar e substituir'}
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
