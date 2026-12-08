import { useCallback, useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useAuth } from '@/hooks/useAuth';
import { api, diaNoFuso } from '@/services/api';
import { criarEmpresa, lerEmpresasArquivadas, restaurarEmpresa, type EmpresaArquivada } from '@/services/frente/seletor';

const CAMPO =
  'h-11 w-full rounded-control border border-border bg-field px-3 text-body text-text placeholder:text-text-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:text-[16px]';

const devolverFoco = (voltarPara: HTMLElement | null) => (e: Event) => {
  if (!voltarPara?.isConnected) return;
  e.preventDefault();
  voltarPara.focus();
};

// docs/03-FLUXO.md §1 · "Nova empresa" (só a equipe Wolf; src/components/CreateTenantModal.tsx
// da origin/main): o nome → `create_tenant` → "Empresa "{nome}" criada. Você é o Responsável
// pela conta." e a tela abre já na empresa nova. Quem tranca é a RPC (`is_platform_admin`).
export function ModalNovaEmpresa({ aberto, voltarPara, aoFechar }: { aberto: boolean; voltarPara: HTMLElement | null; aoFechar: () => void }) {
  const { entrarNaEmpresa } = useAuth();
  const [nome, setNome] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [criando, setCriando] = useState(false);
  useEffect(() => {
    if (!aberto) return;
    setNome('');
    setErro(null);
  }, [aberto]);
  const criar = async () => {
    if (!nome.trim()) return setErro('Digite o nome da empresa.');
    setCriando(true);
    setErro(null);
    const r = await criarEmpresa(nome);
    setCriando(false);
    if ('error' in r) return setErro(r.error === 'forbidden' ? 'Só a equipe Wolf cria empresa.' : 'Não deu para criar a empresa. Tente de novo.');
    toast.success(`Empresa "${nome.trim()}" criada. Você é o Responsável pela conta.`);
    aoFechar();
    entrarNaEmpresa(r.id, { nome: nome.trim(), papel: 'owner' });
  };
  return (
    <Dialog open={aberto} onOpenChange={(a) => !a && !criando && aoFechar()}>
      <DialogContent className="w-[calc(100%-32px)] max-w-modal-sm" onCloseAutoFocus={devolverFoco(voltarPara)}>
        <DialogTitle>Nova empresa</DialogTitle>
        <DialogDescription>Você vira o Responsável pela conta e pode convidar o cliente depois.</DialogDescription>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void criar();
          }}
        >
          <label className="flex flex-col gap-1 text-label text-text-muted">
            Nome da empresa
            <input autoFocus value={nome} onChange={(e) => setNome(e.target.value)} placeholder="Ex.: Clínica do João" className={CAMPO} />
          </label>
          <div aria-live="polite" className="empty:hidden">
            {erro && <p className="text-small text-danger">{erro}</p>}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="secondary" disabled={criando} onClick={aoFechar}>
              Cancelar
            </Button>
            <Button type="submit" variant="primary" carregando={criando}>
              {criando ? 'Criando…' : 'Criar empresa'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

// docs/03-FLUXO.md §1 · "Empresas arquivadas" (só a equipe Wolf; src/components/
// ArchivedTenantsModal.tsx da origin/main). Componente próprio, reaproveitável: a Zona de
// risco (D04) abre o mesmo com "Ver empresas arquivadas". Cada uma com o Responsável, quando
// e por quem foi arquivada, e "Restaurar" até 30 dias (depois, só a exclusão definitiva).
// Restaurou: "{nome} restaurada. A IA está desligada e o WhatsApp precisa ser reconectado." e
// a tela abre na empresa. Datas no fuso da empresa ativa (sem fuso, sem a data).
export function ModalEmpresasArquivadas({ aberto, voltarPara, aoFechar }: { aberto: boolean; voltarPara: HTMLElement | null; aoFechar: () => void }) {
  const { entrarNaEmpresa } = useAuth();
  const [lista, setLista] = useState<{ st: 'carregando' } | { st: 'erro' } | { st: 'pronto'; empresas: EmpresaArquivada[] }>({ st: 'carregando' });
  const [fuso, setFuso] = useState<string | null>(null);
  const [restaurando, setRestaurando] = useState<string | null>(null);
  const carregar = useCallback(() => {
    setLista({ st: 'carregando' });
    void lerEmpresasArquivadas().then((r) => setLista('error' in r ? { st: 'erro' } : { st: 'pronto', empresas: r.empresas }));
  }, []);
  useEffect(() => {
    if (!aberto) return;
    carregar();
    api.fetchMarketingSettings().then(
      (s) => setFuso(s.timezone || null),
      () => setFuso(null),
    );
  }, [aberto, carregar]);
  const dia = (iso: string) => {
    if (!fuso) return null;
    const d = diaNoFuso(fuso, new Date(iso));
    return `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`;
  };
  const restaurar = async (t: EmpresaArquivada) => {
    setRestaurando(t.id);
    const r = await restaurarEmpresa(t.id);
    setRestaurando(null);
    if ('error' in r) {
      toast.error(r.error === 'forbidden' ? 'Você não tem permissão para isso.' : 'Não deu para restaurar a empresa. Tente de novo.');
      return carregar();
    }
    toast.success(`${t.nome} restaurada. A IA está desligada e o WhatsApp precisa ser reconectado.`);
    aoFechar();
    entrarNaEmpresa(t.id, { nome: t.nome, papel: 'viewer' });
  };
  return (
    <Dialog open={aberto} onOpenChange={(a) => !a && !restaurando && aoFechar()}>
      <DialogContent className="flex max-h-[85dvh] w-[calc(100%-32px)] sm:max-w-modal-md flex-col" onCloseAutoFocus={devolverFoco(voltarPara)}>
        <DialogTitle>Empresas arquivadas</DialogTitle>
        <DialogDescription>Restaurar vale por 30 dias. Depois, só a exclusão definitiva.</DialogDescription>
        <div aria-label="Lista de empresas arquivadas" className="-mx-1 min-h-0 overflow-y-auto px-1">
          {lista.st === 'carregando' ? (
            <div aria-busy="true" aria-label="Carregando as empresas arquivadas" className="h-20 animate-pulse rounded-tile bg-field" />
          ) : lista.st === 'erro' ? (
            <div role="alert" className="flex flex-wrap items-center gap-2">
              <p className="flex-1 text-body text-text-muted">Não carregou as empresas arquivadas.</p>
              <Button type="button" size="sm" variant="secondary" onClick={carregar}>
                Tentar de novo
              </Button>
            </div>
          ) : lista.empresas.length === 0 ? (
            <p className="text-body text-text-muted">Nenhuma empresa arquivada.</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {lista.empresas.map((t) => {
                const em = dia(t.arquivadaEm);
                const ate = dia(t.excluirApos);
                return (
                  <li key={t.id} className="flex items-start gap-3 rounded-tile border border-border p-3">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-body-strong text-text">{t.nome}</p>
                      <p className="text-small text-text-muted">
                        Responsável: {t.dono ?? 'sem responsável'}
                        {em && ` · arquivada em ${em}`}
                        {t.arquivadaPor && ` por ${t.arquivadaPor}`}
                      </p>
                      <p className="text-small text-text-faint">{t.prontaParaExcluir ? 'Passou de 30 dias: só a exclusão definitiva.' : ate ? `Restaurar até ${ate}.` : 'Ainda dá para restaurar.'}</p>
                    </div>
                    {!t.prontaParaExcluir && (
                      <Button type="button" size="sm" variant="secondary" carregando={restaurando === t.id} disabled={restaurando !== null} onClick={() => void restaurar(t)} aria-label={`Restaurar ${t.nome}`}>
                        {restaurando === t.id ? 'Restaurando…' : 'Restaurar'}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
