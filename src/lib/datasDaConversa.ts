// Datas no Atendimento (pedido da cliente Cliente E, 13/11): separadores de dia na
// conversa, como no WhatsApp ("Hoje", "Ontem", dia da semana nos últimos 7 dias,
// depois "12/11/2026"), e hora/data da última mensagem na lista — tudo no FUSO DA
// EMPRESA. Sem o fuso da empresa NÃO se calcula rótulo nenhum (estado neutro:
// sem separador, sem hora) — nunca o fuso do navegador (Codex R7 item 3).
// Módulo sem import de propósito: o teste roda no Deno.

// F127 · Criar um Intl.DateTimeFormat com fuso é caro (200 linhas: 85 ms criando, 1 ms
// reaproveitando, na mesa; o Lighthouse ainda põe a CPU 4× mais lenta) e a lista do Atendimento
// pedia 2 ou 3 por linha a cada render. Um formatador por fuso, criado na primeira vez.
const DIA = new Map<string, Intl.DateTimeFormat>();
const HORA = new Map<string, Intl.DateTimeFormat>();

/** O dia (AAAA-MM-DD) de um instante, no fuso da empresa. */
export function diaNoFuso(iso: string | Date, fuso: string): string {
  let f = DIA.get(fuso);
  if (!f) DIA.set(fuso, (f = new Intl.DateTimeFormat('en-CA', { timeZone: fuso, year: 'numeric', month: '2-digit', day: '2-digit' })));
  return f.format(new Date(iso));
}

/** "HH:MM" de um instante, no fuso da empresa. */
export function horaNoFuso(iso: string | Date, fuso: string): string {
  let f = HORA.get(fuso);
  if (!f) HORA.set(fuso, (f = new Intl.DateTimeFormat('pt-BR', { timeZone: fuso, hour: '2-digit', minute: '2-digit' })));
  return f.format(new Date(iso));
}

/** Dias inteiros entre dois dias AAAA-MM-DD (b − a). */
function diasEntre(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

const SEMANA = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];

/** Rótulo do separador de um dia (AAAA-MM-DD), contado a partir de hoje no fuso. */
export function rotuloDoDia(dia: string, hoje: string): string {
  const atras = diasEntre(dia, hoje);
  if (atras === 0) return 'Hoje';
  if (atras === 1) return 'Ontem';
  if (atras > 1 && atras < 7) return SEMANA[new Date(`${dia}T12:00:00Z`).getUTCDay()];
  const [a, m, d] = dia.split('-');
  return `${d}/${m}/${a}`;
}

/** Lista de conversas: a hora se a última mensagem é de hoje; senão a data. */
export function horaOuDataDaLista(iso: string, fuso: string, agora: Date): string {
  const dia = diaNoFuso(iso, fuso);
  if (dia === diaNoFuso(agora, fuso)) return horaNoFuso(iso, fuso);
  const [a, m, d] = dia.split('-');
  return `${d}/${m}/${a}`;
}

export type SeparadorDeDia = { kind: 'day'; id: string; label: string };

/** As mensagens em ordem de envio (fora de ordem pelo realtime ou pela página
 *  anterior) com um separador antes do primeiro item de cada dia. Sem `sentAt`,
 *  a mensagem fica no fim, na ordem em que veio, sem abrir dia novo. Sem o fuso
 *  da empresa (`null`): só a ordem, sem separador nenhum. */
export function comSeparadoresDeDia<T extends { sentAt?: string }>(mensagens: T[], fuso: string | null, agora: Date): (T | SeparadorDeDia)[] {
  const ordenadas = mensagens
    .map((m, i) => ({ m, i, t: m.sentAt ? Date.parse(m.sentAt) : NaN }))
    .sort((a, b) => {
      const sa = Number.isFinite(a.t), sb = Number.isFinite(b.t);
      if (sa && sb) return a.t - b.t || a.i - b.i;
      if (sa !== sb) return sa ? -1 : 1;
      return a.i - b.i;
    });
  if (!fuso) return ordenadas.map(({ m }) => m);
  const hoje = diaNoFuso(agora, fuso);
  const saida: (T | SeparadorDeDia)[] = [];
  let diaAtual: string | null = null;
  for (const { m } of ordenadas) {
    if (m.sentAt && Number.isFinite(Date.parse(m.sentAt))) {
      const dia = diaNoFuso(m.sentAt, fuso);
      if (dia !== diaAtual) {
        saida.push({ kind: 'day', id: `dia-${dia}`, label: rotuloDoDia(dia, hoje) });
        diaAtual = dia;
      }
    }
    saida.push(m);
  }
  return saida;
}
