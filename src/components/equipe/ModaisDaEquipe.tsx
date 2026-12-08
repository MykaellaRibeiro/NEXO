import { useEffect, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { emailValido, PAPEL_PADRAO_DO_CONVITE, ROTULO_DO_PAPEL, type Papel } from '@/lib/equipe';

const CAMPO =
  'h-11 w-full rounded-control border border-border bg-field px-3 text-body text-text placeholder:text-text-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:text-[16px]';

/** O foco volta ao botão que abriu (o Radix devolveria ao <body> se ele sumir). */
const devolverFoco = (voltarPara: HTMLElement | null) => (e: Event) => {
  if (!voltarPara?.isConnected) return;
  e.preventDefault();
  voltarPara.focus();
};

// docs/03-FLUXO.md §13 (D19) · "Convidar pessoa" (TeamView.tsx:300-335 da origin/main):
// e-mail e papel (abre em Administrador, Team.tsx:533; "Responsável pela conta" só para o
// dono). E-mail inválido não sai: "Digite um email válido.". O erro da Edge fica no modal.
export function ModalConvidar({
  aberto,
  papeis,
  voltarPara,
  aoFechar,
  aoEnviar,
}: {
  aberto: boolean;
  papeis: Papel[];
  voltarPara: HTMLElement | null;
  aoFechar: () => void;
  /** Devolve o texto do erro, ou null quando enviou. */
  aoEnviar: (email: string, papel: Papel) => Promise<string | null>;
}) {
  const [email, setEmail] = useState('');
  const [papel, setPapel] = useState<Papel>(PAPEL_PADRAO_DO_CONVITE);
  const [erro, setErro] = useState<string | null>(null);
  const [enviando, setEnviando] = useState(false);
  useEffect(() => {
    if (!aberto) return;
    setEmail('');
    setPapel(PAPEL_PADRAO_DO_CONVITE);
    setErro(null);
  }, [aberto]);

  const enviar = async () => {
    if (!emailValido(email)) return setErro('Digite um email válido.');
    setEnviando(true);
    setErro(null);
    const r = await aoEnviar(email.trim(), papel);
    setEnviando(false);
    if (r) setErro(r);
  };

  return (
    <Dialog open={aberto} onOpenChange={(a) => !a && !enviando && aoFechar()}>
      <DialogContent className="w-[calc(100%-32px)] max-w-modal-sm" onCloseAutoFocus={devolverFoco(voltarPara)}>
        <DialogTitle>Convidar pessoa</DialogTitle>
        <DialogDescription>A pessoa recebe um e-mail com o convite. Ele vale 7 dias.</DialogDescription>
        <form
          noValidate
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void enviar();
          }}
        >
          <label className="flex flex-col gap-1 text-label text-text-muted">
            E-mail
            <input autoFocus type="email" inputMode="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="pessoa@example.com" className={CAMPO} />
          </label>
          <div className="flex flex-col gap-1 text-label text-text-muted">
            <span id="papel-do-convite">Papel</span>
            <Select value={papel} onValueChange={(v) => setPapel(v as Papel)}>
              <SelectTrigger aria-labelledby="papel-do-convite" className="h-11 rounded-control border-border bg-field text-body text-text">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {papeis.map((p) => (
                  <SelectItem key={p} value={p}>
                    {ROTULO_DO_PAPEL[p]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div aria-live="polite" className="empty:hidden">
            {erro && <p className="text-small text-danger">{erro}</p>}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="secondary" disabled={enviando} onClick={aoFechar}>
              Cancelar
            </Button>
            <Button type="submit" variant="primary" carregando={enviando}>
              {enviando ? 'Enviando…' : 'Enviar convite'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
