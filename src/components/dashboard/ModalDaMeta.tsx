import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { lerValorEmReais, valorNoCampo } from '@/lib/pipeline';

// docs/03-FLUXO.md §5 (D26.1): "Definir meta" / "Ajustar meta" no próprio Dashboard, só
// para owner e admin (`podeConfigurar`). Grava pelo `saveTenantGoal` (o mesmo de
// src/components/Team.tsx:501 da origin/main); quem tranca de verdade é a policy de
// `tenant_goals`, e a recusa (42501) vira texto nosso. Foco preso no modal (Radix), Esc
// fecha e o foco volta ao botão que abriu.
export function ModalDaMeta({
  aberto,
  metaAtual,
  voltarPara,
  aoFechar,
  aoSalvar,
}: {
  aberto: boolean;
  metaAtual: number | null;
  voltarPara: HTMLElement | null;
  aoFechar: () => void;
  /** Devolve o texto do erro, ou null quando salvou. */
  aoSalvar: (valor: number) => Promise<string | null>;
}) {
  const [texto, setTexto] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    if (!aberto) return;
    setTexto(valorNoCampo(metaAtual));
    setErro(null);
  }, [aberto, metaAtual]);

  const salvar = async () => {
    const lido = lerValorEmReais(texto);
    if ('erro' in lido) return setErro(lido.erro);
    if (lido.valor === null) return setErro('Digite o valor da meta.');
    setSalvando(true);
    setErro(null);
    const r = await aoSalvar(lido.valor);
    setSalvando(false);
    if (r) setErro(r);
  };

  return (
    <Dialog open={aberto} onOpenChange={(a) => !a && !salvando && aoFechar()}>
      <DialogContent
        className="w-[calc(100%-32px)] max-w-modal-sm"
        onCloseAutoFocus={(e) => {
          if (!voltarPara?.isConnected) return;
          e.preventDefault();
          voltarPara.focus();
        }}
      >
        <DialogTitle>{metaAtual === null ? 'Definir meta' : 'Ajustar meta'}</DialogTitle>
        <DialogDescription>Quanto a empresa quer faturar por mês, em reais. A meta é do time inteiro e vale todo mês até ser trocada.</DialogDescription>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void salvar();
          }}
          className="flex flex-col gap-4"
        >
          <label className="relative block">
            <span className="sr-only">Meta do mês em reais</span>
            <span aria-hidden="true" className="absolute left-3.5 top-1/2 -translate-y-1/2 text-small font-bold text-text-muted">
              R$
            </span>
            <input
              autoFocus
              inputMode="decimal"
              enterKeyHint="done"
              aria-label="Meta do mês em reais"
              aria-invalid={!!erro}
              aria-describedby={erro ? 'meta-do-mes-erro' : undefined}
              placeholder="120.000,00"
              value={texto}
              onChange={(e) => {
                setTexto(e.target.value);
                setErro(null);
              }}
              className="h-11 w-full rounded-control border border-border bg-field pl-10 pr-3 text-body-strong tabular-nums text-text placeholder:text-text-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:text-[16px]"
            />
          </label>
          <div aria-live="polite" className="empty:hidden">
            {erro && (
              <p id="meta-do-mes-erro" className="text-small text-danger">
                {erro}
              </p>
            )}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="secondary" disabled={salvando} onClick={aoFechar}>
              Cancelar
            </Button>
            <Button type="submit" variant="primary" carregando={salvando} disabled={salvando}>
              {salvando ? 'Salvando…' : 'Salvar meta'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
