import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { CircleCheck, CirclePause, MessageCircle, Power, QrCode, Send, ShieldCheck, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { ConectarPorQr } from '@/components/onboarding/ConectarPorQr';
import { CabecalhoInterno, CartaoDaConfiguracao } from '@/components/configuracoes/PecasDaConfiguracao';
import { ApiOficialDaMeta } from '@/components/configuracoes/whatsapp/ApiOficialDaMeta';
import { ConfiguracaoAvancada } from '@/components/configuracoes/whatsapp/ConfiguracaoAvancada';
import { TesteDeEnvio } from '@/components/configuracoes/whatsapp/TesteDeEnvio';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useAuth } from '@/hooks/useAuth';
import { podeConfigurar } from '@/lib/acesso';
import { estadoDaApiOficial } from '@/lib/apiOficial';
import { guardarDaEmpresa, lerDaEmpresa, type DaEmpresa } from '@/lib/porEmpresa';
import { api, fetchEstadoDaIa } from '@/services/api';
import {
  desconectarWhatsapp,
  lerConexaoDoWhatsapp,
  lerConfiguracaoDoWhatsapp,
  type ConexaoDoWhatsapp,
  type ConfiguracaoDoWhatsapp,
} from '@/services/frente/configuracoes';

type Estado =
  | { carga: 'carregando' }
  | { carga: 'erro' }
  | { carga: 'apiOficial'; conectado: boolean; final: string | null }
  | { carga: 'zapi' }
  | { carga: 'indisponivel' }
  | { carga: 'pronto'; conexao: ConexaoDoWhatsapp };

/** F156 · a IA da empresa: ligada (`is_active` pela view), desconhecida (null) e o nome. */
interface IaDaEmpresa {
  ativa: boolean | null;
  nome: string;
}

/** F156 · a recusa da `activate_agent` vira frase fixa pelo código (nunca o texto do servidor). */
function fraseDaRecusa(erro: string, ia: string): string {
  if (erro === 'forbidden') return `Só o responsável pela conta ou um administrador liga a ${ia}.`;
  if (erro === 'invalid_input') return `Falta terminar a configuração da ${ia}.`;
  return `Não deu para ligar a ${ia}. Tente de novo.`;
}

// docs/03-FLUXO.md §14 · Configurações → WhatsApp (D18.3a e D18.3b), igual a
// settings/ApiSettings.tsx e settings/WhatsAppConexao.tsx da origin/main (QR-2, AT-1, H06):
// - Conexão: na API oficial da Meta (`estadoDaApiOficial`, pela presença das credenciais),
//   "Conectado pela API oficial ****NNNN" sem QR; na Z-API configurada, o aviso; senão, o
//   estado ao vivo da Evolution, "Gerar QR code" (o MESMO fluxo do onboarding) e
//   "Desconectar" com confirmação.
// - Configuração avançada (provedor e credenciais; o atendente vê travada), a API oficial
//   da Meta (F101) e o teste de envio: owner e admin.
// Owner e admin fazem tudo; o atendente conecta, mas não desconecta (a Edge recusa com
// 403); o visualizador não abre Configurações. Credencial nunca volta do servidor (só a
// presença); esconder não é a permissão: quem tranca é a RLS e as Edges.
// F156: o onboarding conclui sem WhatsApp e sem ligar a IA (como a main). Conectado e com a IA
// desligada, owner e admin veem "Ligar a {nome da IA}" → `activate_agent` (a mesma função de
// antes; ela confere as pendências no servidor e recusa quem não é owner ou admin com 42501).
export default function ConfigWhatsapp() {
  const { tenant } = useAuth();
  const empresa = tenant?.tenantId ?? '';
  const ehDonoOuAdmin = !!tenant && podeConfigurar(tenant.role);
  // CX1511 (multiempresa): tudo marcado com a empresa de quem leu ou abriu (padrão `porEmpresa`).
  // A consulta marca a empresa no início e só grava se ela ainda for a ativa; a troca de empresa
  // esconde no mesmo render o estado, a configuração, o QR, a confirmação e o teste da anterior.
  const ativa = useRef(empresa);
  ativa.current = empresa;
  const [carga, setCarga] = useState<DaEmpresa<Estado> | null>(null);
  const [config, setConfig] = useState<DaEmpresa<ConfiguracaoDoWhatsapp | null> | null>(null);
  const [conectandoEm, setConectandoEm] = useState<string | null>(null);
  const [confirmarEm, setConfirmarEm] = useState<string | null>(null);
  const [desconectando, setDesconectando] = useState(false);
  const [testandoEm, setTestandoEm] = useState<string | null>(null);
  const [iaLida, setIaLida] = useState<DaEmpresa<IaDaEmpresa | null> | null>(null);
  const [ligandoEm, setLigandoEm] = useState<string | null>(null);
  // O código da recusa (a frase sai dele, nunca do servidor).
  const [recusa, setRecusa] = useState<DaEmpresa<string | null> | null>(null);
  const estado = lerDaEmpresa<Estado>(carga, empresa, { carga: 'carregando' });
  const conectando = conectandoEm === empresa;
  const confirmar = confirmarEm === empresa;
  const testando = testandoEm === empresa;

  const consultar = useCallback(async () => {
    const deQuem = empresa;
    if (!deQuem) return;
    const gravar = (valor: Estado) => setCarga((g) => guardarDaEmpresa(g, { empresa: deQuem, valor }, ativa.current));
    gravar({ carga: 'carregando' });
    // F156: o estado e o nome da IA, lidos junto com a conexão (só owner e admin ligam a IA), para
    // o "Ligar" entrar no mesmo quadro que o estado da conexão, sem empurrar a página depois.
    const ia: Promise<IaDaEmpresa | null> = ehDonoOuAdmin
      ? Promise.all([fetchEstadoDaIa(), api.fetchAgentStep()]).then(([e, p]) => ({
          ativa: 'error' in e ? null : e.ativa,
          nome: !('error' in p) && p.form.aiName.trim() ? p.form.aiName.trim() : 'IA',
        }))
      : Promise.resolve(null);
    const c = await lerConfiguracaoDoWhatsapp(deQuem, !ehDonoOuAdmin);
    if (ativa.current !== deQuem) return;
    if ('error' in c) return gravar({ carga: 'erro' });
    const guardarIa = async () => {
      const valor = await ia;
      setIaLida((g) => guardarDaEmpresa(g, { empresa: deQuem, valor }, ativa.current));
    };
    setConfig((g) => guardarDaEmpresa(g, { empresa: deQuem, valor: c.config }, ativa.current));
    const dados = c.config;
    const oficial = dados ? estadoDaApiOficial({ provider: dados.provedor, ...dados.apiOficial }) : null;
    if (oficial) {
      await guardarIa();
      return gravar({ carga: 'apiOficial', conectado: oficial.estado === 'conectado', final: oficial.final });
    }
    if (dados?.provedor === 'zapi' && dados.zapiInstanceId && dados.presenca.zapiToken) {
      await guardarIa();
      return gravar({ carga: 'zapi' });
    }
    const r = await lerConexaoDoWhatsapp(deQuem);
    await guardarIa();
    gravar(r.ok ? { carga: 'pronto', conexao: r.conexao } : { carga: 'indisponivel' });
  }, [empresa, ehDonoOuAdmin]);

  // Só com a página aberta (a consulta vai até a Evolution); de novo ao trocar de empresa.
  useEffect(() => {
    void consultar();
  }, [consultar]);

  // Desconecta a empresa em que a confirmação foi aberta, e só enquanto ela é a da tela.
  const desconectar = async () => {
    const deQuem = confirmarEm;
    if (!deQuem || deQuem !== ativa.current) return;
    setDesconectando(true);
    const r = await desconectarWhatsapp(deQuem);
    setDesconectando(false);
    setConfirmarEm(null);
    if (ativa.current !== deQuem) return;
    if ('error' in r) toast.error(r.error === 'forbidden' ? 'Só o responsável pela conta ou um administrador desconecta o WhatsApp.' : 'Não deu para desconectar. Tente de novo.');
    else toast.success('WhatsApp desconectado.');
    void consultar();
  };

  const dadosDaEmpresa = lerDaEmpresa<ConfiguracaoDoWhatsapp | null>(config, empresa, null);
  const ia = lerDaEmpresa<IaDaEmpresa | null>(iaLida, empresa, null);
  const recusaDaEmpresa = lerDaEmpresa<string | null>(recusa, empresa, null);
  const ligando = ligandoEm === empresa;
  const conectado = (estado.carga === 'apiOficial' && estado.conectado) || estado.carga === 'zapi' || (estado.carga === 'pronto' && estado.conexao.conectado);
  const mostrarLigar = ehDonoOuAdmin && conectado && ia?.ativa === false;

  // F156 · "Ligar a {nome da IA}": a empresa do clique, e só enquanto ela é a da tela.
  const ligar = async () => {
    const deQuem = empresa;
    if (!deQuem || ligandoEm) return;
    const nome = ia?.nome ?? 'IA';
    setLigandoEm(deQuem);
    setRecusa(null);
    const r = await api.activateAgent().catch(() => ({ ok: false as const, error: 'unknown' as const }));
    setLigandoEm(null);
    if (ativa.current !== deQuem) return;
    if ('error' in r) {
      setRecusa({ empresa: deQuem, valor: r.error });
      return;
    }
    setIaLida({ empresa: deQuem, valor: { ativa: true, nome } });
    toast.success(`A ${nome} está atendendo.`);
  };
  const botaoDeTeste = ehDonoOuAdmin && conectado && (
    <Button variant="secondary" onClick={() => setTestandoEm(testando ? null : empresa)} aria-expanded={testando}>
      <Send aria-hidden="true" />
      Testar envio
    </Button>
  );

  return (
    <>
      <CabecalhoInterno tela="WhatsApp" subtitulo="O número da empresa em que seus clientes falam com a IA." />
      <div className="flex flex-col gap-4">
        <CartaoDaConfiguracao Icone={MessageCircle} idTitulo="cfg-whatsapp" titulo="Conexão" frase="O estado de agora, lido no servidor do WhatsApp.">
          <div aria-live="polite" className="flex flex-col gap-3 border-t border-divisor pt-4">
            {estado.carga === 'carregando' && (
              <p aria-busy="true" className="text-body text-text-muted">
                Verificando a conexão…
              </p>
            )}
            {estado.carga === 'erro' && (
              <div role="alert" className="flex flex-wrap items-center gap-3">
                <p className="text-body text-text-muted">Não carregou a configuração do WhatsApp.</p>
                <Button variant="secondary" size="sm" onClick={() => void consultar()}>
                  Tentar de novo
                </Button>
              </div>
            )}
            {estado.carga === 'apiOficial' && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                {estado.conectado ? (
                  <p role="status" className="flex items-center gap-2 text-h2 text-text">
                    <CircleCheck className="size-5 text-success" aria-hidden="true" />
                    Conectado pela API oficial da Meta{estado.final ? ` ****${estado.final}` : ''}
                  </p>
                ) : (
                  <p role="status" className="text-body text-text-muted">
                    Este WhatsApp usa a API oficial da Meta. A conexão é cuidada pela Wolf.
                  </p>
                )}
                {botaoDeTeste}
              </div>
            )}
            {estado.carga === 'zapi' && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p role="status" className="text-body text-text-muted">
                  Este WhatsApp usa a Z-API. Os dados ficam em Configuração avançada.
                </p>
                {botaoDeTeste}
              </div>
            )}
            {estado.carga === 'indisponivel' && (
              <div role="alert" className="flex flex-wrap items-center gap-3">
                <p className="flex items-center gap-2 text-body text-warning">
                  <TriangleAlert className="size-4 shrink-0" aria-hidden="true" />
                  Não foi possível verificar a conexão agora.
                </p>
                <Button variant="secondary" size="sm" onClick={() => void consultar()}>
                  Tentar de novo
                </Button>
              </div>
            )}
            {estado.carga === 'pronto' && ehDonoOuAdmin && estado.conexao.alertaDoWebhook && (
              <p role="alert" className="text-small text-warning">
                {estado.conexao.alertaDoWebhook}
              </p>
            )}
            {estado.carga === 'pronto' && estado.conexao.conectado && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p role="status" className="flex items-center gap-2 text-h2 text-text">
                  <CircleCheck className="size-5 text-success" aria-hidden="true" />
                  Conectado{estado.conexao.final ? ` ****${estado.conexao.final}` : ''}
                </p>
                <div className="flex flex-wrap gap-2">
                  {botaoDeTeste}
                  {ehDonoOuAdmin && (
                    <Button variant="secondary" onClick={() => setConfirmarEm(empresa)}>
                      Desconectar
                    </Button>
                  )}
                </div>
              </div>
            )}
            {estado.carga === 'pronto' && !estado.conexao.conectado && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p role="status" className="text-body text-text-muted">
                  Desconectado. As mensagens só entram com o WhatsApp conectado.
                </p>
                <Button variant="primary" onClick={() => setConectandoEm(empresa)}>
                  <QrCode aria-hidden="true" />
                  Gerar QR code
                </Button>
              </div>
            )}
            {mostrarLigar && ia && (
              <div className="flex flex-col gap-2 border-t border-divisor pt-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="flex items-center gap-2 text-body text-text">
                    <CirclePause className="size-4 shrink-0 text-warning" aria-hidden="true" />
                    A {ia.nome} está desligada. Ela só responde depois de ligada.
                  </p>
                  <Button variant="primary" carregando={ligando} disabled={ligando} onClick={() => void ligar()}>
                    {!ligando && <Power aria-hidden="true" />}
                    {ligando ? 'Ligando…' : `Ligar a ${ia.nome}`}
                  </Button>
                </div>
                {recusaDaEmpresa && (
                  <p role="alert" className="text-small text-danger">
                    {fraseDaRecusa(recusaDaEmpresa, ia.nome)}
                    {recusaDaEmpresa === 'invalid_input' && (
                      <>
                        {' '}
                        <Link to="/configuracoes" className="rounded-sm font-bold underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text">
                          Ver o que falta
                        </Link>
                      </>
                    )}
                  </p>
                )}
              </div>
            )}
            {testando && botaoDeTeste && <TesteDeEnvio key={empresa} empresa={empresa} nomeDaEmpresa={tenant?.tenantName ?? ''} />}
          </div>
        </CartaoDaConfiguracao>

        {/* Fica montada enquanto a página relê (depois de salvar não fecha nem perde o lugar). */}
        {dadosDaEmpresa && !(estado.carga === 'apiOficial' && !ehDonoOuAdmin) && (
          <ConfiguracaoAvancada key={empresa} empresa={empresa} config={dadosDaEmpresa} somenteLeitura={!ehDonoOuAdmin} aoSalvar={() => void consultar()} />
        )}

        {ehDonoOuAdmin && dadosDaEmpresa && !(estado.carga === 'apiOficial' && estado.conectado) && (
          <CartaoDaConfiguracao Icone={ShieldCheck} idTitulo="cfg-api-oficial" titulo="API oficial da Meta" frase="Para quem conecta o número pelo app da própria empresa na Meta.">
            <div className="border-t border-divisor pt-4">
              <ApiOficialDaMeta key={empresa} aoConcluir={() => void consultar()} />
            </div>
          </CartaoDaConfiguracao>
        )}
      </div>

      <Dialog
        open={conectando}
        onOpenChange={(aberto) => {
          if (aberto) return;
          setConectandoEm(null);
          void consultar();
        }}
      >
        <DialogContent className="max-h-[calc(100dvh-2rem)] sm:max-w-modal-md overflow-y-auto">
          <DialogTitle>Conectar o WhatsApp</DialogTitle>
          <DialogDescription>Leia o código com o celular da empresa, ou conecte pelo número.</DialogDescription>
          {conectando && (
            <ConectarPorQr
              aoConectar={() => {
                toast.success('WhatsApp conectado.');
                setConectandoEm(null);
                void consultar();
              }}
            />
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={confirmar} onOpenChange={(aberto) => !aberto && !desconectando && setConfirmarEm(null)}>
        <AlertDialogContent>
          <AlertDialogTitle>Desconectar este WhatsApp?</AlertDialogTitle>
          <AlertDialogDescription>As mensagens deixam de entrar até conectar de novo.</AlertDialogDescription>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" disabled={desconectando} onClick={() => setConfirmarEm(null)}>
              Cancelar
            </Button>
            <Button variant="danger" carregando={desconectando} disabled={desconectando} onClick={() => void desconectar()}>
              {desconectando ? 'Desconectando…' : 'Desconectar'}
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
