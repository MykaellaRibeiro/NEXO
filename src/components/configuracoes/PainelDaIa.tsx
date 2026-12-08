import { useEffect, useRef, useState } from 'react';
import { CirclePause, CircleAlert, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { useAuth } from '@/hooks/useAuth';
import { estadoDoPainel } from '@/lib/configuracoesDaIa';
import { guardarDaEmpresa, type DaEmpresa } from '@/lib/porEmpresa';
import { cn } from '@/lib/utils';
import { fetchEstadoDaIa, pausarIa } from '@/services/api';

// docs/03-FLUXO.md §14 (D18.2a) e docs/design/v15/configuracoes: o painel do topo da tela
// de blocos. Lê `is_active` pela view; pausar pede confirmação, ligar não (igual a
// AiPauseToggle.tsx:103-110). Sem ter lido, nunca diz "atendendo" e o controle fica
// desabilitado.
// F156: `aoMudar` avisa o hub quando a IA liga ou pausa aqui (o item WhatsApp mostra "IA desligada").
export function PainelDaIa({ nomeDaIa, resumo, aoMudar }: { nomeDaIa: string; resumo: string; aoMudar?: (ativa: boolean) => void }) {
  // F180 (CX1511): o estado é da empresa de quem leu. A troca de empresa relê; a resposta atrasada
  // da anterior não entra, e o guardado de outra empresa não aparece nem por um render.
  const { tenant } = useAuth();
  const empresa = tenant?.tenantId ?? '';
  const empresaAtiva = useRef(empresa);
  empresaAtiva.current = empresa;
  const [lido, setLido] = useState<DaEmpresa<boolean | null> | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const ativa: boolean | null | undefined = lido && lido.empresa === empresa ? lido.valor : undefined;
  const [mudando, setMudando] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  const ia = nomeDaIa.trim() || 'IA';

  useEffect(() => {
    const deQuem = empresa;
    let vivo = true;
    setLido(null);
    fetchEstadoDaIa().then((r) => {
      if (!vivo) return;
      setLido((g) => guardarDaEmpresa(g, { empresa: deQuem, valor: 'error' in r ? null : r.ativa }, empresaAtiva.current));
    });
    return () => {
      vivo = false;
    };
  }, [empresa, tentativa]);

  const aplicar = async (pausar: boolean) => {
    const deQuem = empresa;
    setMudando(true);
    const r = await pausarIa(pausar);
    setMudando(false);
    setConfirmando(false);
    // Trocou de empresa no meio: a resposta é da anterior e não mexe na tela.
    if (empresaAtiva.current !== deQuem) return;
    if ('error' in r) {
      // #17 (PORT-A2, F181): 'recusada' (22023, sem_prompt ou ia_nunca_ativada) já vem
      // com a frase fixa certa (mensagemDoErroDaPausa) — nunca o texto do servidor.
      toast.error(
        r.error === 'forbidden'
          ? `Você não tem permissão para ${pausar ? 'pausar' : 'ligar'} a ${ia}.`
          : r.error === 'recusada' && r.message
            ? r.message
            : 'Não deu certo. Tente de novo; se continuar, avise a Wolf.',
      );
      return;
    }
    setLido({ empresa: deQuem, valor: !r.pausada });
    aoMudar?.(!r.pausada);
    toast.success(r.pausada ? `A ${ia} foi pausada.` : `A ${ia} voltou a atender.`);
  };

  const lendo = ativa === undefined;
  const { titulo, tom } = estadoDoPainel(ativa, nomeDaIa);
  const Icone = tom === 'pausada' ? CirclePause : tom === 'desconhecido' && !lendo ? CircleAlert : Sparkles;

  return (
    <section aria-label={`Estado da ${ia}`} aria-busy={lendo} className={cn('vidro flex flex-wrap items-center gap-4 p-5 max-md:p-4', tom === 'ativa' && 'vidro-destaque')}>
      <span
        className={cn(
          'flex size-14 shrink-0 items-center justify-center rounded-[16px] max-md:size-11',
          tom === 'ativa' ? 'bg-primary text-primary-foreground' : tom === 'pausada' ? 'bg-warning-soft text-warning' : 'bg-field text-text-muted',
        )}
      >
        <Icone className="size-6 max-md:size-5" aria-hidden="true" />
      </span>
      {/* Altura do texto reservada desde o carregamento (título + resumo: até 4 linhas no
          celular, 1 a partir de 768 px): o painel não empurra os blocos quando o estado e
          o resumo chegam (CLS da Lighthouse no celular). */}
      <div className="min-h-[86px] min-w-0 flex-1 md:min-h-[44px]">
        {lendo ? (
          <>
            <span className="block h-6 w-56 animate-pulse rounded-sm bg-surface-hover" />
            <span className="mt-1.5 block h-4 w-80 max-w-full animate-pulse rounded-sm bg-surface-hover" />
          </>
        ) : (
          <>
            <h2 className="text-h1 text-text max-md:text-h2">{titulo}</h2>
            <p className="text-small text-text-muted">
              {tom === 'ativa' ? resumo : tom === 'pausada' ? 'Não responde nenhuma conversa até você ligar de novo.' : 'O controle de pausa fica desligado até a leitura dar certo.'}
            </p>
          </>
        )}
      </div>
      {tom === 'desconhecido' && !lendo ? (
        <Button variant="secondary" size="sm" onClick={() => setTentativa((n) => n + 1)}>
          Tentar de novo
        </Button>
      ) : (
        <div className="flex items-center gap-2.5">
          <span className={cn('text-body-strong font-bold', tom === 'ativa' ? 'text-primary-text' : 'text-text-muted')} aria-hidden="true">
            {lendo ? '' : tom === 'ativa' ? 'Ativa' : 'Pausada'}
          </span>
          <Switch
            checked={ativa === true}
            disabled={lendo || mudando}
            aria-label={ativa ? `Pausar a ${ia}` : `Ligar a ${ia}`}
            onCheckedChange={(ligar) => (ligar ? void aplicar(false) : setConfirmando(true))}
          />
        </div>
      )}

      <AlertDialog open={confirmando} onOpenChange={(aberto) => !mudando && setConfirmando(aberto)}>
        <AlertDialogContent className="max-w-modal-sm">
          <AlertDialogHeader>
            <AlertDialogTitle>Pausar a {ia}?</AlertDialogTitle>
            <AlertDialogDescription>Ela para de responder todas as conversas até você ligar de novo.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={mudando}>Cancelar</AlertDialogCancel>
            <AlertDialogAction
              disabled={mudando}
              onClick={(e) => {
                e.preventDefault();
                void aplicar(true);
              }}
            >
              {mudando ? 'Pausando…' : 'Pausar'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
