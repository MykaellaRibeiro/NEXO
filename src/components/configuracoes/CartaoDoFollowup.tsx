import { Repeat } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { erroDoFollowup, fraseDoFollowup, LIMITE_HORAS, LIMITE_TENTATIVAS, numeroDoCampo, type Followup } from '@/lib/configuracoesDaIa';

function LinhaNumerica({ id, rotulo, ajuda, valor, min, max, aoMudar, desligado }: {
  id: string;
  rotulo: string;
  ajuda: string;
  valor: number;
  min: number;
  max: number;
  aoMudar: (n: number) => void;
  desligado: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4 border-t border-divisor pt-4">
      <div className="min-w-0">
        <label htmlFor={id} className="text-body-strong text-text">
          {rotulo}
        </label>
        <p id={`${id}-ajuda`} className="text-small text-text-faint">
          {ajuda}
        </p>
      </div>
      <input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={max}
        step={1}
        disabled={desligado}
        aria-describedby={`${id}-ajuda`}
        value={Number.isNaN(valor) ? '' : valor}
        onChange={(e) => aoMudar(numeroDoCampo(e.target.value))}
        className="h-11 w-[84px] shrink-0 rounded-control border border-border bg-field px-3 text-center text-body-strong tabular-nums text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text disabled:cursor-not-allowed disabled:opacity-50 max-md:text-[16px]"
      />
    </div>
  );
}

// docs/03-FLUXO.md §14 · Atendimento (D18.2a) e docs/design/v15/configuracoes-atendimento:
// ligado, horas (1 a 720), tentativas (1 a 10) e a frase que explica a regra.
export function CartaoDoFollowup({
  carga,
  tentarDeNovo,
  followup,
  aoMudar,
  nomeDaIa,
}: {
  carga: 'carregando' | 'erro' | 'pronto';
  tentarDeNovo: () => void;
  followup: Followup;
  aoMudar: (p: Partial<Followup>) => void;
  nomeDaIa: string;
}) {
  return (
    <section aria-labelledby="cfg-followup" className="vidro flex flex-col gap-4 p-5 max-md:p-4">
      <header className="flex items-start gap-3">
        <span className="flex h-[42px] w-[42px] shrink-0 items-center justify-center rounded-[13px] bg-primary-soft text-primary-text">
          <Repeat className="size-[18px]" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="cfg-followup" className="text-h2 text-text">
            Follow-up
          </h2>
          <p className="text-small text-text-muted">Chamar de novo quem parou de responder.</p>
        </div>
        {carga === 'pronto' && <Switch checked={followup.ligado} onCheckedChange={(ligado) => aoMudar({ ligado })} aria-label="Follow-up ligado" />}
      </header>
      {carga === 'carregando' && <div className="h-32 animate-pulse rounded-tile bg-surface-hover" aria-busy="true" />}
      {carga === 'erro' && (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          <p className="text-body text-text-muted">Não carregou o follow-up.</p>
          <Button variant="secondary" size="sm" onClick={tentarDeNovo}>
            Tentar de novo
          </Button>
        </div>
      )}
      {carga === 'pronto' && (
        <>
          <LinhaNumerica
            id="cfg-followup-horas"
            rotulo="Depois de quantas horas sem resposta"
            ajuda={`De ${LIMITE_HORAS.min} a ${LIMITE_HORAS.max}.`}
            valor={followup.horas}
            min={LIMITE_HORAS.min}
            max={LIMITE_HORAS.max}
            desligado={!followup.ligado}
            aoMudar={(horas) => aoMudar({ horas })}
          />
          <LinhaNumerica
            id="cfg-followup-tentativas"
            rotulo="Quantas tentativas, no máximo"
            ajuda={`De ${LIMITE_TENTATIVAS.min} a ${LIMITE_TENTATIVAS.max}.`}
            valor={followup.tentativas}
            min={LIMITE_TENTATIVAS.min}
            max={LIMITE_TENTATIVAS.max}
            desligado={!followup.ligado}
            aoMudar={(tentativas) => aoMudar({ tentativas })}
          />
          {/* Número fora do limite: a caixa diz o que corrigir (a barra de salvar também). */}
          <p
            className={cn('rounded-tile px-3.5 py-3 text-body', erroDoFollowup(followup) ? 'bg-warning-soft text-warning' : 'vidro-destaque text-text')}
            aria-live="polite"
          >
            {erroDoFollowup(followup) ?? fraseDoFollowup(followup, nomeDaIa)}
          </p>
        </>
      )}
    </section>
  );
}
