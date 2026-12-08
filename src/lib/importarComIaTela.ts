// "Importar com IA" · o que é só da tela (src/components/catalogo/ImportarComIa.tsx, baixada
// sob demanda): ler o CSV da Edge, montar a planilha modelo e conferir PDF e link antes de
// mandar. Separado de importarComIa.ts (D31c, 14/11): o api.ts importa aquele módulo inteiro,
// e tudo o que estivesse lá iria para o pedaço `api`, que todas as rotas baixam. O api.ts fica
// só com o leitor (`mensagemDaImportacao`). Módulo sem import de propósito: o teste roda no Deno.

export const LIMITE_PDF_BYTES = 15 * 1024 * 1024;
export const LIMITE_LINK = 250;
const COLUNAS = ['codigo', 'nome', 'preco', 'categoria', 'descricao', 'ativo', 'foto'] as const;

export type LinhaDaIa = {
  codigo: string; nome: string; preco: string; categoria: string; descricao: string; ativo: string; foto: string;
  /** Motivos para conferir, separados por "; " (vazio = nada a conferir). */
  conferir: string;
};

/** CSV da Edge: vírgula, campo entre aspas com `""` dentro, quebra de linha dentro do campo. */
export function lerCsv(texto: string): string[][] {
  const t = texto.replace(/^﻿/, '');
  const linhas: string[][] = [];
  let linha: string[] = [];
  let campo = '';
  let aspas = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (aspas) {
      if (c === '"' && t[i + 1] === '"') { campo += '"'; i++; }
      else if (c === '"') aspas = false;
      else campo += c;
      continue;
    }
    if (c === '"') aspas = true;
    else if (c === ',') { linha.push(campo); campo = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      linha.push(campo); campo = '';
      if (linha.some((v) => v !== '')) linhas.push(linha);
      linha = [];
    } else campo += c;
  }
  linha.push(campo);
  if (linha.some((v) => v !== '')) linhas.push(linha);
  return linhas;
}

/** As linhas do CSV da Edge, pelas colunas do cabeçalho (sem depender da ordem). */
export function linhasDaIa(csv: string): LinhaDaIa[] {
  const [cabecalho, ...corpo] = lerCsv(csv);
  if (!cabecalho) return [];
  const idx = (nome: string) => cabecalho.findIndex((c) => c.trim().toLowerCase() === nome);
  const pos = Object.fromEntries([...COLUNAS, 'conferir'].map((c) => [c, idx(c)])) as Record<keyof LinhaDaIa, number>;
  const v = (l: string[], c: keyof LinhaDaIa) => (pos[c] >= 0 ? (l[pos[c]] ?? '') : '');
  return corpo.map((l) => ({
    codigo: v(l, 'codigo'), nome: v(l, 'nome'), preco: v(l, 'preco'), categoria: v(l, 'categoria'),
    descricao: v(l, 'descricao'), ativo: v(l, 'ativo'), foto: v(l, 'foto'), conferir: v(l, 'conferir').trim(),
  }));
}

/** A planilha modelo de 7 colunas (sem `conferir`), no formato da `export_catalog_csv`:
 *  todo campo entre aspas, `""` dentro, vírgula, `\n`. */
export function csvDoModelo(linhas: LinhaDaIa[]): string {
  const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
  return [COLUNAS.map(q).join(','), ...linhas.map((l) => COLUNAS.map((c) => q(l[c])).join(','))].join('\n');
}

/** Conferência na tela antes de mandar (o servidor confere de novo). `null` = pode mandar. */
export function problemaDoPdf(arquivo: { name: string; type: string; size: number }): string | null {
  const ehPdf = arquivo.type === 'application/pdf' || /\.pdf$/i.test(arquivo.name);
  if (!ehPdf) return 'Envie um arquivo PDF.';
  if (arquivo.size > LIMITE_PDF_BYTES) return 'O PDF passa de 15 MB. Divida o arquivo e envie em partes.';
  return null;
}

export function problemaDoLink(link: string): string | null {
  const l = link.trim();
  if (!l) return 'Cole o link do site.';
  if (l.length > LIMITE_LINK) return 'O link passa de 250 caracteres.';
  let u: URL;
  try { u = new URL(l); } catch { return 'Esse link não é válido.'; }
  if (u.protocol !== 'https:') return 'O link precisa começar com https://.';
  if (u.username || u.password) return 'O link não pode ter usuário nem senha.';
  return null;
}
