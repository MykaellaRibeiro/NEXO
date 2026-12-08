// "Importar do site" · o que é só da tela (src/components/catalogo/ImportarDoSite.tsx, baixada
// sob demanda): sem repetidos, blocos de 500, as regras do `invalid_input` da RPC, busca por
// nome, os rótulos de "conferir" e a frase fixa de cada código. Separado de importarDoSite.ts
// (D31c, 14/11): o api.ts importa aquele módulo inteiro, e tudo o que estivesse lá iria para o
// pedaço `api`, que todas as rotas baixam. Só tipos vêm de lá (somem no build).
import type { Bloqueadas, CodigoDoSite, ProdutoDoSite } from './importarDoSite.ts';

export const BLOCO_DO_SALVAR = 500;

/** Sem repetidos pelo `codigo` (na VTEX o mesmo produto pode vir em 2 categorias):
 *  fica a primeira ocorrência, na ordem em que veio. */
export function semRepetidos<T extends { codigo: string }>(itens: T[]): T[] {
  const vistos = new Set<string>();
  return itens.filter((p) => (vistos.has(p.codigo) ? false : (vistos.add(p.codigo), true)));
}

/** Blocos de até `tamanho` (a RPC recusa mais de 500 por chamada). */
export function emBlocos<T>(itens: T[], tamanho = BLOCO_DO_SALVAR): T[][] {
  const blocos: T[][] = [];
  for (let i = 0; i < itens.length; i += tamanho) blocos.push(itens.slice(i, i + tamanho));
  return blocos;
}

/** As mesmas regras do `invalid_input` da RPC: o item que a RPC recusaria não vai,
 *  e conta como recusado (sem derrubar o bloco inteiro). */
export function recusadoPelaRpc(p: ProdutoDoSite): boolean {
  const https = (v: string) => /^https:\/\/\S+$/.test(v) && v.length <= 2048;
  const precoRuim = (v: number | null) => v != null && (v < 0 || v > 9_999_999_999);
  return !/^site:[^:\s]+:\S{1,120}$/.test(p.codigo) || !p.nome.trim() || p.nome.length > 300
    || precoRuim(p.preco) || precoRuim(p.preco_promocional)
    || (p.foto != null && !https(p.foto)) || !https(p.url);
}

/** Busca por nome, sem diferença de maiúscula nem acento. */
export function filtrarPorNome<T extends { nome: string }>(itens: T[], busca: string): T[] {
  const sem = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const q = sem(busca.trim());
  return q ? itens.filter((p) => sem(p.nome).includes(q)) : itens;
}

export const CONFERIR: Record<string, string> = { sem_preco: 'sem preço', sem_foto: 'sem foto', sem_sku: 'sem código' };

/** Cada código vira uma frase fixa. A tela nunca mostra texto do servidor. */
export function fraseDoSite(codigo: CodigoDoSite): string {
  switch (codigo) {
    case 'url_invalida': return 'Esse endereço não é válido. Confira o link do site e tente de novo.';
    case 'url_bloqueada': return 'Esse endereço não pode ser lido pelo Nexo (endereço interno, local ou porta fora do padrão).';
    case 'acao_invalida':
    case 'lote_invalido': return 'O pedido ficou inválido. Recarregue a página e tente de novo.';
    case 'unauthorized': return 'Sua sessão expirou. Entre de novo para importar.';
    case 'forbidden': return 'Só o dono ou um admin da conta importa o catálogo.';
    case 'site_sem_produtos': return 'Não encontramos produtos nesse site.';
    case 'site_bloqueia_leitura': return 'Este site bloqueia leitura automática. Importe por planilha ou pelo link do feed de produtos da loja.';
    case 'tem_planilha': return 'Esta empresa já sincroniza o catálogo por planilha. Para importar pelo site, desligue a sincronização da planilha antes.';
    case 'site_fora': return 'O site não respondeu agora. Tente de novo em alguns minutos.';
    case 'resposta_grande': return 'O site devolveu uma resposta grande demais para ler.';
    case 'tipo_invalido': return 'O site devolveu um conteúdo que o Nexo não lê.';
    case 'empresa_arquivada': return 'Esta empresa está arquivada: o catálogo não pode ser alterado.';
    case 'invalid_input': return 'Alguns produtos vieram com dados inválidos e foram recusados.';
    default: return 'Não foi possível concluir agora. Tente de novo em instantes.';
  }
}

/** Sitemap lido inteiro, nenhuma página com produto (só categorias ou páginas sem os dados do produto). */
export const FRASE_SITEMAP_SEM_PRODUTO =
  'Não encontramos produtos nesse site: o mapa do site só traz páginas de categoria, sem página de produto. Importe por planilha ou pelo link do feed de produtos da loja.';

export const SEM_BLOQUEIO: Bloqueadas = { limiteDeAcesso: 0, acessoNegado: 0, tempoEsgotado: 0 };
export const somarBloqueadas = (a: Bloqueadas, b: Bloqueadas): Bloqueadas => ({
  limiteDeAcesso: a.limiteDeAcesso + b.limiteDeAcesso, acessoNegado: a.acessoNegado + b.acessoNegado, tempoEsgotado: a.tempoEsgotado + b.tempoEsgotado,
});
export const totalBloqueadas = (b: Bloqueadas) => b.limiteDeAcesso + b.acessoNegado + b.tempoEsgotado;
/** A frase do bloqueio (fixa; nenhum texto do servidor). */
export const fraseDoBloqueio = (n: number) =>
  `O site bloqueou a leitura de ${n.toLocaleString('pt-BR')} ${n === 1 ? 'página' : 'páginas'}. Tente de novo mais tarde ou importe por planilha.`;
/** "12 por limite de acesso, 3 por acesso negado": só os motivos que aconteceram (ou null). */
export function detalheDosBloqueios(b: Bloqueadas): string | null {
  const partes = [
    b.limiteDeAcesso > 0 ? `${b.limiteDeAcesso.toLocaleString('pt-BR')} por limite de acesso` : null,
    b.acessoNegado > 0 ? `${b.acessoNegado.toLocaleString('pt-BR')} por acesso negado` : null,
    b.tempoEsgotado > 0 ? `${b.tempoEsgotado.toLocaleString('pt-BR')} por tempo esgotado` : null,
  ].filter((p): p is string => p !== null);
  return partes.length ? partes.join(', ') : null;
}

/** Frase do fim da leitura (ou null). `falhou` é a frase de um lote recusado: sem nada lido, só ela;
 *  com produtos já lidos, avisa que parou. Sitemap lido inteiro sem nenhum produto: FRASE_SITEMAP_SEM_PRODUTO. */
export function fraseDoFimDaLeitura(o: { falhou: string | null; origem: 'sitemap' | 'vtex'; cancelada: boolean; lidos: number; produtos: number; bloqueadas?: number }): string | null {
  if (o.falhou) return o.produtos ? `${o.falhou} A leitura parou; o que já foi lido está abaixo.` : o.falhou;
  // Com páginas bloqueadas pelo site, "não há produtos" seria falso: quem fala é a frase do bloqueio (fraseDoBloqueio).
  if (o.origem === 'sitemap' && !o.cancelada && o.lidos > 0 && o.produtos === 0 && !(o.bloqueadas && o.bloqueadas > 0)) return FRASE_SITEMAP_SEM_PRODUTO;
  return null;
}
