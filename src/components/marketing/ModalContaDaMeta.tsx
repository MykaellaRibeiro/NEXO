import { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { conectarContaDaMeta, lerContasDaMeta } from '@/services/frente/marketing';
import type { MetaAdAccount, MetaAdAccountsPage, MetaClaimErrorCode, MetaFunctionErrorCode } from '@/types';
import { cn } from '@/lib/utils';

// "Conta de anúncios da Meta" (src/components/MetaAdAccountModal.tsx da origin/main), só para a
// equipe Wolf (W06: conectar conta é da Wolf; quem tranca é a RPC `connect_meta_ad_account`):
// as contas que o token da plataforma enxerga (`meta-list-adaccounts`, até 100, sem página),
// filtro por nome ou id, e "Salvar conta". As frases de erro são as da main (para a Wolf).
// Carregado sob demanda: só a Wolf abre.

// Frases de MetaAdAccountModal.tsx:52-95 da origin/main.
const ERRO_AO_LISTAR: Record<MetaFunctionErrorCode, string> = {
  meta_token_missing:
    'Nenhum token da Meta para esta empresa: o override do tenant está vazio e a plataforma não tem chave configurada. É configuração no servidor — tentar de novo não muda nada.',
  forbidden:
    'Sem permissão para listar as contas desta empresa. A checagem de filiação é feita no servidor, e ela não passou para o seu usuário neste workspace.',
  tenant_id_missing:
    'A consulta foi enviada sem empresa. Selecione a empresa ativa e abra este modal de novo.',
  settings_read_failed:
    'O servidor não conseguiu ler as configurações desta empresa. O detalhe está no log da function.',
  meta_error:
    'A Meta recusou a consulta. O corpo completo fica no log da function — a mensagem dela não sobe para cá porque ecoa o token enviado.',
  meta_unreachable:
    'Não foi possível alcançar a Meta. É falha de rede entre o servidor e a Graph API: tentar de novo faz sentido.',
  meta_resposta_invalida:
    'A Meta respondeu 200 com um corpo que não dá para usar. Isto NÃO significa "nenhuma conta": não sabemos quais contas existem.',
  method_not_allowed:
    'A function recusou o método da chamada. É defeito de código, não configuração.',
  internal_error:
    'Erro inesperado dentro da function. O detalhe está no log dela.',
  contrato_invalido:
    'A function respondeu 200 com um corpo fora do contrato (sem `count` ou sem `truncated`). Nada foi assumido como lista completa.',
  desconhecido:
    'A consulta falhou e o corpo do erro não pôde ser lido. Veja o console e o log da function.',
};
const ERRO_AO_GRAVAR: Record<MetaClaimErrorCode, string> = {
  ad_account_already_set:
    'A conta desta empresa já está definida.',
  forbidden:
    'Você não tem permissão para definir a conta desta empresa: é preciso ser owner ou admin dela. A checagem é feita no servidor.',
  ad_account_id_invalid:
    'O id da conta veio fora do formato esperado (`act_` seguido de número). Nada foi gravado.',
  tenant_id_missing:
    'A chamada foi enviada sem empresa. Selecione a empresa ativa e tente de novo.',
  tenant_settings_not_found:
    'Esta empresa não tem linha de configuração no banco — é falha de provisionamento, não de preenchimento. Chame o suporte.',
  divergencia:
    'O banco confirmou uma conta DIFERENTE da que você escolheu. Nada foi assumido como salvo: recarregue e confira qual conta está valendo antes de tentar de novo.',
  desconhecido:
    'A gravação falhou e o erro não tem nome conhecido. O detalhe está no console.',
};

const devolverFoco = (voltarPara: HTMLElement | null) => (e: Event) => {
  if (!voltarPara?.isConnected) return;
  e.preventDefault();
  voltarPara.focus();
};

type Carga = { st: 'carregando' } | { st: 'erro'; texto: string } | { st: 'travada' } | { st: 'pronto'; pagina: MetaAdAccountsPage };

export default function ModalContaDaMeta({ aberto, voltarPara, aoFechar, aoSalvar }: { aberto: boolean; voltarPara: HTMLElement | null; aoFechar: () => void; aoSalvar: () => void }) {
  const [carga, setCarga] = useState<Carga>({ st: 'carregando' });
  const [filtro, setFiltro] = useState('');
  const [escolhida, setEscolhida] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const carregar = useCallback(async () => {
    setCarga({ st: 'carregando' });
    setErro(null);
    const r = await lerContasDaMeta();
    if (r.status === 'ok') setCarga({ st: 'pronto', pagina: r.page });
    else if (r.status === 'travada') setCarga({ st: 'travada' });
    else setCarga({ st: 'erro', texto: ERRO_AO_LISTAR[r.code] + (r.httpStatus !== null ? ` (HTTP ${r.httpStatus})` : '') });
  }, []);
  useEffect(() => {
    if (!aberto) return;
    setFiltro('');
    setEscolhida(null);
    void carregar();
  }, [aberto, carregar]);

  const lista = useMemo<MetaAdAccount[]>(() => {
    if (carga.st !== 'pronto') return [];
    const q = filtro.trim().toLowerCase();
    return q ? carga.pagina.accounts.filter((a) => (a.name ?? '').toLowerCase().includes(q) || (a.id ?? '').toLowerCase().includes(q)) : carga.pagina.accounts;
  }, [carga, filtro]);

  const salvar = async () => {
    if (!escolhida) return;
    setSalvando(true);
    setErro(null);
    const r = await conectarContaDaMeta(escolhida);
    setSalvando(false);
    if (r.status === 'ok') {
      toast.success('Conta de anúncios definida');
      aoFechar();
      aoSalvar();
      return;
    }
    if (r.code === 'ad_account_already_set') {
      setCarga({ st: 'travada' });
      toast.info('A conta desta empresa já estava definida');
      return;
    }
    setErro(ERRO_AO_GRAVAR[r.code] ?? ERRO_AO_GRAVAR.desconhecido);
  };

  return (
    <Dialog open={aberto} onOpenChange={(a) => !a && !salvando && aoFechar()}>
      <DialogContent className="flex max-h-[85dvh] w-[calc(100%-32px)] sm:max-w-modal-md flex-col" onCloseAutoFocus={devolverFoco(voltarPara)}>
        <DialogTitle>Conta de anúncios da Meta</DialogTitle>
        <DialogDescription>É esta conta que a sincronização lê.</DialogDescription>
        {carga.st === 'carregando' ? (
          <div aria-busy="true" aria-label="Consultando a Meta" className="h-24 animate-pulse rounded-tile bg-field" />
        ) : carga.st === 'erro' ? (
          <div role="alert" className="flex flex-col gap-2 rounded-tile bg-danger-soft p-3">
            <p className="text-small text-danger">{carga.texto}</p>
            <Button type="button" size="sm" variant="secondary" className="self-end" onClick={() => void carregar()}>
              Tentar de novo
            </Button>
          </div>
        ) : carga.st === 'travada' ? (
          <div className="rounded-tile border border-border p-3">
            <p className="text-body-strong text-text">Conta já definida para esta empresa</p>
            <p className="text-small text-text-muted">A escolha é única e já foi feita. Trocar a conta depois disso é uma operação da Wolf, feita direto no banco.</p>
          </div>
        ) : (
          <>
            <label className="flex h-10 items-center gap-2 rounded-control border border-border bg-field px-3 focus-within:ring-2 focus-within:ring-primary-text">
              <Search className="size-4 shrink-0 text-text-faint" aria-hidden="true" />
              <span className="sr-only">Filtrar por nome ou id</span>
              <input
                autoFocus
                value={filtro}
                onChange={(e) => setFiltro(e.target.value)}
                placeholder="Filtrar por nome ou id"
                className="min-w-0 flex-1 bg-transparent text-body text-text outline-none placeholder:text-text-faint max-md:text-[16px]"
              />
            </label>
            {carga.pagina.truncated ? (
              <p className="rounded-tile bg-warning-soft px-3 py-2 text-small text-warning">
                Mostrando as primeiras {carga.pagina.count} contas — a Meta tem mais. A consulta não aceita busca nem página: se a conta não aparecer, ela está fora da primeira página.
              </p>
            ) : (
              <p className="text-small text-text-faint">
                {carga.pagina.count} {carga.pagina.count === 1 ? 'conta' : 'contas'} — lista completa.
              </p>
            )}
            <div role="radiogroup" aria-label="Contas de anúncios" className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1">
              {lista.length === 0 ? (
                <p className="py-4 text-center text-small text-text-muted">
                  {carga.pagina.accounts.length > 0 ? 'Nenhuma conta desta lista casa com o filtro.' : 'A BM alcançada por este token não tem nenhuma conta de anúncios.'}
                </p>
              ) : (
                <ul className="flex flex-col gap-1">
                  {lista.map((a) => (
                    <li key={a.id ?? `sem-id-${a.name}`}>
                      <button
                        type="button"
                        role="radio"
                        aria-checked={a.id !== null && a.id === escolhida}
                        disabled={a.id === null || salvando}
                        onClick={() => a.id && setEscolhida(a.id)}
                        className={cn(
                          'flex w-full items-center gap-3 rounded-control border px-3 py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text disabled:opacity-50',
                          a.id === escolhida ? 'border-primary bg-primary-soft' : 'border-border hover:bg-surface-hover',
                        )}
                      >
                        <span className={cn('flex size-4 shrink-0 items-center justify-center rounded-sm border', a.id === escolhida ? 'border-primary bg-primary text-primary-foreground' : 'border-border-strong')}>
                          {a.id === escolhida && <Check className="size-3" aria-hidden="true" />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-body text-text">{a.name ?? 'Conta sem nome'}</span>
                          <span className="block truncate text-small tabular-nums text-text-faint">{a.id ?? 'sem id'}</span>
                        </span>
                        <span className="shrink-0 text-small text-text-faint">{a.currency ?? '—'}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}
        <div aria-live="polite" className="empty:hidden">
          {erro && <p className="text-small text-danger">{erro}</p>}
        </div>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="secondary" disabled={salvando} onClick={aoFechar}>
            {carga.st === 'travada' ? 'Fechar' : 'Cancelar'}
          </Button>
          {carga.st === 'pronto' && (
            <Button type="button" variant="primary" disabled={!escolhida} carregando={salvando} onClick={() => void salvar()}>
              {salvando ? 'Gravando…' : 'Salvar conta'}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
