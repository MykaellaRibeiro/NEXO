import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Clock, Search } from 'lucide-react';
import { toast } from 'sonner';
import { FiltroDeAnuncio } from '@/components/FiltroDeAnuncio';
import { ListaDeContatos, type Quando } from '@/components/contatos/ListaDeContatos';
import { EsqueletoDoPainel } from '@/components/contatos/EsqueletoDoPainel';
import { CabecalhoTela } from '@/components/layout/CabecalhoTela';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useAuth } from '@/hooks/useAuth';
import { TETO_DA_BUSCA, useContatos } from '@/hooks/useContatos';
import { useTitulo } from '@/hooks/useTitulo';
import { podeConfigurar } from '@/lib/acesso';
import { paginaDe, quandoFoi, SEM_NEGOCIO, termoDaBusca, TODOS, type OrdemDosContatos, type PeriodoDosContatos } from '@/lib/contatos';
import { lerDaEmpresa, type DaEmpresa } from '@/lib/porEmpresa';
import { cn } from '@/lib/utils';
import { diaNoFuso, lerConversaDoContato, somaDias } from '@/services/api';

// docs/03-FLUXO.md §8 · Contatos (D25.1, referência docs/design/v15/contatos-*.html):
// lista com abas por etapa, busca, período e ordem (tudo o que o antigo fazia,
// src/components/Contacts.tsx da origin/main), 50 por página, e o painel do contato ao lado
// (`/contatos/:contactId`). D25.2: busca, abas, período, ordem e página no banco
// (`useContatos`), como o antigo em b180b86 — a tela não carrega mais a empresa inteira.

// D25.1b: o que só aparece depois de um clique vem sob demanda, num chunk próprio — os
// modais de editar e apagar (pré-carregados no clique, com o botão em "carregando") e o
// painel do contato (com o mesmo esqueleto enquanto baixa).
const carregarModais = () => import('@/components/contatos/ModaisDoContato');
const ModaisDoContato = lazy(carregarModais);
const PainelDoContato = lazy(() => import('@/components/contatos/PainelDoContato').then((m) => ({ default: m.PainelDoContato })));

const SEG = 'vidro-controle flex flex-wrap items-center gap-0.5 p-[3px]';
const BOTAO_SEG =
  'inline-flex h-[30px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[9px] px-3 text-body text-text-muted transition-colors duration-150 ease-out hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:h-touch';
const LIGADO = 'bg-primary-soft font-bold text-primary-text';
const PERIODOS: { valor: PeriodoDosContatos; rotulo: string }[] = [
  { valor: 'hoje', rotulo: 'Hoje' },
  { valor: 7, rotulo: '7 dias' },
  { valor: 30, rotulo: '30 dias' },
  { valor: 'tudo', rotulo: 'Tudo' },
];
const ORDENS: { valor: OrdemDosContatos; rotulo: string }[] = [
  { valor: 'recentes', rotulo: 'Mais recentes' },
  { valor: 'antigos', rotulo: 'Mais antigos' },
  { valor: 'nome', rotulo: 'Nome' },
];

export default function Contatos() {
  useTitulo('Contatos');
  const { tenant } = useAuth();
  const { contactId } = useParams();
  const navigate = useNavigate();
  const [busca, setBusca] = useState('');
  // CX1112-D26 P0: a aba e o contato em edição/exclusão são guardados com a empresa; na
  // troca, nada da anterior aparece nem por um render.
  const [abaGuardada, setAbaGuardada] = useState<DaEmpresa<string> | null>(null);
  const [periodo, setPeriodo] = useState<PeriodoDosContatos>('tudo');
  const [ordem, setOrdem] = useState<OrdemDosContatos>('recentes');
  const [pagina, setPagina] = useState(1);
  // #35 (PORT-A2, e89): campanha/anúncio escolhido (opaco). Não fica salvo: F5 volta a "Todos".
  const [anuncio, setAnuncio] = useState<string | null>(null);
  const empresaDaSessao = tenant?.tenantId ?? '';
  const aba = lerDaEmpresa(abaGuardada, empresaDaSessao, TODOS);
  const { empresa, datas, lista: listaLida, resumo, etapas, fuso, fusoFalhou, tentarDeNovo, atualizar, tirar } = useContatos({ busca, aba, periodo, ordem, pagina, anuncio });
  const setAba = (id: string) => setAbaGuardada({ empresa, valor: id });
  const ativa = useRef(empresa);
  ativa.current = empresa;
  // CX1112-D26 P2: sem o fuso da empresa, nada de período nem data calculados (nunca o
  // fuso do navegador nem um padrão). A lista aparece (nome, telefone, etapa e
  // responsável não dependem de fuso), em "Tudo", com as datas em "—"; no topo, o aviso.
  const semFuso = fuso === null;
  // Leitura do fuso que falhou é erro da lista; ainda lendo, a lista espera.
  const lista = fusoFalhou ? ({ st: 'erro', de: 'lista' } as const) : listaLida.st === 'pronto' && fuso === undefined ? ({ st: 'carregando' } as const) : listaLida;
  type Editando = { id: string; nome: string; telefone: string | null; email: string | null };
  type Apagando = { id: string; nome: string };
  const [editandoGuardado, setEditandoGuardado] = useState<DaEmpresa<Editando> | null>(null);
  const [apagandoGuardado, setApagandoGuardado] = useState<DaEmpresa<Apagando> | null>(null);
  const editando = lerDaEmpresa<Editando | null>(editandoGuardado, empresa, null);
  const apagando = lerDaEmpresa<Apagando | null>(apagandoGuardado, empresa, null);
  const setEditando = (v: Editando | null) => setEditandoGuardado(v && { empresa, valor: v });
  const setApagando = (v: Apagando | null) => setApagandoGuardado(v && { empresa, valor: v });
  const [versao, setVersao] = useState(0);
  const [modais, setModais] = useState(false);
  const [baixando, setBaixando] = useState<'editar' | 'apagar' | null>(null);
  const papel = tenant?.role;
  const podeApagar = papel ? podeConfigurar(papel) : false;
  const podeEditar = !!papel && papel !== 'viewer';

  useEffect(() => setPagina(1), [busca, aba, periodo, ordem, anuncio, empresa]);

  const contatos = useMemo(() => (lista.st === 'pronto' ? lista.contatos : []), [lista]);
  // Datas e período só com o fuso da empresa.
  const ctx = useMemo(() => {
    if (!fuso) return null;
    const hoje = diaNoFuso(fuso);
    return { hoje, agora: Date.now(), diaDe: (iso: string) => diaNoFuso(fuso, new Date(iso)), diasAtras: (d: string, n: number) => somaDias(d, -n) };
  }, [fuso, contatos]);
  const periodoEfetivo: PeriodoDosContatos = ctx ? periodo : 'tudo';
  // As abas contam o recorte (busca + período), no banco.
  const contagem: Record<string, number> = resumo ? { [TODOS]: resumo.total, [SEM_NEGOCIO]: resumo.semEtapa, ...resumo.etapas } : {};
  const pag = paginaDe(contagem[aba] ?? 0, pagina, contatos.length);
  // Depois de apagar, a última página pode deixar de existir: volta para a última que há.
  useEffect(() => {
    if (lista.st === 'pronto' && pag.pagina !== pagina) setPagina(pag.pagina);
  }, [lista.st, pag.pagina, pagina]);
  const quando: Quando = (iso) => (ctx ? quandoFoi(iso, ctx) : null);
  const etapasPorId = useMemo(() => new Map(etapas.map((e) => [e.id, e.title])), [etapas]);

  const abrir = (id: string) => navigate(`/contatos/${id}`);
  const fecharPainel = () => navigate('/contatos');

  const abrirConversa = async (id: string) => {
    const r = await lerConversaDoContato(id);
    if (!r.ok) return toast.error('Não deu para abrir a conversa. Tentar de novo.');
    if (!r.conversaId) return toast.info('Este contato ainda não tem conversa.');
    navigate(`/atendimento/${r.conversaId}`);
  };

  /** Baixa o chunk dos modais (só na primeira vez) e então abre. Guarda o botão que abriu
   *  antes de ele ficar desligado (e perder o foco), para o foco voltar a ele ao fechar. */
  const voltarPara = useRef<HTMLElement | null>(null);
  const comModais = async (qual: 'editar' | 'apagar', abrirModal: () => void) => {
    voltarPara.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setBaixando(qual);
    try {
      await carregarModais();
      setModais(true);
      abrirModal();
    } catch {
      toast.error('Não deu para abrir. Tentar de novo.');
    } finally {
      setBaixando(null);
    }
  };

  const editarDaLista = async (id: string) => {
    const c = contatos.find((x) => x.id === id);
    if (c) await comModais('editar', () => setEditando({ id: c.id, nome: c.nome, telefone: c.telefone, email: c.email }));
  };

  const termo = termoDaBusca(busca);
  const vazio =
    resumo && resumo.total === 0 && !termo && periodoEfetivo === 'tudo'
      ? 'Nenhum contato ainda. Quando alguém mandar mensagem ou preencher a landing page, aparece aqui.'
      : termo
        ? `Nada encontrado para "${termo}".`
        : aba !== TODOS
          ? 'Nenhum contato nesta etapa.'
          : 'Nenhum contato neste período.';

  const abas = [{ id: TODOS, rotulo: 'Todos' }, ...etapas.map((e) => ({ id: e.id, rotulo: e.title })), { id: SEM_NEGOCIO, rotulo: 'Sem negócio' }];

  return (
    <div className="flex flex-col gap-3.5">
      <CabecalhoTela titulo="Contatos" subtitulo="Leads e clientes que já falaram com a empresa" />

      {semFuso && (
        <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-tile bg-warning-soft px-3.5 py-2.5 text-body font-bold text-warning">
          <Clock className="size-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 flex-1">Defina o fuso da empresa para ver as datas e filtrar por período.</span>
          {podeApagar && (
            <Link to="/configuracoes" className="rounded-sm underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:py-2">
              Ir para Configurações
            </Link>
          )}
        </div>
      )}

      <div className={cn('flex flex-col gap-3.5', contactId && 'max-md:hidden')}>
        {/* Uma linha só, com rolagem lateral: a altura não muda quando as etapas chegam. */}
        <div role="tablist" aria-label="Etapa" className="vidro-controle flex max-w-full items-center gap-0.5 self-start overflow-x-auto p-[3px]">
          {abas.map((a) => (
            <button key={a.id} type="button" role="tab" aria-selected={aba === a.id} onClick={() => setAba(a.id)} className={cn(BOTAO_SEG, aba === a.id && LIGADO)}>
              {a.rotulo}
              <b className="rounded-full bg-field px-1.5 text-[11px] font-bold tabular-nums">{resumo ? (contagem[a.id] ?? 0).toLocaleString('pt-BR') : '–'}</b>
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="vidro-controle flex h-[38px] min-w-0 flex-[1_1_260px] items-center gap-2 px-3 text-text-faint">
            <Search className="size-4 shrink-0" aria-hidden="true" />
            <input
              type="search"
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
              placeholder="Buscar por nome, e-mail ou telefone"
              aria-label="Buscar contato"
              className="min-w-0 flex-1 bg-transparent text-body text-text outline-none placeholder:text-text-faint max-md:text-[16px]"
            />
          </label>
          <div role="group" aria-label="Período" className={SEG}>
            {PERIODOS.map((p) => (
              <button key={p.rotulo} type="button" aria-pressed={periodoEfetivo === p.valor} disabled={!ctx} onClick={() => setPeriodo(p.valor)} className={cn(BOTAO_SEG, periodoEfetivo === p.valor && LIGADO, 'disabled:pointer-events-none disabled:opacity-50')}>
                {p.rotulo}
              </button>
            ))}
          </div>
          <Select value={ordem} onValueChange={(v) => setOrdem(v as OrdemDosContatos)}>
            <SelectTrigger aria-label="Ordenar contatos" className="vidro-controle h-[38px] w-auto gap-1.5 border-[color:var(--glass-control-border)] bg-[var(--glass-control-bg)] px-3 text-body font-semibold text-text">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ORDENS.map((o) => (
                <SelectItem key={o.valor} value={o.valor}>
                  {o.rotulo}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {/* #35 (PORT-A2, e89): campanha/anúncio de onde o contato veio (`anuncios_opcoes`,
              mesmo período das abas). */}
          <FiltroDeAnuncio from={datas.de} to={datas.ate} value={anuncio} onChange={setAnuncio} pronto={!!ctx} className="vidro-controle h-[38px] w-auto border-[color:var(--glass-control-border)] bg-[var(--glass-control-bg)]" />
        </div>
      </div>

      {lista.st === 'pronto' && lista.teto && (
        <p role="status" className={cn('text-small text-text-muted', contactId && 'max-md:hidden')}>
          Mostrando os {TETO_DA_BUSCA} mais recentes que combinam. Refine a busca.
        </p>
      )}

      <div className="flex flex-wrap items-start gap-3.5">
        <section aria-label="Lista de contatos" className={cn('min-w-0 flex-[1_1_560px] overflow-hidden rounded-panel border border-border bg-surface shadow-card', contactId && 'max-md:hidden')}>
          {lista.st === 'carregando' ? (
            <ul aria-busy="true" aria-label={termo ? 'Buscando contatos' : 'Carregando contatos'}>
              {Array.from({ length: 10 }).map((_, i) => (
                <li key={i} className="flex h-[52px] items-center gap-2.5 border-t border-divisor px-4 first:border-t-0">
                  <span className="size-[34px] animate-pulse rounded-full bg-field" />
                  <span className="h-4 w-48 animate-pulse rounded-tile bg-field" />
                </li>
              ))}
            </ul>
          ) : lista.st === 'erro' ? (
            <div role="alert" className="flex min-h-[200px] flex-col items-start justify-center gap-2 p-5">
              <p className="text-body text-text-muted">{lista.de === 'busca' ? 'Não deu para buscar.' : 'Não carregou a lista.'}</p>
              <Button type="button" size="sm" variant="secondary" onClick={tentarDeNovo}>
                Tentar de novo
              </Button>
            </div>
          ) : contatos.length === 0 ? (
            <p className="flex min-h-[200px] items-center justify-center p-5 text-center text-body text-text-muted">{vazio}</p>
          ) : (
            <ListaDeContatos
              contatos={contatos}
              selecionado={contactId ?? null}
              quando={quando}
              rotulo={pag.rotulo}
              pagina={pag.pagina}
              paginas={pag.paginas}
              aoPaginar={setPagina}
              aoAbrir={abrir}
              aoAbrirConversa={abrirConversa}
              aoEditar={podeEditar ? editarDaLista : undefined}
            />
          )}
        </section>

        {contactId && (
          <aside aria-label="Contato selecionado" className="flex-none rounded-panel border border-border bg-surface p-[18px] shadow-card max-md:w-full md:w-[340px]">
            <Suspense fallback={<EsqueletoDoPainel aoFechar={fecharPainel} />}>
            <PainelDoContato
              key={`${empresa}:${contactId}`}
              empresa={empresa}
              contactId={contactId}
              etapas={etapasPorId}
              fuso={fuso ?? null}
              podeEditar={podeEditar}
              podeApagar={podeApagar}
              aoFechar={fecharPainel}
              aoAbrirConversa={abrirConversa}
              aoEditar={(c) => void comModais('editar', () => setEditando({ id: c.id, nome: c.nome, telefone: c.telefone, email: c.email }))}
              aoApagar={(c) => void comModais('apagar', () => setApagando({ id: c.id, nome: c.nome }))}
              versao={versao}
              carregandoEditar={baixando === 'editar'}
              carregandoApagar={baixando === 'apagar'}
            />
            </Suspense>
          </aside>
        )}
      </div>

      {modais && (
        <Suspense fallback={null}>
          <ModaisDoContato
            editando={editando}
            apagando={apagando}
            aoFecharEdicao={() => setEditando(null)}
            aoFecharApagar={() => setApagando(null)}
            voltarPara={voltarPara.current}
            aoSalvo={(id, mudou) => {
              // Só mexe na empresa de quem abriu o modal; se a empresa mudou no meio, nada.
              const deQuem = editandoGuardado?.empresa ?? '';
              atualizar(deQuem, id, mudou);
              if (deQuem !== ativa.current) return;
              setVersao((v) => v + 1);
              setEditando(null);
            }}
            aoApagado={(id) => {
              const deQuem = apagandoGuardado?.empresa ?? '';
              tirar(deQuem, id);
              if (deQuem !== ativa.current) return;
              setApagando(null);
              fecharPainel();
            }}
          />
        </Suspense>
      )}
    </div>
  );
}
