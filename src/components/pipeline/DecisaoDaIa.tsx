import { useEffect, useMemo, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { linhaDaDecisao } from '@/lib/pipeline';
import { lerUltimaDecisaoDaIa, type DecisaoDaIa as Decisao } from '@/services/api';

// D24.2b · contrato item 16: a última decisão da IA sobre o negócio aberto no drawer
// (`ultima_decisao_ia`, só deste negócio). Negócio que a pessoa não vê, sem decisão ou de
// outra empresa volta vazio do banco: "A IA ainda não decidiu nada neste negócio." O motivo
// é texto da IA, mostrado como texto puro.
export function DecisaoDaIa({ dealId, etapas, fuso }: { dealId: string; etapas: ReadonlyMap<string, string>; fuso: string | null }) {
  const [estado, setEstado] = useState<{ carga: 'carregando' } | { carga: 'erro' } | { carga: 'pronto'; decisao: Decisao | null }>({ carga: 'carregando' });
  const [tentativa, setTentativa] = useState(0);

  useEffect(() => {
    let vivo = true;
    setEstado({ carga: 'carregando' });
    lerUltimaDecisaoDaIa([dealId]).then((r) => {
      if (!vivo) return;
      setEstado(r.ok ? { carga: 'pronto', decisao: r.decisoes.find((d) => d.dealId === dealId) ?? null } : { carga: 'erro' });
    });
    return () => {
      vivo = false;
    };
  }, [dealId, tentativa]);

  const linha = useMemo(() => (estado.carga === 'pronto' && estado.decisao ? linhaDaDecisao(estado.decisao, etapas, fuso) : null), [estado, etapas, fuso]);

  return (
    <section aria-labelledby="decisao-da-ia" className="flex flex-col gap-3 border-t border-divisor pt-4">
      <h3 id="decisao-da-ia" className="flex items-center gap-1.5 text-label text-text-faint">
        <Sparkles className="size-3.5" aria-hidden="true" />
        Última decisão da IA
      </h3>
      {estado.carga === 'carregando' && <div aria-busy="true" aria-label="Carregando a decisão da IA" className="h-16 animate-pulse rounded-tile bg-surface-hover" />}
      {estado.carga === 'erro' && (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          <p className="text-body text-text-muted">Não carregou a decisão da IA.</p>
          <Button variant="secondary" size="sm" onClick={() => setTentativa((n) => n + 1)}>
            Tentar de novo
          </Button>
        </div>
      )}
      {estado.carga === 'pronto' && !linha && <p className="text-body text-text-muted">A IA ainda não decidiu nada neste negócio.</p>}
      {linha && (
        <div className="flex flex-col gap-1 rounded-tile border border-divisor bg-field p-3">
          <p className="text-body-strong text-text">{linha.titulo}</p>
          {(linha.etapas || linha.confianca) && (
            <p className="text-small text-text-muted">{[linha.etapas, linha.confianca].filter(Boolean).join(' · ')}</p>
          )}
          {linha.motivo && <p className="mt-1 whitespace-pre-wrap break-words text-small text-text">{linha.motivo}</p>}
          {linha.quando && <p className="mt-1 text-small text-text-faint">{linha.quando}</p>}
        </div>
      )}
    </section>
  );
}
