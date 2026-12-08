import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api } from '@/services/api';

type Motivo = Awaited<ReturnType<typeof api.fetchDealLostReasons>>[number];

// docs/03-FLUXO.md §7: "Marcar como perdido" pede o motivo, da lista da empresa
// (`fetchDealLostReasons`); o banco recusa perda sem motivo.
export function ModalPerdido({
  nome,
  aberto,
  aoFechar,
  aoConfirmar,
}: {
  nome: string;
  aberto: boolean;
  aoFechar: () => void;
  // Devolve o texto do erro, ou null quando deu certo.
  aoConfirmar: (motivoId: string) => Promise<string | null>;
}) {
  const [motivos, setMotivos] = useState<Motivo[] | null>(null);
  const [erroDeCarga, setErroDeCarga] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const [escolhido, setEscolhido] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    if (!aberto) return;
    let vivo = true;
    setEscolhido('');
    setErro(null);
    setErroDeCarga(false);
    setMotivos(null);
    api.fetchDealLostReasons().then(
      (m) => vivo && setMotivos(m),
      () => vivo && setErroDeCarga(true),
    );
    return () => {
      vivo = false;
    };
  }, [aberto, tentativa]);

  const confirmar = async () => {
    if (!escolhido) return;
    setSalvando(true);
    setErro(null);
    const r = await aoConfirmar(escolhido);
    setSalvando(false);
    if (r) setErro(r);
  };

  return (
    <Dialog open={aberto} onOpenChange={(a) => !a && !salvando && aoFechar()}>
      <DialogContent aria-describedby={undefined} className="max-w-modal-sm">
        <DialogTitle>Por que perdeu?</DialogTitle>
        <p className="-mt-2 text-body text-text-muted">{nome}</p>
        {erroDeCarga ? (
          <div role="alert" className="flex flex-wrap items-center gap-3">
            <p className="text-body text-text-muted">Não carregou os motivos.</p>
            <Button variant="secondary" size="sm" onClick={() => setTentativa((n) => n + 1)}>
              Tentar de novo
            </Button>
          </div>
        ) : motivos === null ? (
          <div className="h-10 animate-pulse rounded-control bg-surface-hover" aria-busy="true" />
        ) : motivos.length === 0 ? (
          <p className="text-body text-text-muted">
            Nenhum motivo cadastrado. Cadastre em{' '}
            <Link to="/configuracoes/conta" className="font-bold text-primary-text underline underline-offset-4">
              Configurações › Vendas e conta
            </Link>
            .
          </p>
        ) : (
          <Select value={escolhido} onValueChange={setEscolhido}>
            <SelectTrigger aria-label="Motivo da perda" className="h-10 bg-field">
              <SelectValue placeholder="Escolha o motivo" />
            </SelectTrigger>
            <SelectContent>
              {motivos.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <div aria-live="polite" className="empty:hidden">
          {erro && <p className="text-small text-danger">{erro}</p>}
        </div>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" disabled={salvando} onClick={aoFechar}>
            Cancelar
          </Button>
          <Button variant="danger" carregando={salvando} disabled={!escolhido || salvando} onClick={() => void confirmar()}>
            {salvando ? 'Salvando…' : 'Marcar como perdido'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
