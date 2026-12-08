import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { CircleX, Pencil, RotateCcw, Search, Trash2, TriangleAlert } from 'lucide-react';
import { useLocation } from 'react-router-dom';
import { toast } from 'sonner';
import { ArquivarEmpresa } from '@/components/configuracoes/ArquivarEmpresa';
import { CabecalhoInterno, CargaDaPagina, CartaoDaConfiguracao, LinhaDoCartao } from '@/components/configuracoes/PecasDaConfiguracao';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { formatPhone } from '@/lib/utils';
import { api } from '@/services/api';

const NAO_DEU_CERTO = 'Não deu certo. Tente de novo; se continuar, avise a Wolf.';
// As funções de motivo lançam `Error` com a frase pronta; erro cru do banco (tem `code`)
// não vai para a tela.
const fraseDoErro = (e: unknown) => (e instanceof Error && !('code' in e) ? e.message : NAO_DEU_CERTO);

type Motivo = Awaited<ReturnType<typeof api.fetchDealLostReasons>>[number];
type Contato = Awaited<ReturnType<typeof api.fetchContacts>>[number];

function iniciais(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return '?';
  return (partes[0][0] + (partes.length > 1 ? partes[partes.length - 1][0] : '')).toUpperCase();
}
const semAcento = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// --- Motivos de perda ---------------------------------------------------------------

function MotivosDePerda() {
  const [motivos, setMotivos] = useState<Motivo[] | null>(null);
  const [erroDeCarga, setErroDeCarga] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const [novo, setNovo] = useState('');
  const [criando, setCriando] = useState(false);
  const [editando, setEditando] = useState<{ id: string; label: string } | null>(null);
  const [apagando, setApagando] = useState<Motivo | null>(null);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  useEffect(() => {
    let vivo = true;
    setErroDeCarga(false);
    api.fetchDealLostReasons().then(
      (m) => vivo && setMotivos(m),
      () => vivo && setErroDeCarga(true),
    );
    return () => {
      vivo = false;
    };
  }, [tentativa]);

  const recarregar = async () => setMotivos(await api.fetchDealLostReasons());

  const criar = async (e: FormEvent) => {
    e.preventDefault();
    if (!novo.trim()) return;
    setCriando(true);
    setErro(null);
    try {
      await api.createDealLostReason(novo);
      setNovo('');
      await recarregar();
    } catch (err) {
      setErro(fraseDoErro(err));
    }
    setCriando(false);
  };

  const renomear = async (e: FormEvent) => {
    e.preventDefault();
    if (!editando || !editando.label.trim()) return;
    setOcupado(true);
    setErro(null);
    try {
      await api.renameDealLostReason(editando.id, editando.label);
      setEditando(null);
      await recarregar();
    } catch (err) {
      setErro(fraseDoErro(err));
    }
    setOcupado(false);
  };

  const apagar = async () => {
    if (!apagando) return;
    setOcupado(true);
    setErro(null);
    try {
      await api.deleteDealLostReason(apagando.id);
      await recarregar();
    } catch (err) {
      setErro(fraseDoErro(err));
    }
    setOcupado(false);
    setApagando(null);
  };

  return (
    <CartaoDaConfiguracao Icone={CircleX} idTitulo="cfg-motivos" titulo="Motivos de perda" frase="As opções que aparecem ao marcar um negócio como perdido no Pipeline.">
      {erroDeCarga ? (
        <CargaDaPagina estado="erro" textoDoErro="Não conseguimos carregar os motivos." tentarDeNovo={() => setTentativa((n) => n + 1)} />
      ) : motivos === null ? (
        <CargaDaPagina estado="carregando" textoDoErro="" tentarDeNovo={() => undefined} />
      ) : (
        <div className="flex flex-col gap-3">
          <form onSubmit={(e) => void criar(e)} className="flex flex-wrap gap-2">
            <Input
              aria-label="Novo motivo"
              placeholder="Novo motivo. Ex.: comprou no concorrente"
              maxLength={80}
              value={novo}
              onChange={(e) => setNovo(e.target.value)}
              className="h-10 min-w-0 flex-1 bg-field"
            />
            <Button type="submit" variant="secondary" carregando={criando} disabled={!novo.trim() || criando}>
              {criando ? 'Adicionando…' : 'Adicionar'}
            </Button>
          </form>
          <div aria-live="polite" className="text-small empty:hidden">
            {erro && <p className="text-danger">{erro}</p>}
          </div>
          {motivos.length === 0 ? (
            <p className="text-body text-text-muted">Nenhum motivo ainda.</p>
          ) : (
            <ul className="flex flex-col">
              {motivos.map((m) => (
                <li key={m.id} className="flex min-h-[52px] items-center gap-2 border-t border-divisor py-1.5 first:border-t-0">
                  {editando?.id === m.id ? (
                    <form onSubmit={(e) => void renomear(e)} className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                      <Input
                        aria-label={`Novo nome para ${m.label}`}
                        autoFocus
                        maxLength={80}
                        value={editando.label}
                        onChange={(e) => setEditando({ id: m.id, label: e.target.value })}
                        onKeyDown={(e) => e.key === 'Escape' && setEditando(null)}
                        className="h-10 min-w-0 flex-1 bg-field"
                      />
                      <Button type="button" variant="ghost" size="sm" disabled={ocupado} onClick={() => setEditando(null)}>
                        Cancelar
                      </Button>
                      <Button type="submit" variant="secondary" size="sm" carregando={ocupado} disabled={ocupado || !editando.label.trim()}>
                        {ocupado ? 'Salvando…' : 'Salvar'}
                      </Button>
                    </form>
                  ) : (
                    <>
                      <span className="min-w-0 flex-1 truncate text-body-strong text-text">{m.label}</span>
                      <Button variant="ghost" size="sm" aria-label={`Renomear ${m.label}`} onClick={() => setEditando({ id: m.id, label: m.label })}>
                        <Pencil aria-hidden="true" />
                      </Button>
                      <Button variant="ghost" size="sm" aria-label={`Apagar ${m.label}`} onClick={() => setApagando(m)}>
                        <Trash2 aria-hidden="true" />
                      </Button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
          <p className="text-small text-text-faint">Motivo em uso não pode ser apagado, só renomeado: os negócios antigos continuam com ele.</p>
        </div>
      )}

      <AlertDialog open={apagando !== null} onOpenChange={(aberto) => !aberto && !ocupado && setApagando(null)}>
        <AlertDialogContent aria-describedby={undefined}>
          <AlertDialogTitle>Apagar o motivo {apagando?.label}?</AlertDialogTitle>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" disabled={ocupado} onClick={() => setApagando(null)}>
              Cancelar
            </Button>
            <Button variant="danger" carregando={ocupado} disabled={ocupado} onClick={() => void apagar()}>
              {ocupado ? 'Apagando…' : 'Apagar'}
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </CartaoDaConfiguracao>
  );
}

// --- Zona de risco ------------------------------------------------------------------

function ZonaDeRisco() {
  const [contatos, setContatos] = useState<Contato[] | null>(null);
  const [erroDeCarga, setErroDeCarga] = useState(false);
  const [tentativa, setTentativa] = useState(0);
  const [nomeDaIa, setNomeDaIa] = useState('');
  const [busca, setBusca] = useState('');
  const [alvo, setAlvo] = useState<Contato | null>(null);
  const [recomecando, setRecomecando] = useState(false);

  useEffect(() => {
    let vivo = true;
    setErroDeCarga(false);
    api.fetchContacts().then(
      (c) => vivo && setContatos(c),
      () => vivo && setErroDeCarga(true),
    );
    api.fetchAgentStep().then((r) => vivo && !('error' in r) && setNomeDaIa(r.form.aiName.trim()));
    return () => {
      vivo = false;
    };
  }, [tentativa]);

  // Busca no front, sobre os contatos da empresa ativa (o fetchContacts filtra por tenant_id).
  const achados = useMemo(() => {
    const q = semAcento(busca.trim());
    const digitos = busca.replace(/\D/g, '');
    if (!contatos || q.length < 2) return [];
    return contatos
      .filter((c) => semAcento(c.name ?? '').includes(q) || (digitos.length >= 3 && (c.phone ?? '').includes(digitos)))
      .slice(0, 8);
  }, [contatos, busca]);

  const recomecar = async () => {
    if (!alvo) return;
    setRecomecando(true);
    const r = await api.reiniciarHistoricoDoContato(alvo.id);
    setRecomecando(false);
    if ('code' in r) {
      toast.error(r.code === '42501' ? 'Só o dono ou administrador da conta pode fazer isso' : 'Não foi possível reiniciar o histórico');
      return;
    }
    toast.success(`Histórico de ${alvo.name} reiniciado`);
    setAlvo(null);
    setBusca('');
  };

  return (
    <CartaoDaConfiguracao Icone={TriangleAlert} idTitulo="cfg-risco" titulo="Zona de risco" frase="Estas ações não têm volta. A gente sempre pede confirmação.">
      <LinhaDoCartao
        idRotulo="cfg-recomecar"
        rotulo="Recomeçar a conversa de um contato"
        ajuda={`Apaga a conversa com essa pessoa e volta o card dela para o começo do funil. A ${nomeDaIa || 'IA'} atende como se fosse a primeira vez.`}
      >
        {erroDeCarga ? (
          <CargaDaPagina estado="erro" textoDoErro="Não conseguimos carregar os contatos." tentarDeNovo={() => setTentativa((n) => n + 1)} />
        ) : (
          <div className="flex flex-col gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-text-faint" aria-hidden="true" />
              <Input
                type="search"
                aria-labelledby="cfg-recomecar"
                placeholder="Buscar por nome ou telefone"
                value={busca}
                disabled={contatos === null}
                onChange={(e) => setBusca(e.target.value)}
                className="h-10 bg-field pl-9"
              />
            </div>
            <div aria-live="polite" className="empty:hidden">
              {busca.trim().length >= 2 && contatos && achados.length === 0 && <p className="text-small text-text-muted">Nenhum contato encontrado.</p>}
            </div>
            {achados.length > 0 && (
              <ul className="flex flex-col">
                {achados.map((c) => (
                  <li key={c.id} className="flex items-center gap-3 border-t border-divisor py-2 first:border-t-0">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-primary-soft text-small font-bold text-primary-text" aria-hidden="true">
                      {iniciais(c.name ?? '')}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-body-strong text-text">{c.name}</span>
                      <span className="block truncate text-small text-text-muted">
                        {[c.phone ? formatPhone(c.phone) : null, c.stageName ? `etapa ${c.stageName}` : null].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <Button variant="ghost" size="sm" onClick={() => setAlvo(c)}>
                      <RotateCcw aria-hidden="true" />
                      Recomeçar
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </LinhaDoCartao>

      {/* F63: só para a equipe Wolf (o banco recusa os outros de qualquer jeito). */}
      <ArquivarEmpresa />

      <AlertDialog open={alvo !== null} onOpenChange={(aberto) => !aberto && !recomecando && setAlvo(null)}>
        <AlertDialogContent>
          <AlertDialogTitle>Recomeçar a conversa com {alvo?.name}?</AlertDialogTitle>
          <AlertDialogDescription>A conversa com {alvo?.name} será apagada e o card volta para o começo do funil. Isso não tem volta.</AlertDialogDescription>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" disabled={recomecando} onClick={() => setAlvo(null)}>
              Cancelar
            </Button>
            <Button variant="danger" carregando={recomecando} disabled={recomecando} onClick={() => void recomecar()}>
              {recomecando ? 'Apagando…' : 'Apagar e recomeçar'}
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </CartaoDaConfiguracao>
  );
}

// docs/03-FLUXO.md §14 · Configurações · Vendas e conta (/configuracoes/conta). Sem
// ordenar e sem "em uso" nos motivos (D18.2, PLANO §8-F F10).
/** F143: o item do hub leva à seção dele (`#motivos`, `#risco`). */
const SECAO_DO_HASH: Record<string, string> = { '#motivos': 'cfg-motivos', '#risco': 'cfg-risco' };

export default function ConfigVendasEConta() {
  const { hash } = useLocation();
  // Rola até a seção, põe o foco no título dela (leitor de tela) e a destaca por ~1 s.
  useEffect(() => {
    const titulo = SECAO_DO_HASH[hash] ? document.getElementById(SECAO_DO_HASH[hash]) : null;
    const secao = titulo?.closest('section');
    if (!titulo || !secao) return;
    const calmo = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    secao.scrollIntoView({ behavior: calmo ? 'auto' : 'smooth', block: 'start' });
    titulo.setAttribute('tabindex', '-1');
    titulo.focus({ preventScroll: true });
    secao.setAttribute('data-destaque', '');
    const fim = window.setTimeout(() => secao.removeAttribute('data-destaque'), 1000);
    return () => {
      window.clearTimeout(fim);
      secao.removeAttribute('data-destaque');
    };
  }, [hash]);
  return (
    <>
      <CabecalhoInterno tela="Vendas e conta" subtitulo="Motivos de perda do pipeline e ações que não têm volta." />
      <div className="flex flex-col gap-4">
        <MotivosDePerda />
        <ZonaDeRisco />
      </div>
    </>
  );
}
