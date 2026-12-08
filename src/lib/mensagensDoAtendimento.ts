// docs/03-FLUXO.md §4, Passo 3: as duas mensagens do atendimento e as variáveis que o
// backend troca em cada uma (nina-orchestrator: `montarAvisoForaDoHorario` troca só
// `{{proximo_horario}}`; o handoff troca só `{proximo_horario}` e `{nome_atendente}`).
// Variável fora da lista da mensagem chega ao lead como texto cru. Nome da IA e
// empresa não são variáveis: entram como texto, com os valores do Passo 2.
// Arquivo puro (sem alias `@/`): o teste em tests/unit importa direto.

export type QualMensagem = 'foraDoHorario' | 'passarParaEquipe';

export interface Variavel {
  rotulo: string;
  valor: string;
}

export const VARIAVEIS: Record<QualMensagem, readonly Variavel[]> = {
  foraDoHorario: [{ rotulo: 'próximo horário', valor: '{{proximo_horario}}' }],
  passarParaEquipe: [
    { rotulo: 'próximo horário', valor: '{proximo_horario}' },
    { rotulo: 'quem vai te atender', valor: '{nome_atendente}' },
  ],
};

export const LIMITE_DA_MENSAGEM = 500;

/** Texto inicial quando a conta ainda não tem a mensagem salva. Sem nome da IA ou
 *  sem empresa, a forma curta: nunca sobra espaço em branco no lugar do nome. */
export function textoPadrao(qual: QualMensagem, nomes: { ia: string; empresa: string }): string {
  const ia = nomes.ia.trim();
  const empresa = nomes.empresa.trim();
  const completo = ia !== '' && empresa !== '';
  if (qual === 'foraDoHorario') {
    return completo
      ? `Oi! Aqui é a ${ia}, da ${empresa}. Nossa equipe volta {{proximo_horario}}, mas já pode me contar o que procura.`
      : 'Oi! Nossa equipe volta {{proximo_horario}}, mas já pode me contar o que procura.';
  }
  return completo
    ? `Perfeito! Vou te passar para {nome_atendente}, da equipe da ${empresa}. Já já te respondem por aqui.`
    : 'Perfeito! Vou te passar para {nome_atendente}. Já já te respondem por aqui.';
}

/** Insere `valor` entre `inicio` e `fim`. Passaria do limite: não insere. */
export function inserirVariavel(
  texto: string,
  inicio: number,
  fim: number,
  valor: string,
): { texto: string; cursor: number } | null {
  const novo = texto.slice(0, inicio) + valor + texto.slice(fim);
  if (novo.length > LIMITE_DA_MENSAGEM) return null;
  return { texto: novo, cursor: inicio + valor.length };
}

export type Parte = { tipo: 'texto'; texto: string } | { tipo: 'variavel'; rotulo: string };

/** O texto em partes para a prévia: só as variáveis desta mensagem viram pílula. */
export function partesDaPrevia(qual: QualMensagem, texto: string): Parte[] {
  const variaveis = VARIAVEIS[qual];
  const partes: Parte[] = [];
  let resto = texto;
  while (resto !== '') {
    let achou: { pos: number; v: Variavel } | null = null;
    for (const v of variaveis) {
      const pos = resto.indexOf(v.valor);
      if (pos !== -1 && (!achou || pos < achou.pos)) achou = { pos, v };
    }
    if (!achou) {
      partes.push({ tipo: 'texto', texto: resto });
      break;
    }
    if (achou.pos > 0) partes.push({ tipo: 'texto', texto: resto.slice(0, achou.pos) });
    partes.push({ tipo: 'variavel', rotulo: achou.v.rotulo });
    resto = resto.slice(achou.pos + achou.v.valor.length);
  }
  return partes;
}

/** Marcadores no formato de variável (`{x}` ou `{{x}}`) que existem no texto. */
export function variaveisNoTexto(texto: string): string[] {
  return texto.match(/\{\{[a-z_]+\}\}|\{[a-z_]+\}/g) ?? [];
}
