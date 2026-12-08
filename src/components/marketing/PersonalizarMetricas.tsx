import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { METRICAS_DA_TELA, type ChaveDeMetrica } from '@/lib/marketing';
import { definirMetricas } from '@/services/frente/marketing';

// e92 (b): "Personalizar métricas" — só a equipe Wolf (a página só monta isto para ela; quem recusa de
// verdade é o banco: `definir_metricas_marketing` confere `plataforma_age_em`). Preferência de exibição
// da empresa: vale para todos que abrem o Marketing. Ao menos uma métrica fica marcada.
export function PersonalizarMetricas({ atuais, aoFechar, aoSalvar }: { atuais: ReadonlySet<ChaveDeMetrica>; aoFechar: () => void; aoSalvar: () => void }) {
  const [marcadas, setMarcadas] = useState<ReadonlySet<ChaveDeMetrica>>(atuais);
  const [salvando, setSalvando] = useState(false);

  const alternar = (c: ChaveDeMetrica) =>
    setMarcadas((m) => {
      const n = new Set(m);
      if (n.has(c)) n.delete(c);
      else n.add(c);
      return n;
    });

  const salvar = async () => {
    if (salvando || marcadas.size === 0) return;
    setSalvando(true);
    const r = await definirMetricas(METRICAS_DA_TELA.map((m) => m.chave).filter((c) => marcadas.has(c)));
    setSalvando(false);
    if ('error' in r) return void toast.error(r.error === 'forbidden' ? 'Só a equipe Wolf escolhe as métricas.' : 'Não foi possível salvar as métricas agora.');
    toast.success('Métricas salvas para esta empresa.');
    aoSalvar();
    aoFechar();
  };

  return (
    <section aria-labelledby="mk-personalizar" className="flex flex-col gap-3 rounded-panel border border-border bg-surface p-5 shadow-card">
      <div>
        <h3 id="mk-personalizar" className="text-body-strong text-text">
          Personalizar métricas
        </h3>
        <p className="text-small text-text-muted">Vale para todos que abrem o Marketing desta empresa. Os números continuam os mesmos; só muda o que aparece.</p>
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {METRICAS_DA_TELA.map((m) => (
          <label key={m.chave} className="flex items-center gap-2 text-body text-text">
            <input type="checkbox" checked={marcadas.has(m.chave)} onChange={() => alternar(m.chave)} className="size-4 accent-[var(--primary)]" />
            {m.rotulo}
          </label>
        ))}
      </div>
      {marcadas.size === 0 && <p className="text-small text-danger">Deixe ao menos uma métrica marcada.</p>}
      <div className="flex gap-2">
        <Button type="button" variant="primary" carregando={salvando} disabled={marcadas.size === 0} onClick={() => void salvar()}>
          Salvar
        </Button>
        <Button type="button" variant="secondary" disabled={salvando} onClick={aoFechar}>
          Cancelar
        </Button>
      </div>
    </section>
  );
}
