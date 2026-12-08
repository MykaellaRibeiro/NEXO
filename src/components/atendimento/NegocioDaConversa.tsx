import { useEffect, useId, useState } from 'react';
import { CalendarPlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SelectItem } from '@/components/ui/select';
import { SelectSobDemanda } from '@/components/ui/select-sob-demanda';
import { toast } from '@/lib/avisos';
import { formatBRL } from '@/lib/currency';
import { posicaoNaBarra, proximaTarefa } from '@/lib/negocioDaConversa';
import type { EtapaDoFunil } from '@/lib/pipeline';
import { cn } from '@/lib/utils';
import { lerValorEmReais, semValor } from '@/lib/valorDoDeal';
import type { NegocioDaConversa as Negocio } from '@/services/frente/atendimento';
import type { DealActivity } from '@/types';

// F155 · O negócio da conversa no painel do contato, como o painel do lead da main
// (inbox/InboxView.tsx:362-497 e ChatInterface.tsx:557-572): a barra "{etapa} · n de N etapas",
// o seletor com TODAS as etapas (Ganho e Perdido abrem o modal, como no Pipeline), o valor
// (editável para quem trabalha negócios; para os outros, só o texto) e a próxima tarefa com
// "Nova tarefa". Sem negócio aberto, nada disso aparece (como a main). Esconder é só tela:
// quem recusa é o banco (RLS, `move_deal_stage`, `close_deal`).

const TILE = 'flex flex-col gap-1.5 rounded-tile border border-divisor bg-field px-3 py-2.5';
const ROTULO = 'text-label uppercase tracking-[.04em] text-text-faint';
const paraTexto = (v: number | null) => (semValor(v) ? '' : (v as number).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

export function NegocioDaConversa({
  carga,
  negocio,
  etapas,
  tarefas,
  fuso,
  podeAgir,
  aoMudarEtapa,
  aoSalvarValor,
  aoNovaTarefa,
  tentarDeNovo,
}: {
  carga: 'carregando' | 'pronto' | 'erro';
  negocio: Negocio | null;
  etapas: EtapaDoFunil[];
  tarefas: DealActivity[];
  fuso: string | null;
  podeAgir: boolean;
  /** Devolve a frase do erro, ou null. */
  aoMudarEtapa: (stageId: string) => Promise<string | null>;
  aoSalvarValor: (valor: number | null) => Promise<{ ok: true; valor: number | null } | { ok: false; frase: string }>;
  aoNovaTarefa: (botao: HTMLElement) => void;
  tentarDeNovo: () => void;
}) {
  // O painel aparece em dois lugares (a coluna e a gaveta): ids próprios de cada um.
  const idDoValor = useId();
  if (!negocio) {
    if (carga === 'carregando') return <div className="h-[132px] animate-pulse rounded-tile bg-field" aria-hidden="true" />;
    if (carga === 'erro')
      return (
        <div className={TILE}>
          <p className="text-body text-text-muted">Não carregou o negócio.</p>
          <Button variant="secondary" size="sm" onClick={tentarDeNovo} className="self-start">
            Tentar de novo
          </Button>
        </div>
      );
    return null;
  }
  const ordem = [...etapas].sort((a, b) => a.position - b.position);
  const barra = posicaoNaBarra(ordem, negocio.stageId);
  const proxima = proximaTarefa(tarefas, fuso);

  return (
    <section aria-label="Negócio" className="flex flex-col gap-2">
      <div className={TILE}>
        <span className={ROTULO}>Etapa</span>
        {barra && (
          <>
            <div className="flex gap-1" aria-hidden="true">
              {ordem.map((e, i) => (
                <span key={e.id} className={cn('h-1 flex-1 rounded-full', i < barra.n ? 'bg-primary' : 'bg-divisor')} />
              ))}
            </div>
            <p className="flex items-baseline justify-between gap-2">
              <span className="truncate text-small font-bold text-primary-text">{barra.nome}</span>
              <span className="shrink-0 text-small tabular-nums text-text-faint">
                {barra.n} de {barra.total} etapas
              </span>
            </p>
          </>
        )}
        {podeAgir && barra && (
          <SelectSobDemanda
            value={negocio.stageId}
            rotulo={barra.nome}
            aria-label="Etapa do negócio"
            onValueChange={(stageId) => {
              if (stageId === negocio.stageId) return;
              void aoMudarEtapa(stageId).then((frase) => frase && toast.error(frase));
            }}
          >
            {ordem.map((e) => (
              <SelectItem key={e.id} value={e.id}>
                {e.title}
              </SelectItem>
            ))}
          </SelectSobDemanda>
        )}
      </div>

      <div className={TILE}>
        {podeAgir ? (
          <label htmlFor={idDoValor} className={ROTULO}>
            Valor
          </label>
        ) : (
          <span className={ROTULO}>Valor</span>
        )}
        {podeAgir ? (
          <CampoDoValor key={negocio.id} id={idDoValor} valor={negocio.value} aoSalvar={aoSalvarValor} />
        ) : (
          <span className="text-body-strong font-bold tabular-nums text-text">
            {semValor(negocio.value) ? '—' : formatBRL(negocio.value as number)}
          </span>
        )}
      </div>

      <div className={TILE}>
        <span className={ROTULO}>Próxima tarefa</span>
        {proxima ? (
          <p className="flex items-baseline justify-between gap-2">
            <span className="min-w-0 truncate text-body-strong font-bold text-text">{proxima.titulo}</span>
            <span className="shrink-0 text-small tabular-nums text-text-muted">{proxima.quando}</span>
          </p>
        ) : (
          <p className="text-body text-text-muted">Nenhuma tarefa agendada.</p>
        )}
        {podeAgir && fuso && (
          <Button variant="secondary" size="sm" onClick={(e) => aoNovaTarefa(e.currentTarget)} className="self-start">
            <CalendarPlus aria-hidden="true" />
            Nova tarefa
          </Button>
        )}
      </div>
    </section>
  );
}

/** Igual ao LeadValueField da main (lead/LeadValueField.tsx): grava ao sair do campo ou no
 *  Enter, Esc volta ao valor salvo; valor inválido fica no campo; recusa do banco vira a frase
 *  fixa e o campo volta ao valor que o banco tem. */
function CampoDoValor({ id, valor, aoSalvar }: { id: string; valor: number | null; aoSalvar: (v: number | null) => Promise<{ ok: true; valor: number | null } | { ok: false; frase: string }> }) {
  const [texto, setTexto] = useState(paraTexto(valor));
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  useEffect(() => {
    setTexto(paraTexto(valor));
    setErro(null);
  }, [valor]);

  const salvar = async () => {
    if (salvando || texto === paraTexto(valor)) return setErro(null);
    const lido = lerValorEmReais(texto);
    if ('erro' in lido) return setErro(lido.erro);
    setSalvando(true);
    const r = await aoSalvar(lido.valor);
    setSalvando(false);
    if ('frase' in r) {
      toast.error(r.frase);
      setTexto(paraTexto(valor));
      return setErro(null);
    }
    setErro(null);
    setTexto(paraTexto(r.valor));
    toast.success('Valor salvo.');
  };

  return (
    <>
      <div className="flex items-baseline gap-1.5">
        <span className="text-small font-bold text-text-muted" aria-hidden="true">
          R$
        </span>
        <input
          id={id}
          aria-invalid={erro ? true : undefined}
          aria-describedby={erro ? `${id}-erro` : undefined}
          inputMode="decimal"
          placeholder="—"
          value={texto}
          disabled={salvando}
          onChange={(e) => {
            setTexto(e.target.value);
            setErro(null);
          }}
          onBlur={() => void salvar()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') {
              setTexto(paraTexto(valor));
              setErro(null);
            }
          }}
          className="w-full min-w-0 rounded-sm bg-transparent text-body-strong font-bold tabular-nums text-text placeholder:text-text-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:text-[16px]"
        />
      </div>
      {erro && (
        <span id={`${id}-erro`} role="alert" className="text-small text-danger">
          {erro}
        </span>
      )}
    </>
  );
}
