import { UserMinus } from 'lucide-react';
import { SelectItem } from '@/components/ui/select';
import { SelectSobDemanda } from '@/components/ui/select-sob-demanda';
import { iniciais } from '@/lib/iniciais';
import { dataCurta, nomeDaPessoa, PAPEIS_DO_SELETOR, ROTULO_DO_PAPEL, type Papel } from '@/lib/equipe';
import { cn } from '@/lib/utils';
import type { FuncaoDaEquipe, MembroDaEquipe, TimeDaEquipe } from '@/services/frente/equipe';

const ETIQUETA = 'inline-flex h-[22px] items-center whitespace-nowrap rounded-full px-2 text-[11.5px] font-bold';
const NENHUM = 'nenhum';
const SELETOR = 'h-[30px] w-auto max-w-full gap-1.5 rounded-full border-border bg-field px-2.5 text-[12px] font-bold text-text [@media(pointer:coarse)]:h-touch';

/** D19b · o roteamento da pessoa (a linha de `team_members` casada pelo e-mail). */
export interface RotaDaPessoa {
  /** Sem linha de roteamento: "Roteamento pendente", sem seletor (TeamView.tsx:392 da origin/main). */
  pendente: boolean;
  timeId: string | null;
  funcaoId: string | null;
}

// docs/03-FLUXO.md §13 (D19) · cartão de uma pessoa (referência v15 `equipe-*.html`,
// `.card`): iniciais, nome com "você" e "Equipe Wolf", e-mail, papel e "Entrou em". Na
// linha do dono e na sua, o papel é só etiqueta e não há "Remover" (TeamView.tsx:375 e
// :386 da origin/main); nas outras, só owner e admin mexem (`podeMexer`).
export function CartaoDaPessoa({
  membro,
  souEu,
  podeMexer,
  diaDeEntrada,
  mudando,
  aoMudarPapel,
  aoRemover,
  rota,
  times,
  funcoes,
  podeRotear,
  aoMudarTime,
  aoMudarFuncao,
}: {
  membro: MembroDaEquipe;
  souEu: boolean;
  podeMexer: boolean;
  /** 'AAAA-MM-DD' no fuso da empresa; sem fuso, a data não aparece. */
  diaDeEntrada: string | null;
  mudando: boolean;
  aoMudarPapel: (papel: Papel) => void;
  aoRemover: (botao: HTMLElement) => void;
  rota: RotaDaPessoa;
  times: TimeDaEquipe[];
  funcoes: FuncaoDaEquipe[];
  /** Owner e admin, com a linha de roteamento. */
  podeRotear: boolean;
  aoMudarTime: (timeId: string | null) => void;
  aoMudarFuncao: (funcaoId: string | null) => void;
}) {
  const funcao = funcoes.find((f) => f.id === rota.funcaoId)?.nome ?? null;
  const noTime = times.some((t) => t.id === rota.timeId) ? rota.timeId : null;
  const nome = nomeDaPessoa(membro);
  return (
    <article aria-label={nome} className="flex min-w-0 flex-col gap-2.5 rounded-panel border border-border bg-surface p-3.5 shadow-card">
      <div className="flex items-center gap-2.5">
        <span
          aria-hidden="true"
          className={cn('flex size-[34px] shrink-0 items-center justify-center rounded-full text-[11.5px] font-bold', souEu ? 'bg-primary text-primary-foreground' : 'bg-primary-soft text-primary-text')}
        >
          {iniciais(nome)}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-body-strong text-text">{nome}</span>
            {souEu && <span className={cn(ETIQUETA, 'h-[18px] bg-field px-1.5 text-[10px] text-text-muted')}>você</span>}
            {membro.daWolf && <span className={cn(ETIQUETA, 'h-[18px] bg-primary-soft px-1.5 text-[10px] text-primary-text')}>Equipe Wolf</span>}
          </div>
          {membro.email && membro.email !== nome && <p className="truncate text-small text-text-muted">{membro.email}</p>}
        </div>
        {podeMexer && (
          <button
            type="button"
            aria-label={`Remover ${nome}`}
            onClick={(e) => aoRemover(e.currentTarget)}
            className="flex size-[30px] shrink-0 items-center justify-center rounded-control text-text-faint transition-colors duration-150 ease-out hover:bg-danger-soft hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:size-touch"
          >
            <UserMinus className="size-4" aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {podeMexer ? (
          // F127: os três seletores do cartão montam o Select do Radix só no primeiro uso.
          <SelectSobDemanda
            value={membro.papel}
            onValueChange={(v) => aoMudarPapel(v as Papel)}
            disabled={mudando}
            rotulo={ROTULO_DO_PAPEL[membro.papel]}
            aria-label={`Papel de ${nome}`}
            aria-busy={mudando || undefined}
            className="h-[30px] w-auto gap-1.5 rounded-full border-border bg-field px-2.5 text-[12px] font-bold text-text [@media(pointer:coarse)]:h-touch"
          >
            {PAPEIS_DO_SELETOR.map((p) => (
              <SelectItem key={p} value={p}>
                {ROTULO_DO_PAPEL[p]}
              </SelectItem>
            ))}
          </SelectSobDemanda>
        ) : (
          <span className={cn(ETIQUETA, membro.papel === 'owner' ? 'bg-primary-soft text-primary-text' : 'bg-field text-text-muted')}>{ROTULO_DO_PAPEL[membro.papel]}</span>
        )}
        {diaDeEntrada && <span className="text-small text-text-faint">Entrou em {dataCurta(diaDeEntrada)}</span>}
      </div>
      {rota.pendente ? (
        <span className={cn(ETIQUETA, 'self-start bg-warning-soft text-warning')}>Roteamento pendente</span>
      ) : podeRotear ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <SelectSobDemanda
            value={noTime ?? NENHUM}
            onValueChange={(v) => aoMudarTime(v === NENHUM ? null : v)}
            disabled={mudando}
            rotulo={noTime ? (times.find((t) => t.id === noTime)?.nome ?? '') : 'Colocar num time'}
            aria-label={`Time de ${nome}`}
            className={SELETOR}
          >
            <SelectItem value={NENHUM}>{noTime ? 'Sem time' : 'Colocar num time'}</SelectItem>
            {times.map((t) => (
              <SelectItem key={t.id} value={t.id}>
                {t.nome}
              </SelectItem>
            ))}
          </SelectSobDemanda>
          <SelectSobDemanda
            value={funcao ? (rota.funcaoId as string) : NENHUM}
            onValueChange={(v) => aoMudarFuncao(v === NENHUM ? null : v)}
            disabled={mudando}
            rotulo={funcao ?? 'Sem função'}
            aria-label={`Função de ${nome}`}
            className={SELETOR}
          >
            <SelectItem value={NENHUM}>Sem função</SelectItem>
            {funcoes.map((f) => (
              <SelectItem key={f.id} value={f.id}>
                {f.nome}
              </SelectItem>
            ))}
          </SelectSobDemanda>
        </div>
      ) : (
        <span className={cn(ETIQUETA, 'self-start', funcao ? 'bg-primary-soft text-primary-text' : 'bg-field text-text-muted')}>{funcao ?? 'Sem função'}</span>
      )}
    </article>
  );
}
