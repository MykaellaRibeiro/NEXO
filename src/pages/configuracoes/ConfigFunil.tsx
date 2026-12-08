import { useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from 'react';
import { ArrowDown, ArrowUp, GripVertical, Pencil, Plus, Sparkles, Trash2, Workflow } from 'lucide-react';
import { CabecalhoInterno, CargaDaPagina, CartaoDaConfiguracao } from '@/components/configuracoes/PecasDaConfiguracao';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useAuth } from '@/hooks/useAuth';
import { useAlteracaoNaoSalva } from '@/hooks/useNaoSalvo';
import { toast } from '@/lib/avisos';
import { corDaEtapa, type CorDaEtapa } from '@/lib/corDaEtapa';
import { cn } from '@/lib/utils';
import { api } from '@/services/api';
import { contarNegociosDaEtapa, gravarIaDaEtapa, lerEtapasDoFunil, type EtapaDaConfiguracao } from '@/services/frente/funil';

// docs/03-FLUXO.md §14 · Configurações › Vendas › Etapas do funil (/configuracoes/funil). F154:
// paridade com o "Configurar Pipeline" da origin/main (PipelineSettingsModal.tsx). Dono e admin
// renomeiam, mudam a cor e a ordem (policy de UPDATE de `pipeline_stages`); criar, apagar e o
// que a IA faz em cada etapa (mover, atender, critério) são só da equipe Wolf (policies de
// INSERT e DELETE, a trava `pipeline_stages_protege_sistema` e a RPC `update_stage_ai_criteria`
// conferem `is_platform_admin()`). Esconder aqui é só a tela: quem recusa é o banco.

const NAO_DEU_CERTO = 'Não deu certo. Tente de novo; se continuar, avise a Wolf.';
const SEM_PERMISSAO = 'Você não tem permissão para mudar esta etapa.';
const SEM_CRITERIO = 'Descreva quando a IA move um negócio para esta etapa.';
/** F200: a ordem são N gravações sem transação (igual à main); falhou uma, a tela relê. */
const ORDEM_FALHOU = 'Não deu para salvar a ordem inteira. A lista mostra a ordem que ficou salva.';

/** As 6 cores do DESIGN (§8, tokens `--stage-*`), gravadas como a main grava (classe do
 *  Tailwind antigo em `pipeline_stages.color`), para o front antigo continuar pintando igual. */
const CORES: { cor: CorDaEtapa; valor: string; rotulo: string }[] = [
  { cor: 'roxo', valor: 'border-violet-500', rotulo: 'Roxo' },
  { cor: 'azul', valor: 'border-blue-500', rotulo: 'Azul' },
  { cor: 'verde', valor: 'border-emerald-500', rotulo: 'Verde' },
  { cor: 'ambar', valor: 'border-yellow-500', rotulo: 'Âmbar' },
  { cor: 'vermelho', valor: 'border-red-500', rotulo: 'Vermelho' },
  { cor: 'neutro', valor: 'border-slate-500', rotulo: 'Cinza' },
];

const ROTULO_DO_SISTEMA: Record<string, string> = { won: 'Ganho', lost: 'Perdido' };

interface Rascunho {
  titulo: string;
  /** Classe gravada; só vai ao banco se mudou (cor fora das 6 continua a mesma). */
  cor: string;
  isAiManaged: boolean;
  iaAtende: boolean;
  criterio: string;
}
const doBanco = (e: EtapaDaConfiguracao): Rascunho => ({ titulo: e.title, cor: e.color, isAiManaged: e.isAiManaged, iaAtende: e.iaAtende, criterio: e.criterio ?? '' });
const NOVA: Rascunho = { titulo: '', cor: 'border-violet-500', isAiManaged: false, iaAtende: true, criterio: '' };
const igual = (a: Rascunho, b: Rascunho) => a.titulo === b.titulo && a.cor === b.cor && a.isAiManaged === b.isAiManaged && a.iaAtende === b.iaAtende && a.criterio.trim() === b.criterio.trim();
const iaMudou = (a: Rascunho, b: Rascunho) => a.isAiManaged !== b.isAiManaged || a.iaAtende !== b.iaAtende || a.criterio.trim() !== b.criterio.trim();
const ehPermissao = (e: unknown) => !!e && typeof e === 'object' && 'code' in e && String((e as { code?: unknown }).code) === '42501';

function Ponto({ cor, className }: { cor: string; className?: string }) {
  return <span className={cn('h-2.5 w-2.5 shrink-0 rounded-full', className)} style={{ background: `var(--stage-${corDaEtapa(cor)})` }} aria-hidden="true" />;
}

/** Os campos de uma etapa (editar e criar). O que a IA faz só aparece para a equipe Wolf;
 *  para os outros, o resumo fica na linha da etapa. */
function CamposDaEtapa({ id, r, mudar, ehWolf, nomeTravado }: { id: string; r: Rascunho; mudar: (r: Rascunho) => void; ehWolf: boolean; nomeTravado: boolean }) {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${id}-nome`} className="text-body-strong text-text">
          Nome
        </label>
        <Input id={`${id}-nome`} value={r.titulo} maxLength={60} disabled={nomeTravado} onChange={(e) => mudar({ ...r, titulo: e.target.value })} aria-describedby={nomeTravado ? `${id}-nome-ajuda` : undefined} />
        {nomeTravado && (
          <p id={`${id}-nome-ajuda`} className="text-small text-text-faint">
            O nome de Ganho e Perdido é definido pela Wolf.
          </p>
        )}
      </div>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1.5 text-body-strong text-text">Cor</legend>
        <div role="radiogroup" aria-label="Cor da etapa" className="flex flex-wrap gap-2">
          {CORES.map((c) => {
            const marcada = corDaEtapa(r.cor) === c.cor;
            return (
              <button
                key={c.cor}
                type="button"
                role="radio"
                aria-checked={marcada}
                onClick={() => !marcada && mudar({ ...r, cor: c.valor })}
                className={cn(
                  'flex h-8 items-center gap-1.5 rounded-control border px-2.5 text-small text-text transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:min-h-touch',
                  marcada ? 'border-primary-text bg-primary-soft font-bold' : 'border-border hover:bg-surface-hover',
                )}
              >
                <Ponto cor={c.valor} />
                {c.rotulo}
              </button>
            );
          })}
        </div>
      </fieldset>
      {ehWolf && (
        <div className="flex flex-col gap-3 rounded-tile border border-divisor p-3">
          <p className="flex items-center gap-1.5 text-small font-bold text-text-muted">
            <Sparkles className="size-3.5" aria-hidden="true" />
            O que a IA faz nesta etapa (só a equipe Wolf)
          </p>
          <div className="flex items-center justify-between gap-3">
            <label htmlFor={`${id}-move`} className="text-body text-text">
              A IA pode mover negócios para esta etapa
            </label>
            <Switch id={`${id}-move`} checked={r.isAiManaged} onCheckedChange={(v) => mudar({ ...r, isAiManaged: v, iaAtende: v ? true : r.iaAtende })} />
          </div>
          <div className="flex items-center justify-between gap-3">
            <div>
              <label htmlFor={`${id}-atende`} className="text-body text-text">
                A IA atende nesta etapa
              </label>
              {r.isAiManaged && <p className="text-small text-text-faint">Obrigatório enquanto a IA puder mover negócios para cá.</p>}
            </div>
            <Switch id={`${id}-atende`} checked={r.isAiManaged || r.iaAtende} disabled={r.isAiManaged} onCheckedChange={(v) => mudar({ ...r, iaAtende: v })} />
          </div>
          {r.isAiManaged && (
            <div className="flex flex-col gap-1.5">
              <label htmlFor={`${id}-criterio`} className="text-body-strong text-text">
                Quando a IA move um negócio para cá <span className="text-danger">*</span>
              </label>
              <Textarea id={`${id}-criterio`} rows={3} value={r.criterio} onChange={(e) => mudar({ ...r, criterio: e.target.value })} placeholder="Ex.: o cliente pediu proposta ou perguntou condições de pagamento." />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Funil({ tenantId }: { tenantId: string }) {
  const [etapas, setEtapas] = useState<EtapaDaConfiguracao[] | null>(null);
  const [erroDeCarga, setErroDeCarga] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const [ehWolf, setEhWolf] = useState(false);
  const [editando, setEditando] = useState<{ id: string; r: Rascunho } | null>(null);
  const [nova, setNova] = useState<Rascunho>(NOVA);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [ordenando, setOrdenando] = useState(false);
  const [apagando, setApagando] = useState<{ etapa: EtapaDaConfiguracao; total: number | null | 'erro'; destino: string } | null>(null);
  const arrastado = useRef<number | null>(null);

  useEffect(() => {
    let vivo = true;
    setErroDeCarga(false);
    void lerEtapasDoFunil(tenantId).then((r) => {
      if (!vivo) return;
      if (r.ok) setEtapas(r.etapas);
      else setErroDeCarga(true);
    });
    void api.isPlatformAdmin().then((sim) => vivo && setEhWolf(sim));
    return () => {
      vivo = false;
    };
  }, [tenantId, tentativa]);

  const reler = async () => {
    const r = await lerEtapasDoFunil(tenantId);
    if (r.ok) setEtapas(r.etapas);
  };

  const original = editando && etapas?.find((e) => e.id === editando.id);
  const edicaoSuja = !!editando && !!original && !igual(editando.r, doBanco(original));
  const sujo = edicaoSuja || nova.titulo.trim() !== '' || nova.criterio.trim() !== '';
  useAlteracaoNaoSalva(sujo, () => {
    setEditando(null);
    setNova(NOVA);
    setErro(null);
  });

  // --- Ordem: um update por etapa, igual à main (F200: sem transação) ---
  const salvarOrdem = async (lista: EtapaDaConfiguracao[]) => {
    setOrdenando(true);
    try {
      await api.reorderPipelineStages(lista.map((e) => e.id));
    } catch {
      toast.error(ORDEM_FALHOU);
      await reler();
    }
    setOrdenando(false);
  };
  const mover = (i: number, lado: -1 | 1) => {
    if (!etapas) return;
    const j = i + lado;
    if (j < 0 || j >= etapas.length) return;
    const lista = [...etapas];
    [lista[i], lista[j]] = [lista[j], lista[i]];
    setEtapas(lista);
    void salvarOrdem(lista);
  };
  const aoArrastarSobre = (e: DragEvent, i: number) => {
    const de = arrastado.current;
    if (de === null || !etapas) return;
    e.preventDefault();
    if (de === i) return;
    const lista = [...etapas];
    const [item] = lista.splice(de, 1);
    lista.splice(i, 0, item);
    arrastado.current = i;
    setEtapas(lista);
  };
  const aoSoltarArrasto = () => {
    if (arrastado.current === null || !etapas) return;
    arrastado.current = null;
    void salvarOrdem(etapas);
  };

  // --- Editar (dono e admin: nome e cor; Wolf: também o que a IA faz) ---
  const salvarEdicao = async (e: FormEvent) => {
    e.preventDefault();
    if (!editando || !original) return;
    const r = editando.r;
    const antes = doBanco(original);
    if (!r.titulo.trim()) return setErro('Dê um nome para a etapa.');
    if (ehWolf && r.isAiManaged && !r.criterio.trim()) return setErro(SEM_CRITERIO);
    setOcupado(true);
    setErro(null);
    if (ehWolf && iaMudou(r, antes)) {
      const ia = await gravarIaDaEtapa(original.id, r);
      if ('error' in ia) {
        setOcupado(false);
        return setErro(ia.error === 'permissao' ? SEM_PERMISSAO : ia.error === 'criterio' ? SEM_CRITERIO : NAO_DEU_CERTO);
      }
    }
    const mudancas: { title?: string; color?: string } = {};
    if (r.titulo.trim() !== antes.titulo) mudancas.title = r.titulo.trim();
    if (r.cor !== antes.cor) mudancas.color = r.cor;
    try {
      if (mudancas.title !== undefined || mudancas.color !== undefined) await api.updatePipelineStage(original.id, mudancas);
      setEditando(null);
      toast.success('Etapa salva.');
    } catch (err) {
      setErro(ehPermissao(err) ? SEM_PERMISSAO : NAO_DEU_CERTO);
    }
    await reler();
    setOcupado(false);
  };

  // --- Criar (Wolf) ---
  const criar = async (e: FormEvent) => {
    e.preventDefault();
    if (!nova.titulo.trim()) return setErro('Dê um nome para a etapa.');
    if (nova.isAiManaged && !nova.criterio.trim()) return setErro(SEM_CRITERIO);
    setOcupado(true);
    setErro(null);
    try {
      const criada = (await api.createPipelineStage({ title: nova.titulo.trim(), color: nova.cor })) as { id: string };
      // Como a main (PipelineSettingsModal.tsx:278): o que a IA faz vai pela RPC logo depois.
      const ia = await gravarIaDaEtapa(criada.id, nova);
      if (ia.ok) toast.success('Etapa criada.');
      else toast.error('Etapa criada, mas o que a IA faz nela não foi salvo.');
      setNova(NOVA);
    } catch (err) {
      setErro(ehPermissao(err) ? 'Só a equipe Wolf cria etapas.' : NAO_DEU_CERTO);
    }
    await reler();
    setOcupado(false);
  };

  // --- Apagar (Wolf): diz quantos negócios tem e para onde vão ---
  const outras = useMemo(() => (apagando && etapas ? etapas.filter((e) => e.id !== apagando.etapa.id) : []), [apagando, etapas]);
  const pedirApagar = (etapa: EtapaDaConfiguracao) => {
    const destino = etapas?.find((e) => e.id !== etapa.id && e.kind === 'open')?.id ?? etapas?.find((e) => e.id !== etapa.id)?.id ?? '';
    setApagando({ etapa, total: null, destino });
    void contarNegociosDaEtapa(tenantId, etapa.id).then((r) => setApagando((a) => (a && a.etapa.id === etapa.id ? { ...a, total: r.ok ? r.total : 'erro' } : a)));
  };
  const apagar = async () => {
    if (!apagando || typeof apagando.total !== 'number') return;
    setOcupado(true);
    try {
      await api.deletePipelineStage(apagando.etapa.id, apagando.total > 0 ? apagando.destino : undefined);
      toast.success(`Etapa "${apagando.etapa.title}" apagada.`);
      setApagando(null);
    } catch (err) {
      toast.error(ehPermissao(err) ? 'Só a equipe Wolf apaga etapas.' : NAO_DEU_CERTO);
    }
    await reler();
    setOcupado(false);
  };

  if (!etapas) return <CargaDaPagina estado={erroDeCarga ? 'erro' : 'carregando'} textoDoErro="Não carregou as etapas do funil." tentarDeNovo={() => setTentativa((n) => n + 1)} />;

  const nomeDoDestino = outras.find((e) => e.id === apagando?.destino)?.title ?? '';

  return (
    <div className="flex flex-col gap-4">
      <CartaoDaConfiguracao Icone={Workflow} titulo="Etapas" frase="A ordem aqui é a ordem das colunas do Pipeline." idTitulo="funil-etapas">
        {!ehWolf && (
          <p className="rounded-tile border border-divisor px-3 py-2 text-small text-text-muted">
            O que a IA faz em cada etapa (mover e atender, com o critério) e criar ou apagar etapas são configurados pela equipe Wolf.
          </p>
        )}
        <ol aria-label="Etapas do funil, em ordem" className="flex flex-col gap-2">
          {etapas.map((etapa, i) => {
            const sistema = etapa.kind && ROTULO_DO_SISTEMA[etapa.kind];
            const aberta = editando?.id === etapa.id;
            return (
              <li
                key={etapa.id}
                draggable={!aberta && !ordenando}
                onDragStart={() => (arrastado.current = i)}
                onDragOver={(e) => aoArrastarSobre(e, i)}
                onDragEnd={aoSoltarArrasto}
                className="flex flex-col gap-3 rounded-tile border border-divisor bg-surface p-3"
              >
                <div className="flex items-start gap-2">
                  <GripVertical className="mt-1 size-4 shrink-0 cursor-grab text-text-faint max-md:hidden" aria-hidden="true" />
                  <div className="flex shrink-0 flex-col">
                    <button type="button" aria-label={`Subir ${etapa.title}`} disabled={i === 0 || ordenando} onClick={() => mover(i, -1)} className={SETINHA}>
                      <ArrowUp className="size-3.5" aria-hidden="true" />
                    </button>
                    <button type="button" aria-label={`Descer ${etapa.title}`} disabled={i === etapas.length - 1 || ordenando} onClick={() => mover(i, 1)} className={SETINHA}>
                      <ArrowDown className="size-3.5" aria-hidden="true" />
                    </button>
                  </div>
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Ponto cor={etapa.color} />
                      <span className="text-body-strong text-text">{etapa.title}</span>
                      {sistema && <span className="rounded-full bg-surface-hover px-2 py-0.5 text-[11px] font-bold text-text-muted">Etapa de sistema · {sistema}</span>}
                    </div>
                    <p className="text-small text-text-muted">
                      {etapa.isAiManaged ? 'A IA move negócios para cá' : 'A IA não move negócios para cá'} · {etapa.iaAtende || etapa.isAiManaged ? 'a IA atende' : 'a IA não atende'}
                    </p>
                    {etapa.isAiManaged && <p className="whitespace-pre-wrap text-small text-text">{etapa.criterio?.trim() || '—'}</p>}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {!aberta && (
                      <Button type="button" variant="ghost" size="sm" onClick={() => (setErro(null), setEditando({ id: etapa.id, r: doBanco(etapa) }))} aria-label={`Editar ${etapa.title}`}>
                        <Pencil aria-hidden="true" />
                        <span className="max-md:sr-only">Editar</span>
                      </Button>
                    )}
                    {ehWolf && !etapa.isSystem && !aberta && (
                      <Button type="button" variant="ghost" size="sm" onClick={() => pedirApagar(etapa)} aria-label={`Apagar ${etapa.title}`} className="text-danger">
                        <Trash2 aria-hidden="true" />
                      </Button>
                    )}
                  </div>
                </div>
                {aberta && editando && (
                  <form onSubmit={salvarEdicao} className="flex flex-col gap-4 border-t border-divisor pt-3" aria-label={`Editar ${etapa.title}`}>
                    <CamposDaEtapa id={`etapa-${etapa.id}`} r={editando.r} mudar={(r) => setEditando({ id: etapa.id, r })} ehWolf={ehWolf} nomeTravado={etapa.isSystem && !ehWolf} />
                    {erro && (
                      <p role="alert" className="text-small text-danger">
                        {erro}
                      </p>
                    )}
                    <div className="flex justify-end gap-2">
                      <Button type="button" variant="secondary" size="sm" onClick={() => (setEditando(null), setErro(null))}>
                        Cancelar
                      </Button>
                      <Button type="submit" variant="primary" size="sm" disabled={ocupado || !edicaoSuja}>
                        {ocupado ? 'Salvando…' : 'Salvar etapa'}
                      </Button>
                    </div>
                  </form>
                )}
              </li>
            );
          })}
        </ol>
      </CartaoDaConfiguracao>

      {ehWolf && (
        <CartaoDaConfiguracao Icone={Plus} titulo="Nova etapa" frase="Entra no fim da lista; depois é só mudar a ordem." idTitulo="funil-nova">
          <form onSubmit={criar} className="flex flex-col gap-4" aria-label="Nova etapa">
            <CamposDaEtapa id="nova-etapa" r={nova} mudar={setNova} ehWolf nomeTravado={false} />
            {erro && !editando && (
              <p role="alert" className="text-small text-danger">
                {erro}
              </p>
            )}
            <div className="flex justify-end">
              <Button type="submit" variant="primary" size="sm" disabled={ocupado || !nova.titulo.trim()}>
                {ocupado ? 'Criando…' : 'Criar etapa'}
              </Button>
            </div>
          </form>
        </CartaoDaConfiguracao>
      )}

      <AlertDialog open={apagando !== null} onOpenChange={(a) => !a && !ocupado && setApagando(null)}>
        <AlertDialogContent className="w-[calc(100%-32px)] max-w-modal-sm">
          <AlertDialogTitle>Apagar a etapa “{apagando?.etapa.title}”?</AlertDialogTitle>
          <AlertDialogDescription>
            {apagando?.total === null
              ? 'Contando os negócios da etapa…'
              : apagando?.total === 'erro'
                ? 'Não deu para contar os negócios da etapa. Feche e tente de novo.'
                : apagando?.total === 0
                  ? 'Ela não tem negócios. A etapa sai do Pipeline e não volta.'
                  : `Ela tem ${apagando?.total} ${apagando?.total === 1 ? 'negócio' : 'negócios'}. Escolha para onde ${apagando?.total === 1 ? 'ele vai' : 'eles vão'}; a etapa sai do Pipeline e não volta.`}
          </AlertDialogDescription>
          {typeof apagando?.total === 'number' && apagando.total > 0 && (
            <fieldset className="flex flex-col gap-1.5">
              <legend className="mb-1 text-body-strong text-text">Para onde vão os negócios</legend>
              <div className="flex max-h-56 flex-col gap-1 overflow-y-auto">
                {outras.map((e) => (
                  <label key={e.id} className="flex cursor-pointer items-center gap-2 rounded-control px-2 py-1.5 text-body text-text hover:bg-surface-hover [@media(pointer:coarse)]:min-h-touch">
                    <input type="radio" name="destino" value={e.id} checked={apagando.destino === e.id} onChange={() => setApagando({ ...apagando, destino: e.id })} className="accent-[var(--primary)]" />
                    <Ponto cor={e.color} />
                    {e.title}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel autoFocus disabled={ocupado}>
              Cancelar
            </AlertDialogCancel>
            <Button type="button" variant="danger" onClick={() => void apagar()} disabled={ocupado || typeof apagando?.total !== 'number' || (apagando.total > 0 && !apagando.destino)}>
              {ocupado ? 'Apagando…' : typeof apagando?.total === 'number' && apagando.total > 0 ? `Apagar e mover para ${nomeDoDestino}` : 'Apagar etapa'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

const SETINHA =
  'flex size-6 items-center justify-center rounded-[6px] text-text-muted transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text disabled:pointer-events-none disabled:opacity-30 [@media(pointer:coarse)]:min-h-touch [@media(pointer:coarse)]:min-w-touch';

export default function ConfigFunil() {
  const { tenant } = useAuth();
  return (
    <>
      <CabecalhoInterno tela="Etapas do funil" subtitulo="As colunas do Pipeline: nome, cor, ordem e o que a IA faz em cada uma." />
      {/* A troca de empresa monta tudo de novo: nada da empresa anterior fica na tela. */}
      {tenant && <Funil key={tenant.tenantId} tenantId={tenant.tenantId} />}
    </>
  );
}
