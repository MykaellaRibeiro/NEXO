import { useEffect, useId, useRef, useState } from 'react';
import { Search, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useAuth } from '@/hooks/useAuth';
import { ROTULO_DO_TIPO, TIPOS_DE_CRIAR, type TipoDaAtividade } from '@/lib/atividades';
import { cn } from '@/lib/utils';
import { diaNoFuso, instanteNoFuso } from '@/services/api';
import { buscarNegocios, criarAtividade, type NegocioDaBusca } from '@/services/frente/atividades';
import { lerRoteamento } from '@/services/frente/equipe';
import { CAMPO_DA_ATIVIDADE, devolverFoco } from './ModalReagendar';

const SEG = 'h-[30px] flex-1 rounded-[9px] px-3 text-body text-text-muted transition-colors duration-150 ease-out hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:h-touch';
const SEG_LIGADO = 'bg-primary-soft font-bold text-primary-text';
const ESPERA_DA_BUSCA_MS = 300;

/** O negócio já escolhido (no painel do negócio do Pipeline, F49). */
export interface NegocioFixo {
  id: string;
  titulo: string;
}

// "Nova atividade" (S2) — componente reaproveitável: as Atividades abrem pelo "Nova
// atividade" e pelo "Agendar"; o painel do negócio do Pipeline (F49, front/D04) abre com o
// negócio já escolhido (`negocio`). É o `createDealActivity` do drawer do negócio da
// origin/main (Kanban.tsx:559-597): título, descrição, dia e hora obrigatórios no fuso da
// empresa, autor = o `team_members.id` de quem cria (sai da equipe pelo `user_id`; sem ele,
// sem autor). A main grava sempre "Ligação"; aqui o tipo se escolhe entre os da tabela
// que têm data (Nota não tem). Sem negócio fixo, a busca é a do quadro do Pipeline
// (`buscarNegocios`, com a visibilidade de quem busca). Quem tranca é a RLS.
export function CriarAtividade({
  aberto,
  fuso,
  negocio,
  voltarPara,
  aoFechar,
  aoCriar,
}: {
  aberto: boolean;
  fuso: string;
  negocio?: NegocioFixo;
  voltarPara: HTMLElement | null;
  aoFechar: () => void;
  aoCriar: () => void;
}) {
  const { session } = useAuth();
  const eu = session?.user.id ?? null;
  const [escolhido, setEscolhido] = useState<NegocioDaBusca | NegocioFixo | null>(null);
  const [tipo, setTipo] = useState<TipoDaAtividade>('call');
  const [titulo, setTitulo] = useState('');
  const [descricao, setDescricao] = useState('');
  const [dia, setDia] = useState('');
  const [hora, setHora] = useState('09:00');
  const [erro, setErro] = useState<string | null>(null);
  const [criando, setCriando] = useState(false);
  const [autorId, setAutorId] = useState<string | null>(null);

  useEffect(() => {
    if (!aberto) return;
    setEscolhido(negocio ?? null);
    setTipo('call');
    setTitulo('');
    setDescricao('');
    setDia(diaNoFuso(fuso));
    setHora('09:00');
    setErro(null);
    setAutorId(null);
    let vivo = true;
    void lerRoteamento().then((r) => vivo && 'linhas' in r && setAutorId(r.linhas.find((l) => l.userId === eu)?.id ?? null));
    return () => {
      vivo = false;
    };
  }, [aberto, negocio, fuso, eu]);

  const criar = async () => {
    if (!escolhido) return setErro('Escolha o negócio.');
    if (!titulo.trim()) return setErro('Digite o título.');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dia) || !/^\d{2}:\d{2}$/.test(hora)) return setErro('Escolha o dia e o horário.');
    setCriando(true);
    setErro(null);
    const r = await criarAtividade({ negocioId: escolhido.id, tipo, titulo, descricao: descricao.trim() || null, quando: instanteNoFuso(dia, hora, fuso), autorId });
    setCriando(false);
    if ('error' in r) return setErro(r.error === 'forbidden' ? 'Você não tem permissão para criar atividade neste negócio.' : 'Não deu para criar a atividade. Tente de novo.');
    toast.success('Atividade criada');
    aoFechar();
    aoCriar();
  };

  return (
    <Dialog open={aberto} onOpenChange={(a) => !a && !criando && aoFechar()}>
      <DialogContent className="flex max-h-[90dvh] w-[calc(100%-32px)] sm:max-w-modal-md flex-col" onCloseAutoFocus={devolverFoco(voltarPara)}>
        <DialogTitle>Nova atividade</DialogTitle>
        <DialogDescription>Uma ligação, um e-mail, uma reunião ou uma tarefa com data, num negócio.</DialogDescription>
        <form
          className="-mx-1 flex min-h-0 flex-col gap-3 overflow-y-auto px-1 pb-1"
          onSubmit={(e) => {
            e.preventDefault();
            void criar();
          }}
        >
          {negocio ? (
            <p className="text-body text-text-muted">
              Negócio: <span className="font-bold text-text">{negocio.titulo}</span>
            </p>
          ) : (
            <EscolherNegocio aberto={aberto} escolhido={escolhido as NegocioDaBusca | null} aoEscolher={setEscolhido} />
          )}
          <div role="group" aria-label="Tipo" className="vidro-controle flex gap-0.5 p-[3px]">
            {TIPOS_DE_CRIAR.map((t) => (
              <button key={t} type="button" aria-pressed={tipo === t} onClick={() => setTipo(t)} className={cn(SEG, tipo === t && SEG_LIGADO)}>
                {ROTULO_DO_TIPO[t]}
              </button>
            ))}
          </div>
          <label className="flex flex-col gap-1 text-label text-text-muted">
            Título
            <input value={titulo} onChange={(e) => setTitulo(e.target.value)} placeholder="Ex.: Ligar pra apresentar a proposta" className={CAMPO_DA_ATIVIDADE} />
          </label>
          <div className="grid grid-cols-[1fr_auto] gap-3">
            <label className="flex flex-col gap-1 text-label text-text-muted">
              Dia
              <input type="date" value={dia} onChange={(e) => setDia(e.target.value)} className={CAMPO_DA_ATIVIDADE} />
            </label>
            <label className="flex flex-col gap-1 text-label text-text-muted">
              Horário
              <input type="time" value={hora} onChange={(e) => setHora(e.target.value)} className={`${CAMPO_DA_ATIVIDADE} w-[120px]`} />
            </label>
          </div>
          <label className="flex flex-col gap-1 text-label text-text-muted">
            Descrição (opcional)
            <textarea
              value={descricao}
              onChange={(e) => setDescricao(e.target.value)}
              rows={3}
              className="w-full resize-none rounded-control border border-border bg-field px-3 py-2 text-body text-text placeholder:text-text-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:text-[16px]"
            />
          </label>
          <div aria-live="polite" className="empty:hidden">
            {erro && <p className="text-small text-danger">{erro}</p>}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="secondary" disabled={criando} onClick={aoFechar}>
              Cancelar
            </Button>
            <Button type="submit" variant="primary" carregando={criando}>
              {criando ? 'Criando…' : 'Criar atividade'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** A busca de negócios (combobox): espera 300 ms depois de digitar; resposta de uma busca
 *  antiga não entra. Termo vazio: os mais recentes de cada etapa. */
function EscolherNegocio({ aberto, escolhido, aoEscolher }: { aberto: boolean; escolhido: NegocioDaBusca | null; aoEscolher: (n: NegocioDaBusca | null) => void }) {
  const [termo, setTermo] = useState('');
  const [lista, setLista] = useState<{ st: 'carregando' } | { st: 'erro' } | { st: 'pronto'; negocios: NegocioDaBusca[] }>({ st: 'carregando' });
  const [ativo, setAtivo] = useState(0);
  const [tentativa, setTentativa] = useState(0);
  const pedido = useRef(0);
  const campo = useRef<HTMLInputElement>(null);
  const idDaLista = useId();

  useEffect(() => {
    if (!aberto || escolhido) return;
    const meu = ++pedido.current;
    setLista({ st: 'carregando' });
    const t = setTimeout(() => {
      void buscarNegocios(termo).then((r) => {
        if (meu !== pedido.current) return;
        setLista('error' in r ? { st: 'erro' } : { st: 'pronto', negocios: r.negocios });
        setAtivo(0);
      });
    }, ESPERA_DA_BUSCA_MS);
    return () => clearTimeout(t);
  }, [aberto, escolhido, termo, tentativa]);

  useEffect(() => {
    if (aberto) setTermo('');
  }, [aberto]);

  if (escolhido)
    return (
      <div className="flex items-center gap-2 rounded-control border border-border bg-field px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-body-strong text-text">{escolhido.titulo}</p>
          <p className="truncate text-small text-text-muted">{[escolhido.contato, escolhido.etapa].filter(Boolean).join(' · ')}</p>
        </div>
        <button
          type="button"
          onClick={() => {
            aoEscolher(null);
            requestAnimationFrame(() => campo.current?.focus());
          }}
          aria-label={`Trocar o negócio (${escolhido.titulo})`}
          className="flex size-[28px] shrink-0 items-center justify-center rounded-control text-text-muted hover:bg-surface-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:min-h-touch [@media(pointer:coarse)]:min-w-touch"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
    );

  const negocios = lista.st === 'pronto' ? lista.negocios : [];
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={`${idDaLista}-campo`} className="text-label text-text-muted">
        Negócio
      </label>
      <div className="flex h-11 items-center gap-2 rounded-control border border-border bg-field px-3 focus-within:ring-2 focus-within:ring-primary-text">
        <Search className="size-4 shrink-0 text-text-faint" aria-hidden="true" />
        <input
          id={`${idDaLista}-campo`}
          ref={campo}
          role="combobox"
          aria-expanded="true"
          aria-controls={idDaLista}
          aria-autocomplete="list"
          aria-activedescendant={negocios[ativo] ? `${idDaLista}-${negocios[ativo].id}` : undefined}
          value={termo}
          onChange={(e) => setTermo(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && negocios.length) {
              e.preventDefault();
              setAtivo((i) => Math.min(negocios.length - 1, i + 1));
            } else if (e.key === 'ArrowUp' && negocios.length) {
              e.preventDefault();
              setAtivo((i) => Math.max(0, i - 1));
            } else if (e.key === 'Enter' && negocios[ativo]) {
              e.preventDefault();
              aoEscolher(negocios[ativo]);
            }
          }}
          placeholder="Buscar pelo contato ou pelo negócio"
          className="min-w-0 flex-1 bg-transparent text-body text-text outline-none placeholder:text-text-faint max-md:text-[16px]"
        />
      </div>
      <div aria-live="polite" className="sr-only">
        {lista.st === 'pronto' ? (negocios.length ? `${negocios.length} negócios` : 'Nenhum negócio encontrado') : ''}
      </div>
      {lista.st === 'carregando' ? (
        <div aria-busy="true" aria-label="Buscando negócios" className="h-[120px] animate-pulse rounded-control bg-field" />
      ) : lista.st === 'erro' ? (
        <div role="alert" className="flex items-center gap-2 py-1">
          <p className="flex-1 text-small text-text-muted">Não carregou os negócios.</p>
          <Button type="button" size="sm" variant="secondary" onClick={() => setTentativa((n) => n + 1)}>
            Tentar de novo
          </Button>
        </div>
      ) : negocios.length === 0 ? (
        <p className="py-2 text-small text-text-muted">{termo.trim() ? `Nenhum negócio com "${termo.trim()}".` : 'Nenhum negócio na empresa ainda.'}</p>
      ) : (
        <ul id={idDaLista} role="listbox" aria-label="Negócios" className="flex max-h-[200px] flex-col overflow-y-auto rounded-control border border-border p-1">
          {negocios.map((n, i) => (
            <li
              key={n.id}
              id={`${idDaLista}-${n.id}`}
              role="option"
              aria-selected={i === ativo}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => aoEscolher(n)}
              onMouseEnter={() => setAtivo(i)}
              className={cn('cursor-pointer rounded-control px-2.5 py-2', i === ativo && 'bg-surface-hover')}
            >
              <p className="truncate text-body text-text">{n.titulo}</p>
              <p className="truncate text-small text-text-muted">{[n.contato, n.etapa].filter(Boolean).join(' · ')}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
