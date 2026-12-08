import { useEffect, useState } from 'react';
import { CircleAlert, CircleCheck, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';

export const MINIMO_DO_PLAYBOOK = 100;

export type ResultadoDoPlaybook =
  | { tipo: 'lido'; campos: number; perguntas: number }
  | { tipo: 'demorou' }
  | { tipo: 'falhou' };

// docs/03-FLUXO.md §4, Passo 2 · "Playbook de vendas". Só lê; quem aplica é o passo.
export function PlaybookDeVendas({
  texto,
  aoMudar,
  lendo,
  resultado,
  aoLer,
  idTitulo,
  onde = 'abaixo',
}: {
  texto: string;
  aoMudar: (texto: string) => void;
  lendo: boolean;
  resultado: ResultadoDoPlaybook | null;
  aoLer: () => void;
  idTitulo: string;
  /** Onde ficam os campos preenchidos (F143: em Configurações, nas abas de Sua IA). */
  onde?: string;
}) {
  // Lendo há mais de 10 s: avisa que pode levar até 1 minuto.
  const [demorando, setDemorando] = useState(false);
  useEffect(() => {
    if (!lendo) return setDemorando(false);
    const t = window.setTimeout(() => setDemorando(true), 10_000);
    return () => window.clearTimeout(t);
  }, [lendo]);

  const curto = texto.trim().length < MINIMO_DO_PLAYBOOK;

  return (
    <div className="flex flex-col gap-3 rounded-tile border border-border bg-primary-soft p-4">
      <Textarea
        value={texto}
        onChange={(e) => aoMudar(e.target.value)}
        aria-labelledby={idTitulo}
        aria-describedby="dica-playbook"
        className="min-h-[96px] bg-field"
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" variant="primary" size="sm" carregando={lendo} disabled={curto || lendo} onClick={aoLer}>
          {!lendo && <Sparkles aria-hidden="true" />}
          {lendo ? 'Lendo o playbook…' : 'Ler o playbook'}
        </Button>
        <div id="dica-playbook" aria-live="polite" className="text-small empty:hidden">
          {curto && !lendo && <p className="text-text-faint">Cole o playbook inteiro (mínimo 100 caracteres).</p>}
          {lendo && demorando && <p className="text-text-muted">Pode levar até 1 minuto.</p>}
          {!lendo && resultado?.tipo === 'lido' && (
            <p className="flex items-center gap-2 font-bold text-success">
              <CircleCheck className="size-4 shrink-0" aria-hidden="true" />
              {resultado.perguntas > 0
                ? `Preenchemos ${resultado.campos} campos ${onde} e ${resultado.perguntas} perguntas de qualificação no próximo passo.`
                : `Preenchemos ${resultado.campos} campos ${onde}. Confira e ajuste.`}
            </p>
          )}
          {!lendo && resultado && resultado.tipo !== 'lido' && (
            <p className="flex items-center gap-2 text-danger">
              <CircleAlert className="size-4 shrink-0" aria-hidden="true" />
              {resultado.tipo === 'demorou'
                ? 'O playbook demorou demais. Tente de novo ou preencha os campos.'
                : 'Não conseguimos ler o playbook agora. Preencha os campos ou tente de novo.'}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

// Selo do campo que o playbook preencheu; "Não estava no playbook" onde ele não trouxe nada.
export function DoPlaybook({ visivel, naoVeio }: { visivel: boolean; naoVeio?: boolean }) {
  if (visivel)
    return (
      <p className="mt-1.5">
        <span className="inline-flex h-5 items-center rounded-full bg-primary-soft px-2 text-small font-bold text-primary-text">do playbook</span>
      </p>
    );
  if (naoVeio) return <p className="mt-1.5 text-small text-text-faint">Não estava no playbook.</p>;
  return null;
}
