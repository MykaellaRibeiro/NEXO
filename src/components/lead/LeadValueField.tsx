import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { salvarValorDoDeal, semValor } from '@/lib/valorDoDeal';

/**
 * "Valor" do painel do lead no Atendimento (AT-1 parte 2): o `deals.value` do
 * deal aberto da conversa, em reais. Grava ao sair do campo ou no Enter, pelo
 * `api.updateDeal` (RLS: owner/admin em todo deal, agent só no que vê).
 * Quem não pode trabalhar deal (viewer) não recebe este campo: o painel mostra
 * só o texto. Esconder é só tela; quem tranca é a RLS.
 */
// `deals.value` tem default 0 no banco: 0 e "sem valor" como null (o painel
// antigo mostrava "—" para os dois).
const paraTexto = (v: number | null) =>
  v == null || semValor(v) ? '' : v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

interface LeadValueFieldProps {
  dealId: string;
  value: number | null;
  /** Só depois que o banco confirmou a linha gravada. */
  onSaved: (value: number | null) => void;
}

export function LeadValueField({ dealId, value, onSaved }: LeadValueFieldProps) {
  const [texto, setTexto] = useState(paraTexto(value));
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  useEffect(() => { setTexto(paraTexto(value)); setErro(null); }, [dealId, value]);

  const salvar = async () => {
    if (salvando || texto === paraTexto(value)) { setErro(null); return; }
    setSalvando(true);
    const r = await salvarValorDoDeal(dealId, texto);
    setSalvando(false);
    if ('erro' in r && r.noCampo) { setErro(r.erro); return; }
    if ('erro' in r) {
      // 0 linhas (RLS) ou falha: nunca "salvo"; volta o valor que o banco tem.
      toast.error(r.erro);
      setTexto(paraTexto(value));
      setErro(null);
      return;
    }
    setErro(null);
    setTexto(paraTexto(r.valor));
    onSaved(r.valor);
    toast.success('Valor salvo');
  };

  return (
    <>
      <div className="flex items-baseline gap-1">
        <span className="font-mono text-[11px] text-[hsl(var(--screen-text-tertiary))]">R$</span>
        <input
          aria-label="Valor da venda em reais"
          aria-invalid={erro ? true : undefined}
          inputMode="decimal"
          placeholder="—"
          value={texto}
          disabled={salvando}
          onChange={(e) => { setTexto(e.target.value); setErro(null); }}
          onBlur={salvar}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
            if (e.key === 'Escape') { setTexto(paraTexto(value)); setErro(null); }
          }}
          className="w-full min-w-0 bg-transparent font-mono text-[13px] font-bold tabular-nums text-[hsl(var(--screen-text-strong))] outline-none placeholder:text-[hsl(var(--screen-text-tertiary))]"
        />
      </div>
      {erro ? <span role="alert" className="text-[11px] text-[hsl(var(--screen-warning))]">{erro}</span> : null}
    </>
  );
}

export default LeadValueField;
