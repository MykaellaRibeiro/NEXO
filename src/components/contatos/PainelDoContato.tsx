import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, LoaderCircle, MessageCircle, Pencil, Trash2, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { HistoricoDoNegocio } from '@/components/pipeline/HistoricoDoNegocio';
import { BadgeDaOrigem, dadosDaOrigem } from '@/components/pipeline/OrigemDoContato';
import { iniciais } from '@/lib/iniciais';
import { formatBRL } from '@/lib/currency';
import { guardarDaEmpresa, lerDaEmpresa, type DaEmpresa } from '@/lib/porEmpresa';
import { formatPhone } from '@/lib/utils';
import { diaNoFuso, lerContato, lerNegociosDoContato, type ContatoDoPainel, type NegocioDoContato } from '@/services/api';
import { EsqueletoDoPainel, TopoDoPainel } from './EsqueletoDoPainel';
import { EtiquetaDaEtapa } from './EtiquetaDaEtapa';

// docs/03-FLUXO.md §8 (D25.1): o painel da referência v15 ao lado da lista (no celular,
// a tela inteira com "Voltar"). Contato pelo id (item 12) e os negócios dele (item 13): o
// mais recente dá etapa, empresa, valor e responsável. Linha do tempo pelo
// `get_lead_timeline` (o mesmo histórico do drawer do Pipeline). "Apagar" só para owner e
// admin; "Editar" para quem grava contato (não o visualizador). Quem tranca é o banco.

type Estado = { st: 'carregando' } | { st: 'erro' } | { st: 'sumiu' } | { st: 'pronto'; contato: ContatoDoPainel; negocios: NegocioDoContato[] };

const ROTULO_DA_PLATAFORMA: Record<string, string> = { meta: 'Anúncio', facebook: 'Anúncio', instagram: 'Anúncio', google: 'Anúncio do Google' };

/** "Chegou por": a campanha (link ou anúncio do negócio), senão a origem. */
function chegouPor(contato: ContatoDoPainel, n: NegocioDoContato | undefined): string {
  if (contato.campanha) return contato.campanha;
  if (n?.campanha) return `${(n.plataforma && ROTULO_DA_PLATAFORMA[n.plataforma]) || 'Anúncio'} ${n.campanha}`;
  return contato.origem ? dadosDaOrigem(contato.origem).rotulo : '—';
}

function Linha({ rotulo, valor }: { rotulo: string; valor: string }) {
  return (
    <div className="flex justify-between gap-2.5 border-t border-divisor py-[9px] text-body">
      <dt className="text-text-muted">{rotulo}</dt>
      <dd className="min-w-0 truncate text-right font-bold text-text">{valor}</dd>
    </div>
  );
}

export function PainelDoContato({
  empresa,
  contactId,
  etapas,
  fuso,
  podeEditar,
  podeApagar,
  aoFechar,
  aoAbrirConversa,
  aoEditar,
  aoApagar,
  versao,
  carregandoEditar = false,
  carregandoApagar = false,
}: {
  /** A empresa ativa: entra na chave da leitura (CX1112-D26 P0). */
  empresa: string;
  contactId: string;
  etapas: ReadonlyMap<string, string>;
  /** Sem o fuso da empresa (null), nada de data: "Criado em" fica "—" e a linha do tempo não aparece. */
  fuso: string | null;
  podeEditar: boolean;
  podeApagar: boolean;
  aoFechar: () => void;
  aoAbrirConversa: (id: string) => void;
  aoEditar: (c: ContatoDoPainel) => void;
  aoApagar: (c: ContatoDoPainel) => void;
  /** Muda quando o contato foi editado: relê. */
  versao: number;
  /** O modal está baixando (chunk sob demanda): o botão mostra o carregando. */
  carregandoEditar?: boolean;
  carregandoApagar?: boolean;
}) {
  // CX1112-D26 P0: o estado é marcado com empresa + contato. Na troca de empresa (ou de
  // contato), o que é da chave anterior vira "carregando" no mesmo render, e a resposta
  // em voo da anterior é descartada (mesma ideia do `leituraAindaVale` da D23.1c).
  const chave = `${empresa}:${contactId}`;
  const ativa = useRef(chave);
  ativa.current = chave;
  const [guardado, setGuardado] = useState<DaEmpresa<Estado> | null>(null);
  const estado = lerDaEmpresa<Estado>(guardado, chave, { st: 'carregando' });
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    const deQuem = chave;
    let vivo = true;
    const guardar = (valor: Estado) => vivo && setGuardado((g) => guardarDaEmpresa(g, { empresa: deQuem, valor }, ativa.current));
    setGuardado({ empresa: deQuem, valor: { st: 'carregando' } });
    Promise.all([lerContato(contactId), lerNegociosDoContato(contactId)]).then(([c, n]) => {
      if (!c.ok || !n.ok) return guardar({ st: 'erro' });
      if (!c.contato) return guardar({ st: 'sumiu' });
      guardar({ st: 'pronto', contato: c.contato, negocios: n.negocios });
    });
    return () => {
      vivo = false;
    };
  }, [chave, contactId, tentativa, versao]);

  const fechar = (
    <button type="button" onClick={aoFechar} className="flex items-center gap-1.5 self-start rounded-control text-body font-bold text-primary-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text md:hidden [@media(pointer:coarse)]:min-h-touch">
      <ArrowLeft className="size-4" aria-hidden="true" />
      Voltar
    </button>
  );

  if (estado.st === 'carregando') return <EsqueletoDoPainel aoFechar={aoFechar} />;
  if (estado.st !== 'pronto')
    return (
      <div className="flex flex-col gap-3.5">
        <TopoDoPainel aoFechar={aoFechar} />
        {estado.st === 'sumiu' ? (
          <div role="status" className="flex flex-col items-start gap-2">
            <p className="text-body text-text">Este contato não existe ou foi apagado.</p>
            <Button type="button" size="sm" variant="secondary" onClick={aoFechar}>
              Voltar
            </Button>
          </div>
        ) : (
          <div role="alert" className="flex flex-col items-start gap-2">
            <p className="text-body text-text-muted">Não carregou o contato.</p>
            <Button type="button" size="sm" variant="secondary" onClick={() => setTentativa((t) => t + 1)}>
              Tentar de novo
            </Button>
          </div>
        )}
      </div>
    );

  const { contato, negocios } = estado;
  const atual = negocios[0];
  const dia = fuso ? diaNoFuso(fuso, new Date(contato.criadoEm)) : null;

  return (
    <div className="flex flex-col gap-3.5">
      {fechar}
      <div className="flex items-start gap-3">
        <span aria-hidden="true" className="flex size-12 shrink-0 items-center justify-center rounded-full bg-primary-soft text-[15px] font-bold text-primary-text">
          {iniciais(contato.nome)}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-bold text-text">{contato.nome}</h2>
          {contato.telefone && <p className="text-small tabular-nums text-text-muted">{formatPhone(contato.telefone)}</p>}
          {contato.email && <p className="truncate text-small text-text-muted">{contato.email}</p>}
        </div>
        <button type="button" aria-label="Fechar" onClick={aoFechar} className="flex size-[30px] shrink-0 items-center justify-center rounded-control text-text-muted hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:hidden">
          <X className="size-[15px]" aria-hidden="true" />
        </button>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {contato.origem && <BadgeDaOrigem origem={contato.origem} />}
        <EtiquetaDaEtapa nome={atual?.etapaNome ?? null} tipo={atual?.etapaTipo ?? null} />
      </div>
      <dl>
        <Linha rotulo="Empresa" valor={atual?.empresa ?? '—'} />
        <Linha rotulo="Valor" valor={atual?.valor ? formatBRL(atual.valor, 0) : '—'} />
        <Linha rotulo="Responsável" valor={atual?.responsavel ?? 'Sem responsável'} />
        <Linha rotulo="Chegou por" valor={chegouPor(contato, atual)} />
        <Linha rotulo="Criado em" valor={dia ? `${dia.slice(8, 10)}/${dia.slice(5, 7)}/${dia.slice(0, 4)}` : '—'} />
      </dl>
      {fuso && <HistoricoDoNegocio key={chave} contactId={contato.id} etapas={etapas} fuso={fuso} titulo="Linha do tempo" />}
      <Button type="button" variant="primary" onClick={() => aoAbrirConversa(contato.id)}>
        <MessageCircle aria-hidden="true" />
        Abrir conversa
      </Button>
      {podeEditar && (
        <Button type="button" variant="secondary" carregando={carregandoEditar} onClick={() => aoEditar(contato)}>
          {!carregandoEditar && <Pencil aria-hidden="true" />}
          Editar
        </Button>
      )}
      {podeApagar && (
        <button
          type="button"
          onClick={() => aoApagar(contato)}
          disabled={carregandoApagar}
          aria-busy={carregandoApagar || undefined}
          className="inline-flex h-[34px] items-center justify-center gap-1.5 rounded-control text-body font-bold text-danger transition-colors duration-150 ease-out hover:bg-danger-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger [@media(pointer:coarse)]:min-h-touch"
        >
          {carregandoApagar ? <LoaderCircle className="size-[15px] animate-spin" aria-hidden="true" /> : <Trash2 className="size-[15px]" aria-hidden="true" />}
          Apagar contato
        </button>
      )}
    </div>
  );
}
