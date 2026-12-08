import { useEffect, useState, type ReactNode } from 'react';
import { useParams } from 'react-router-dom';
import { supabase } from '@/integrations/supabase/client';

type Objeto = Record<string, unknown>;
type Formato = 'numero' | 'moeda' | 'percentual' | 'horas' | 'texto';
type Coluna = { chave: string; titulo: string; formato?: Formato };

const objeto = (valor: unknown): Objeto | null =>
  valor !== null && typeof valor === 'object' && !Array.isArray(valor) ? valor as Objeto : null;
const lista = (valor: unknown): Objeto[] =>
  Array.isArray(valor) ? valor.flatMap((item) => { const linha = objeto(item); return linha ? [linha] : []; }) : [];

/** Dias da empresa: não são instantes e não passam por Date/fuso. */
export function dataDoRelatorio(valor: unknown): string {
  if (typeof valor !== 'string') return '—';
  const partes = /^(\d{4})-(\d{2})-(\d{2})$/.exec(valor);
  return partes ? `${partes[3]}/${partes[2]}/${partes[1]}` : '—';
}

function periodo(valor: unknown): string {
  const p = objeto(valor);
  if (p?.de === null && p.ate === null) return 'Todo o período';
  return `${dataDoRelatorio(p?.de)} – ${dataDoRelatorio(p?.ate)}`;
}

function instante(valor: unknown): string {
  if (typeof valor !== 'string') return '—';
  const data = new Date(valor);
  if (!Number.isFinite(data.getTime())) return '—';
  return `${new Intl.DateTimeFormat('pt-BR', {
    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC',
  }).format(data)} UTC`;
}

export function valorDoRelatorio(valor: unknown, formato: Formato = 'numero'): string {
  if (valor == null) return '—';
  if (formato === 'texto') return typeof valor === 'string' && valor.length > 0 ? valor : '—';
  if (typeof valor !== 'number' || !Number.isFinite(valor)) return '—';
  if (formato === 'moeda') return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(valor);
  const numero = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 }).format(valor);
  return formato === 'percentual' ? `${numero}%` : formato === 'horas' ? `${numero} h` : numero;
}

function Cartao({ titulo, children }: { titulo: string; children: ReactNode }) {
  return <section className="min-w-0 rounded-lg border border-border bg-card p-5 text-card-foreground sm:p-6">
    <h2 className="mb-5 text-lg font-semibold">{titulo}</h2>
    {children}
  </section>;
}

function Indicadores({ dados, colunas }: { dados: unknown; colunas: Coluna[] }) {
  const valores = objeto(dados);
  return <dl className="grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-3 lg:grid-cols-4">
    {colunas.map((coluna) => <div key={coluna.chave} className="min-w-0">
      <dt className="text-sm text-muted-foreground">{coluna.titulo}</dt>
      <dd className="mt-1 break-words text-lg font-semibold tabular-nums">
        {valorDoRelatorio(valores?.[coluna.chave], coluna.formato)}
      </dd>
    </div>)}
  </dl>;
}

function Tabela({ dados, colunas, titulo }: { dados: unknown; colunas: Coluna[]; titulo: string }) {
  const linhas = lista(dados);
  return <div className="mt-6">
    <h3 className="mb-3 text-sm font-semibold">{titulo}</h3>
    {linhas.length === 0 ? <p className="text-sm text-muted-foreground">—</p> :
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">{titulo}</caption>
          <thead className="text-muted-foreground"><tr>{colunas.map((coluna) =>
            <th scope="col" key={coluna.chave} className="border-b border-border px-3 py-3 font-medium first:pl-0">{coluna.titulo}</th>,
          )}</tr></thead>
          <tbody>{linhas.map((linha, indice) => <tr key={indice}>{colunas.map((coluna) =>
            <td key={coluna.chave} className="max-w-xs break-words border-b border-border/50 px-3 py-3 align-top tabular-nums first:pl-0">
              {valorDoRelatorio(linha[coluna.chave], coluna.formato)}
            </td>,
          )}</tr>)}</tbody>
        </table>
      </div>}
  </div>;
}

function Janela({ dados }: { dados: unknown }) {
  const janela = objeto(dados);
  if (!janela) return <p className="mb-4 text-sm text-muted-foreground">Período dos anúncios: —</p>;
  return <p className="mb-4 text-sm text-muted-foreground">
    Período dos anúncios: {dataDoRelatorio(janela.date_start)} – {dataDoRelatorio(janela.date_stop)}
  </p>;
}

const vendas: Coluna[] = [
  { chave: 'leads', titulo: 'Leads' }, { chave: 'ganhos', titulo: 'Vendas' },
  { chave: 'valor_ganho', titulo: 'Receita', formato: 'moeda' },
];

function Blocos({ retrato }: { retrato: Objeto }) {
  const resumo = objeto(retrato.resumo);
  const funil = objeto(retrato.funil);
  const trafego = objeto(retrato.trafego);
  const anuncios = objeto(retrato.anuncios);
  const recomendacoes = objeto(retrato.recomendacoes);
  const maiorTempo = objeto(funil?.maior_tempo);
  return <div className="space-y-6">
    {resumo && <Cartao titulo="Resumo"><Indicadores dados={resumo} colunas={[
      { chave: 'leads', titulo: 'Leads' }, { chave: 'vendas', titulo: 'Vendas' },
      { chave: 'perdas', titulo: 'Perdas' }, { chave: 'conversao', titulo: 'Conversão', formato: 'percentual' },
      { chave: 'receita', titulo: 'Receita', formato: 'moeda' }, { chave: 'vendas_com_valor', titulo: 'Vendas com valor' },
      { chave: 'ticket_medio', titulo: 'Ticket médio', formato: 'moeda' },
      { chave: 'tempo_medio_funil_horas', titulo: 'Tempo médio no funil', formato: 'horas' },
    ]} /></Cartao>}
    {funil && <Cartao titulo="Funil">
      <p className="text-sm text-muted-foreground">Maior tempo: {valorDoRelatorio(maiorTempo?.etapa, 'texto')} · {valorDoRelatorio(maiorTempo?.horas, 'horas')}</p>
      <Tabela titulo="Etapas" dados={funil.etapas} colunas={[
        { chave: 'etapa', titulo: 'Etapa', formato: 'texto' }, { chave: 'negocios_agora', titulo: 'Negócios agora' },
        { chave: 'entraram', titulo: 'Entraram' }, { chave: 'horas_media', titulo: 'Tempo médio', formato: 'horas' },
      ]} />
    </Cartao>}
    {trafego && <Cartao titulo="Tráfego">
      <Janela dados={trafego.janela} />
      <Indicadores dados={trafego.total} colunas={[
        { chave: 'investimento', titulo: 'Investimento', formato: 'moeda' }, { chave: 'leads', titulo: 'Leads' },
        { chave: 'custo_por_lead', titulo: 'Custo por lead', formato: 'moeda' },
      ]} />
      <Tabela titulo="Campanhas" dados={trafego.campanhas} colunas={[
        { chave: 'campanha', titulo: 'Campanha', formato: 'texto' }, { chave: 'investimento', titulo: 'Investimento', formato: 'moeda' },
        { chave: 'leads', titulo: 'Leads' }, { chave: 'custo_por_lead', titulo: 'Custo por lead', formato: 'moeda' },
      ]} />
      <Tabela titulo="Canais" dados={trafego.canais} colunas={[
        { chave: 'canal', titulo: 'Canal', formato: 'texto' }, { chave: 'leads', titulo: 'Leads' },
        { chave: 'vendas', titulo: 'Vendas' }, { chave: 'conversao', titulo: 'Conversão', formato: 'percentual' },
      ]} />
      <Tabela titulo="Links" dados={trafego.links} colunas={[
        { chave: 'nome', titulo: 'Link', formato: 'texto' }, { chave: 'canal', titulo: 'Canal', formato: 'texto' },
        { chave: 'campanha', titulo: 'Campanha', formato: 'texto' }, { chave: 'cliques', titulo: 'Cliques' },
        { chave: 'contatos', titulo: 'Contatos' }, { chave: 'vendas', titulo: 'Vendas' }, { chave: 'receita', titulo: 'Receita', formato: 'moeda' },
      ]} />
    </Cartao>}
    {anuncios && <Cartao titulo="Anúncios">
      <Janela dados={anuncios.janela} />
      <Indicadores dados={anuncios.total} colunas={[
        ...vendas, { chave: 'leads_de_anuncio', titulo: 'Leads de anúncio' }, { chave: 'gasto', titulo: 'Gasto', formato: 'moeda' },
      ]} />
      <h3 className="mb-3 mt-6 text-sm font-semibold">Sem anúncio identificado</h3>
      <Indicadores dados={anuncios.sem_anuncio} colunas={vendas} />
      {lista(anuncios.campanhas).map((campanha, indice) => <div key={indice} className="mt-6 border-t border-border pt-5">
        <h3 className="mb-4 break-words font-semibold">{valorDoRelatorio(campanha.campanha, 'texto')}</h3>
        <Indicadores dados={campanha} colunas={[
          ...vendas, { chave: 'gasto', titulo: 'Gasto', formato: 'moeda' },
          { chave: 'custo_por_lead', titulo: 'Custo por lead', formato: 'moeda' }, { chave: 'retorno', titulo: 'Retorno' },
          { chave: 'leads_sem_nome_de_anuncio', titulo: 'Leads sem nome de anúncio' },
        ]} />
        <Tabela titulo="Anúncios da campanha" dados={campanha.anuncios} colunas={[
          { chave: 'anuncio', titulo: 'Anúncio', formato: 'texto' }, ...vendas,
        ]} />
      </div>)}
    </Cartao>}
    {recomendacoes && <Cartao titulo="Recomendações">
      <p className="text-sm text-muted-foreground">{periodo(recomendacoes.periodo)} · Dados de {instante(recomendacoes.gerado_em)}</p>
      {lista(recomendacoes.itens).map((item, indice) => <article key={indice} className="mt-5 border-t border-border pt-5">
        <h3 className="break-words font-semibold">{valorDoRelatorio(item.titulo, 'texto')}</h3>
        <p className="mt-2 whitespace-pre-wrap break-words text-sm text-muted-foreground">{valorDoRelatorio(item.achado, 'texto')}</p>
        <p className="mt-3 whitespace-pre-wrap break-words text-sm">{valorDoRelatorio(item.acao, 'texto')}</p>
      </article>)}
    </Cartao>}
  </div>;
}

// Contrato e83: a RPC já existe no banco, mas ainda não consta nos tipos gerados.
// Tipagem local apenas desta leitura; reutiliza o cliente, sem mudar types.ts.
const clientePublico = supabase as unknown as {
  rpc(nome: 'relatorio_compartilhado_publico', args: { p_token: string }): PromiseLike<{ data: unknown; error: unknown }>;
};

export default function RelatorioCompartilhado() {
  const { token = '' } = useParams<{ token: string }>();
  const [estado, setEstado] = useState<{ token: string; retrato: Objeto | null } | null>(null);
  const [falha, setFalha] = useState(false);

  useEffect(() => {
    const anteriores = ['robots', 'referrer'].map((nome) => {
      const existentes = Array.from(document.head.querySelectorAll<HTMLMetaElement>(`meta[name="${nome}"]`));
      const valores = existentes.map((meta) => ({ meta, content: meta.getAttribute('content') }));
      const meta = document.createElement('meta');
      meta.name = nome;
      meta.content = nome === 'robots' ? 'noindex' : 'no-referrer';
      existentes.forEach((existente) => existente.remove());
      document.head.appendChild(meta);
      return { meta, valores };
    });
    return () => anteriores.forEach(({ meta, valores }) => {
      meta.remove();
      valores.forEach(({ meta: anterior, content }) => {
        if (content !== null) anterior.setAttribute('content', content);
        document.head.appendChild(anterior);
      });
    });
  }, []);

  useEffect(() => {
    let ativo = true;
    setFalha(false);
    const carregar = async () => {
      try {
        const { data, error } = await clientePublico.rpc('relatorio_compartilhado_publico', { p_token: token });
        if (!ativo) return;
        if (error) { setFalha(true); return; }
        setEstado({ token, retrato: objeto(data) });
      } catch {
        if (ativo) setFalha(true);
      }
    };
    void carregar();
    return () => { ativo = false; };
  }, [token]);

  const retrato = estado?.token === token ? estado.retrato : null;
  return <main className="min-h-screen bg-background px-4 py-10 text-foreground sm:px-8">
    {falha ? <p role="alert" className="mx-auto max-w-5xl text-center">Não foi possível carregar o relatório. Tente novamente mais tarde.</p> :
      estado?.token !== token ? <p role="status" className="text-center text-muted-foreground">Carregando…</p> :
        !retrato ? <p className="mx-auto max-w-5xl text-center">Este link não está mais disponível.</p> :
          <div className="mx-auto max-w-5xl">
            <header className="mb-8">
              <h1 className="break-words text-3xl font-semibold">{valorDoRelatorio(retrato.empresa, 'texto')}</h1>
              <p className="mt-2 text-sm text-muted-foreground">{periodo(retrato.periodo)}</p>
              <p className="mt-4 text-lg font-semibold">Dados de {instante(retrato.gerado_em)}</p>
            </header>
            <Blocos retrato={retrato} />
          </div>}
  </main>;
}