import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { horaNoFuso } from '@/lib/datasDaConversa';
import { diaNoFuso, instanteNoFuso, type TenantActivity } from '@/services/api';

export const CAMPO_DA_ATIVIDADE =
  'h-11 w-full rounded-control border border-border bg-field px-3 text-body text-text placeholder:text-text-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:text-[16px]';

export const devolverFoco = (voltarPara: HTMLElement | null) => (e: Event) => {
  if (!voltarPara?.isConnected) return;
  e.preventDefault();
  voltarPara.focus();
};

// "Reagendar atividade" (src/pages/Activities.tsx:127-150 e 262-288 da origin/main): dia e
// horário NO FUSO DA EMPRESA viram o instante (`instanteNoFuso`); começa no que está
// marcado (sem data: hoje às 09:00). Quem grava e desfaz se o banco recusar é o hook.
export function ModalReagendar({
  atividade,
  fuso,
  voltarPara,
  aoFechar,
  aoSalvar,
}: {
  atividade: TenantActivity | null;
  fuso: string;
  voltarPara: HTMLElement | null;
  aoFechar: () => void;
  aoSalvar: (quando: string) => Promise<boolean>;
}) {
  const [dia, setDia] = useState('');
  const [hora, setHora] = useState('09:00');
  const [salvando, setSalvando] = useState(false);
  useEffect(() => {
    if (!atividade) return;
    const base = atividade.scheduledAt;
    setDia(base ? diaNoFuso(fuso, new Date(base)) : diaNoFuso(fuso));
    setHora(base ? horaNoFuso(base, fuso) : '09:00');
  }, [atividade, fuso]);
  const valido = /^\d{4}-\d{2}-\d{2}$/.test(dia) && /^\d{2}:\d{2}$/.test(hora);
  return (
    <Dialog open={!!atividade} onOpenChange={(a) => !a && !salvando && aoFechar()}>
      <DialogContent className="w-[calc(100%-32px)] max-w-modal-sm" onCloseAutoFocus={devolverFoco(voltarPara)}>
        <DialogTitle>Reagendar atividade</DialogTitle>
        <DialogDescription className="line-clamp-2">{atividade?.title}</DialogDescription>
        <form
          className="flex flex-col gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!valido || salvando) return;
            setSalvando(true);
            const ok = await aoSalvar(instanteNoFuso(dia, hora, fuso));
            setSalvando(false);
            if (ok) aoFechar();
          }}
        >
          <div className="grid grid-cols-[1fr_auto] gap-3">
            <label className="flex flex-col gap-1 text-label text-text-muted">
              Dia
              <input type="date" required value={dia} onChange={(e) => setDia(e.target.value)} className={CAMPO_DA_ATIVIDADE} />
            </label>
            <label className="flex flex-col gap-1 text-label text-text-muted">
              Horário
              <input type="time" required value={hora} onChange={(e) => setHora(e.target.value)} className={`${CAMPO_DA_ATIVIDADE} w-[120px]`} />
            </label>
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="secondary" disabled={salvando} onClick={aoFechar}>
              Cancelar
            </Button>
            <Button type="submit" variant="primary" disabled={!valido} carregando={salvando}>
              {salvando ? 'Salvando…' : 'Salvar'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
