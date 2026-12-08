import { useEffect, useState, type ReactNode } from 'react';
import { Archive } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { LinhaDoCartao } from '@/components/configuracoes/PecasDaConfiguracao';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/hooks/useAuth';
import { api, arquivarEmpresa, lerPreviaDoArquivamento, type PreviaDoArquivamento } from '@/services/api';

const ROTULO_STATUS: Record<string, string> = { connected: 'conectado', connecting: 'conectando', disconnected: 'desconectado' };

/** O dia em que a empresa arquivada é excluída, no fuso da empresa; sem fuso, null (F54). */
function diaNoFusoDaEmpresa(iso: string, fuso: string | null): string | null {
  if (!fuso) return null;
  return new Intl.DateTimeFormat('pt-BR', { timeZone: fuso, day: '2-digit', month: '2-digit', year: 'numeric' }).format(new Date(iso));
}

// F63 · "Arquivar empresa" na Zona de risco, igual a settings/ArquivarEmpresa.tsx da
// origin/main (a6b89a9): só para a equipe Wolf (`is_platform_admin`), prévia do que é
// afetado, o botão só com o nome exato, `archiveTenant` e o aviso do WhatsApp que não
// saiu; depois, a empresa ativa é relida e a tela volta ao início. Esconder o bloco não é
// a permissão: a Edge e a RPC recusam quem não é da Wolf. "Empresas arquivadas" e
// Restaurar ficam no seletor de empresa da S2 (F102).
export function ArquivarEmpresa() {
  const { tenant, tentarDeNovo } = useAuth();
  const navigate = useNavigate();
  const tenantId = tenant?.tenantId ?? null;
  const nome = tenant?.tenantName ?? '';
  const [ehWolf, setEhWolf] = useState(false);
  const [previa, setPrevia] = useState<{ carga: 'carregando' } | { carga: 'erro' } | { carga: 'pronto'; previa: PreviaDoArquivamento; fuso: string | null }>({ carga: 'carregando' });
  const [tentativa, setTentativa] = useState(0);
  const [confirmacao, setConfirmacao] = useState('');
  const [arquivando, setArquivando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    api.isPlatformAdmin().then((sim) => vivo && setEhWolf(sim));
    return () => {
      vivo = false;
    };
  }, []);

  useEffect(() => {
    if (!ehWolf || !tenantId) return;
    let vivo = true;
    setPrevia({ carga: 'carregando' });
    setConfirmacao('');
    setErro(null);
    Promise.all([lerPreviaDoArquivamento(tenantId), api.fetchTenantTimezone(tenantId).then((t) => t || null, () => null)]).then(([r, fuso]) => {
      if (!vivo) return;
      setPrevia(r.ok ? { carga: 'pronto', previa: r.previa, fuso } : { carga: 'erro' });
    });
    return () => {
      vivo = false;
    };
  }, [ehWolf, tenantId, tentativa]);

  if (!ehWolf || !tenantId) return null;
  const nomeConfere = nome.trim() !== '' && confirmacao.trim() === nome.trim();

  const arquivar = async () => {
    if (!nomeConfere || arquivando) return;
    setErro(null);
    setArquivando(true);
    const r = await arquivarEmpresa(tenantId, confirmacao);
    setArquivando(false);
    if ('mensagem' in r) return setErro(r.mensagem);
    const dia = r.excluirApos && previa.carga === 'pronto' ? diaNoFusoDaEmpresa(r.excluirApos, previa.fuso) : null;
    toast.success(`${nome} arquivada. Dá para restaurar${dia ? ` até ${dia}` : ' em até 30 dias'}.`);
    if (r.avisoDoWhatsapp) toast.warning(r.avisoDoWhatsapp);
    // A empresa arquivada sai dos vínculos: relê a ativa e volta ao início.
    tentarDeNovo();
    navigate('/', { replace: true });
  };

  const linhas: [string, ReactNode][] =
    previa.carga === 'pronto'
      ? [
          ['Empresa', nome],
          ['ID', <span key="id" className="break-all font-mono text-small">{tenantId}</span>],
          ['Dono', previa.previa.donos.length ? previa.previa.donos.join(', ') : 'sem dono'],
          ['Membros', previa.previa.membros.toLocaleString('pt-BR')],
          ['Contatos', previa.previa.contatos.toLocaleString('pt-BR')],
          ['Conversas', previa.previa.conversas.toLocaleString('pt-BR')],
          ['Negócios abertos', previa.previa.negociosAbertos.toLocaleString('pt-BR')],
          [
            'WhatsApp',
            previa.previa.whatsappProvider
              ? `${previa.previa.whatsappProvider} · ${ROTULO_STATUS[previa.previa.whatsappStatus ?? ''] ?? previa.previa.whatsappStatus ?? 'sem status'}`
              : 'sem WhatsApp',
          ],
        ]
      : [];

  return (
    <LinhaDoCartao
      idRotulo="cfg-arquivar"
      rotulo="Arquivar empresa · Equipe Wolf"
      ajuda="A empresa some para todos os membros, inclusive para a equipe Wolf. Dá para restaurar em até 30 dias; depois, só a exclusão definitiva."
    >
      {previa.carga === 'carregando' && <div aria-busy="true" aria-label="Carregando os números da empresa" className="h-40 animate-pulse rounded-tile bg-surface-hover" />}
      {previa.carga === 'erro' && (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          <p className="text-body text-text-muted">Não carregou os números da empresa.</p>
          <Button variant="secondary" size="sm" onClick={() => setTentativa((n) => n + 1)}>
            Tentar de novo
          </Button>
        </div>
      )}
      {previa.carga === 'pronto' && (
        <div className="flex flex-col gap-3">
          <dl aria-label="O que será arquivado" className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 rounded-tile border border-divisor bg-field p-3 text-body">
            {linhas.map(([rotulo, valor]) => (
              <div key={rotulo} className="contents">
                <dt className="text-text-muted">{rotulo}</dt>
                <dd className="min-w-0 tabular-nums text-text">{valor}</dd>
              </div>
            ))}
          </dl>
          <div className="rounded-tile border border-danger/40 p-3">
            <p className="text-body-strong text-text">Ao arquivar</p>
            <ul className="mt-1 list-disc pl-5 text-small text-text-muted">
              <li>Ninguém mais abre a empresa nem vê os dados dela.</li>
              <li>A IA é desligada e continua desligada se a empresa for restaurada.</li>
              <li>O WhatsApp é desconectado; ao restaurar, é preciso conectar de novo.</li>
              <li>Mensagens que chegarem enquanto ela estiver arquivada são descartadas.</li>
            </ul>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void arquivar();
            }}
            className="flex flex-col gap-2"
          >
            <label htmlFor="arquivar-confirmacao" className="text-body text-text">
              Digite <strong>{nome}</strong> para liberar o botão
            </label>
            <Input
              id="arquivar-confirmacao"
              value={confirmacao}
              onChange={(e) => setConfirmacao(e.target.value)}
              placeholder="Nome exato da empresa"
              autoComplete="off"
              spellCheck={false}
              className="h-10 bg-field"
            />
            {erro && (
              <p role="alert" className="text-small text-danger">
                {erro}
              </p>
            )}
            <div>
              <Button type="submit" variant="danger" carregando={arquivando} disabled={!nomeConfere || arquivando}>
                <Archive aria-hidden="true" />
                Arquivar empresa
              </Button>
            </div>
          </form>
        </div>
      )}
    </LinhaDoCartao>
  );
}
