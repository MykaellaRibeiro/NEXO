// docs/03-FLUXO.md §14: o resumo do bloco "Horário da equipe" na tela de Configurações.
// Arquivo puro (sem alias `@/`): o teste em tests/unit importa direto.

export interface DiaResumido {
  weekday: number; // 0 = domingo … 6 = sábado
  opensAt: string | null;
  closesAt: string | null;
  isClosed: boolean;
}

const NOMES = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
// A semana do resumo começa na segunda: "Seg a sáb", não "Dom, seg a sex".
const ORDEM = [1, 2, 3, 4, 5, 6, 0];

const maiuscula = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
/** "08:00" → "8h"; "08:30" → "8h30". */
const hora = (hhmm: string) => {
  const [h, m] = hhmm.split(':');
  return `${Number(h)}h${m === '00' ? '' : m}`;
};

/** "Seg a sáb · 8h às 18h"; dias soltos: "Seg, qua e sex · 8h às 12h"; horas
 *  diferentes entre os dias: "Horário por dia"; tudo fechado: "Sem horário da equipe". */
export function resumoDoHorario(dias: DiaResumido[]): string {
  const abertos = ORDEM.map((w) => dias.find((d) => d.weekday === w)).filter(
    (d): d is DiaResumido => !!d && !d.isClosed && !!d.opensAt && !!d.closesAt,
  );
  if (abertos.length === 0) return 'Sem horário da equipe';
  const [primeiro] = abertos;
  if (abertos.some((d) => d.opensAt !== primeiro.opensAt || d.closesAt !== primeiro.closesAt)) return 'Horário por dia';

  const posicoes = abertos.map((d) => ORDEM.indexOf(d.weekday));
  const seguidos = posicoes.every((p, i) => i === 0 || p === posicoes[i - 1] + 1);
  const nomes = abertos.map((d) => NOMES[d.weekday]);
  const quando =
    nomes.length === 1
      ? nomes[0]
      : seguidos
        ? `${nomes[0]} a ${nomes[nomes.length - 1]}`
        : `${nomes.slice(0, -1).join(', ')} e ${nomes[nomes.length - 1]}`;
  return `${maiuscula(quando)} · ${hora(primeiro.opensAt!)} às ${hora(primeiro.closesAt!)}`;
}
