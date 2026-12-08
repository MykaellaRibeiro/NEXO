import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CircleCheck, CircleX, RefreshCw, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useAuth } from '@/hooks/useAuth';
import { guardarDaEmpresa, type DaEmpresa } from '@/lib/porEmpresa';
import { cn } from '@/lib/utils';
import { lerVerificacao, type EstadoDaVerificacao, type ItemDaVerificacao, type Verificacao } from '@/services/frente/verificacao';

// F182 · docs/03-FLUXO.md §4 (passo Testar) e §14 (Configurações → Verificação): a lista da Edge
// `health-check`, igual ao passo Verificação do onboarding da main (StepVerification.tsx). Cada
// item com o estado e, quando falta, onde resolver. As frases são fixas, pelo item e pelo estado;
// nada do texto da Edge aparece. Não bloqueia nada (na main, `verificationPassed` não é lido:
// OnboardingWizard.tsx:212 e 1052). Uma leitura por empresa: a troca relê e a resposta atrasada
// da anterior não entra (CX1511).

type Onde = 'onboarding' | 'configuracoes';
const ROTULO: Record<ItemDaVerificacao, string> = {
  anthropic_api_key: 'Chave de IA',
  nina_settings: 'Configurações da empresa',
  pipeline_stages: 'Etapas do funil',
  whatsapp: 'WhatsApp',
  identity: 'Identidade',
  agent_prompt: 'Instruções da IA',
  teams: 'Equipes',
  tag_definitions: 'Etiquetas',
  business_hours: 'Horário da equipe',
};
const FALTA: Record<ItemDaVerificacao, string> = {
  anthropic_api_key: 'Não configurada. Fale com a Wolf.',
  nina_settings: 'Não encontradas. Fale com a Wolf.',
  pipeline_stages: 'Nenhuma etapa.',
  whatsapp: 'Não conectado.',
  identity: 'Falta o nome da empresa ou da IA.',
  agent_prompt: 'Faltam as instruções.',
  teams: 'Nenhuma equipe.',
  tag_definitions: 'Nenhuma etiqueta.',
  business_hours: 'Não configurado.',
};
/** Onde resolver cada item. No onboarding, só o que se resolve nos passos (o resto das rotas
 *  levaria de volta ao onboarding); a Chave de IA e as configurações da empresa são da Wolf. */
const RESOLVER: Record<Onde, Partial<Record<ItemDaVerificacao, string>>> = {
  onboarding: { identity: '/onboarding/ia', agent_prompt: '/onboarding/ia', business_hours: '/onboarding/atendimento' },
  configuracoes: {
    pipeline_stages: '/pipeline',
    whatsapp: '/configuracoes/whatsapp',
    identity: '/configuracoes/ia/identidade',
    agent_prompt: '/configuracoes/ia/identidade',
    teams: '/equipe',
    business_hours: '/configuracoes/atendimento/horario',
  },
};
/** O resumo da main (StepVerification.tsx:160-187), pelo estado geral. */
const RESUMO: Record<EstadoDaVerificacao, { titulo: string; frase: string }> = {
  ok: { titulo: 'Sistema totalmente configurado!', frase: 'Você está pronto para começar a usar o sistema.' },
  aviso: { titulo: 'Sistema funcional com pendências', frase: 'Algumas configurações opcionais estão pendentes.' },
  falta: { titulo: 'Configuração necessária', frase: 'Complete os itens em vermelho para o sistema funcionar.' },
};

type Carga = { carga: 'carregando' } | { carga: 'erro'; proibido: boolean } | { carga: 'pronto'; verificacao: Verificacao };

function Icone({ estado, className }: { estado: EstadoDaVerificacao; className?: string }) {
  if (estado === 'ok') return <CircleCheck className={cn('text-success', className)} aria-hidden="true" />;
  if (estado === 'aviso') return <TriangleAlert className={cn('text-warning', className)} aria-hidden="true" />;
  return <CircleX className={cn('text-danger', className)} aria-hidden="true" />;
}

export function ListaDaVerificacao({ onde }: { onde: Onde }) {
  const { tenant } = useAuth();
  const empresa = tenant?.tenantId ?? '';
  const empresaAtiva = useRef(empresa);
  empresaAtiva.current = empresa;
  const [lido, setLido] = useState<DaEmpresa<Carga> | null>(null);
  const carga: Carga = lido && lido.empresa === empresa ? lido.valor : { carga: 'carregando' };

  const verificar = useCallback(async () => {
    const deQuem = empresa;
    if (!deQuem) return;
    setLido({ empresa: deQuem, valor: { carga: 'carregando' } });
    const r = await lerVerificacao(deQuem);
    const valor: Carga = 'error' in r ? { carga: 'erro', proibido: r.error === 'forbidden' } : { carga: 'pronto', verificacao: r.verificacao };
    setLido((g) => guardarDaEmpresa(g, { empresa: deQuem, valor }, empresaAtiva.current));
  }, [empresa]);

  useEffect(() => {
    void verificar();
  }, [verificar]);

  const resumo = carga.carga === 'pronto' ? RESUMO[carga.verificacao.geral] : null;
  return (
    <div className="flex flex-col gap-3" aria-busy={carga.carga === 'carregando'}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div aria-live="polite" className="min-h-[44px] min-w-0 flex-1">
          {resumo && carga.carga === 'pronto' && (
            <>
              <p className="flex items-center gap-2 text-body-strong text-text">
                <Icone estado={carga.verificacao.geral} className="size-4 shrink-0" />
                {resumo.titulo}
              </p>
              <p className="text-small text-text-muted">{resumo.frase}</p>
            </>
          )}
          {carga.carga === 'erro' && (
            <p role="alert" className="text-body text-text-muted">
              {carga.proibido ? 'Você não tem permissão para ver a verificação.' : 'Não deu para verificar agora.'}
            </p>
          )}
          {carga.carga === 'carregando' && <span className="block h-5 w-56 animate-pulse rounded-sm bg-surface-hover" aria-hidden="true" />}
        </div>
        <Button variant="secondary" size="sm" disabled={carga.carga === 'carregando'} onClick={() => void verificar()}>
          <RefreshCw aria-hidden="true" />
          {carga.carga === 'erro' ? 'Tentar de novo' : 'Verificar de novo'}
        </Button>
      </div>
      {carga.carga === 'carregando' && (
        <ul className="flex flex-col" aria-hidden="true">
          {Array.from({ length: 6 }, (_, i) => (
            <li key={i} className="flex h-11 items-center gap-3 border-t border-divisor first:border-t-0">
              <span className="size-4 animate-pulse rounded-full bg-surface-hover" />
              <span className="h-4 w-40 animate-pulse rounded-sm bg-surface-hover" />
            </li>
          ))}
        </ul>
      )}
      {carga.carga === 'pronto' && (
        <ul className="flex flex-col" aria-label="Itens da verificação">
          {carga.verificacao.itens.map(({ item, estado }) => {
            const para = estado === 'ok' ? undefined : RESOLVER[onde][item];
            return (
              <li key={item} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 border-t border-divisor py-2 first:border-t-0">
                <Icone estado={estado} className="size-4 shrink-0" />
                <span className="min-w-[8rem] flex-1 text-body text-text">{ROTULO[item]}</span>
                {/* O estado e o "Resolver" juntos, à direita; sem espaço, descem juntos para a linha de baixo. */}
                <span className="ml-auto flex items-center justify-end gap-3 text-right">
                  <span className={cn('text-small font-bold', estado === 'ok' ? 'text-text-muted' : estado === 'aviso' ? 'text-warning' : 'text-danger')}>
                    {estado === 'ok' ? 'Ok' : FALTA[item]}
                  </span>
                  {para && (
                    <Link
                      to={para}
                      className="shrink-0 rounded-sm text-small font-bold text-primary-text underline underline-offset-4 hover:decoration-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:py-2"
                      aria-label={`Resolver: ${ROTULO[item]}`}
                    >
                      Resolver
                    </Link>
                  )}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
