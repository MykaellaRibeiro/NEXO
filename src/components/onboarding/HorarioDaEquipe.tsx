import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';

export interface DiaDoHorario {
  weekday: number; // 0 = domingo … 6 = sábado
  opensAt: string | null; // 'HH:MM'
  closesAt: string | null;
  isClosed: boolean;
}

const DIAS = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];
export const ABRE_PADRAO = '08:00';
export const FECHA_PADRAO = '18:00';
export const FUSO_PADRAO = 'America/Sao_Paulo';
// Lista fechada (docs/03-FLUXO.md §4): o banco não valida o nome do fuso.
export const FUSOS = [
  'America/Sao_Paulo',
  'America/Manaus',
  'America/Cuiaba',
  'America/Porto_Velho',
  'America/Rio_Branco',
  'America/Noronha',
  'America/Belem',
  'America/Fortaleza',
  'America/Recife',
  'America/Bahia',
];

/** Sem horário salvo: segunda a sábado, das 08:00 às 18:00. */
export function horarioPadrao(): DiaDoHorario[] {
  return DIAS.map((_, weekday) =>
    weekday === 0
      ? { weekday, opensAt: null, closesAt: null, isClosed: true }
      : { weekday, opensAt: ABRE_PADRAO, closesAt: FECHA_PADRAO, isClosed: false },
  );
}

export const diaInvalido = (d: DiaDoHorario) => !d.isClosed && (!d.opensAt || !d.closesAt || d.closesAt <= d.opensAt);

/** Todos os dias abertos com o mesmo horário? */
export function horarioUniforme(dias: DiaDoHorario[]): boolean {
  const abertos = dias.filter((d) => !d.isClosed);
  return abertos.every((d) => d.opensAt === abertos[0]?.opensAt && d.closesAt === abertos[0]?.closesAt);
}

const BOTAO_DIA =
  'h-[38px] w-[42px] shrink-0 rounded-control border text-body-strong font-bold transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:min-h-touch';

function BotaoDia({ dia, aoAlternar }: { dia: DiaDoHorario; aoAlternar: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={!dia.isClosed}
      onClick={aoAlternar}
      className={cn(BOTAO_DIA, dia.isClosed ? 'border-border-strong bg-field text-text-faint' : 'border-primary bg-primary text-primary-foreground')}
    >
      {DIAS[dia.weekday]}
    </button>
  );
}

function Horas({
  abre,
  fecha,
  aoMudar,
  desabilitado,
  invalido,
  rotulo,
}: {
  abre: string;
  fecha: string;
  aoMudar: (abre: string, fecha: string) => void;
  desabilitado?: boolean;
  invalido?: boolean;
  rotulo: string;
}) {
  const campo = 'h-10 w-[104px] bg-field text-center tabular-nums font-bold';
  return (
    <div className="flex items-center gap-2.5">
      <Input
        type="time"
        step={60}
        value={abre}
        disabled={desabilitado}
        aria-invalid={invalido || undefined}
        aria-label={`Início do horário${rotulo}`}
        onChange={(e) => aoMudar(e.target.value, fecha)}
        className={campo}
      />
      <span className="text-body text-text-muted">às</span>
      <Input
        type="time"
        step={60}
        value={fecha}
        disabled={desabilitado}
        aria-invalid={invalido || undefined}
        aria-label={`Fim do horário${rotulo}`}
        onChange={(e) => aoMudar(abre, e.target.value)}
        className={campo}
      />
    </div>
  );
}

// docs/03-FLUXO.md §4, Passo 3 · "Horário da equipe".
export function HorarioDaEquipe({
  dias,
  aoMudarDias,
  fuso,
  aoMudarFuso,
  porDia,
  aoMudarPorDia,
}: {
  dias: DiaDoHorario[];
  aoMudarDias: (dias: DiaDoHorario[]) => void;
  fuso: string;
  aoMudarFuso: (fuso: string) => void;
  porDia: boolean;
  aoMudarPorDia: (porDia: boolean) => void;
}) {
  const primeiroAberto = dias.find((d) => !d.isClosed);
  const abreComum = primeiroAberto?.opensAt ?? ABRE_PADRAO;
  const fechaComum = primeiroAberto?.closesAt ?? FECHA_PADRAO;
  const fusos = FUSOS.includes(fuso) ? FUSOS : [...FUSOS, fuso];

  const alternar = (weekday: number) =>
    aoMudarDias(
      dias.map((d) =>
        d.weekday !== weekday
          ? d
          : d.isClosed
            ? { ...d, isClosed: false, opensAt: d.opensAt ?? abreComum, closesAt: d.closesAt ?? fechaComum }
            : { ...d, isClosed: true },
      ),
    );

  const mudarHoras = (weekday: number | 'todos', abre: string, fecha: string) =>
    aoMudarDias(dias.map((d) => (weekday === 'todos' ? !d.isClosed : d.weekday === weekday) ? { ...d, opensAt: abre, closesAt: fecha } : d));

  return (
    <div className="flex flex-col gap-3">
      {!porDia && (
        <>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Dias de atendimento">
            {dias.map((d) => (
              <BotaoDia key={d.weekday} dia={d} aoAlternar={() => alternar(d.weekday)} />
            ))}
          </div>
          <Horas
            abre={abreComum}
            fecha={fechaComum}
            rotulo=""
            invalido={dias.some(diaInvalido)}
            aoMudar={(a, f) => mudarHoras('todos', a, f)}
          />
        </>
      )}
      {porDia && (
        <ul className="flex flex-col gap-2">
          {dias.map((d) => (
            <li key={d.weekday} className="flex flex-wrap items-center gap-3">
              <BotaoDia dia={d} aoAlternar={() => alternar(d.weekday)} />
              <Horas
                abre={d.opensAt ?? ''}
                fecha={d.closesAt ?? ''}
                rotulo={` (${DIAS[d.weekday]})`}
                desabilitado={d.isClosed}
                invalido={diaInvalido(d)}
                aoMudar={(a, f) => mudarHoras(d.weekday, a, f)}
              />
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          aria-expanded={porDia}
          onClick={() => aoMudarPorDia(!porDia)}
          className="rounded-sm text-small font-bold text-primary-text underline underline-offset-4 hover:decoration-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:min-h-touch"
        >
          Horário diferente em algum dia
        </button>
        <span className="flex-1" />
        <Select value={fuso} onValueChange={aoMudarFuso}>
          <SelectTrigger aria-label="Fuso horário" className="h-10 w-[220px] bg-field">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {fusos.map((f) => (
              <SelectItem key={f} value={f}>
                {f}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}
