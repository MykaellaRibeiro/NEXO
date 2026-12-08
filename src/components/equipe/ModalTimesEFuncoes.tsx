import { useEffect, useRef, useState } from 'react';
import { Check, Pencil } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { CORES_DO_TIME, pessoasNoTexto } from '@/lib/equipe';
import { cn } from '@/lib/utils';

const CAMPO =
  'h-10 min-w-0 rounded-control border border-border bg-field px-3 text-body text-text placeholder:text-text-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:text-[16px]';
const ABA = 'h-[30px] rounded-[9px] px-3 text-body text-text-muted transition-colors duration-150 ease-out hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:h-touch';

/** O valor calculado do token (RoutingSettingsModal.tsx:54-55 da origin/main): é o que a main grava. */
export const valorDaCor = (token: string): string => getComputedStyle(document.documentElement).getPropertyValue(token).trim();

export interface ItemDaOrganizacao {
  id: string;
  nome: string;
  descricao: string | null;
  cor?: string | null;
  pessoas: number;
}
type Tipo = 'times' | 'funcoes';

// docs/03-FLUXO.md §13 (D19b) · "Times e funções" (src/components/team/RoutingSettingsModal.tsx
// da origin/main): duas abas; em cada uma, criar (nome e descrição; no time, a cor), mudar
// o nome, a cor (só no time) e desativar (o item sai da lista, `is_active = false`). As
// alterações salvam na hora. Abaixo, a regra real de quem recebe o lead (o banco não usa o
// time, PLANO-FRONT F47).
export function ModalTimesEFuncoes({
  aberto,
  abaInicial,
  times,
  funcoes,
  voltarPara,
  aoFechar,
  aoCriar,
  aoAlterar,
  aoDesativar,
}: {
  aberto: boolean;
  abaInicial: Tipo;
  times: ItemDaOrganizacao[];
  funcoes: ItemDaOrganizacao[];
  voltarPara: HTMLElement | null;
  aoFechar: () => void;
  /** Cada um devolve o texto do erro, ou null quando gravou. */
  aoCriar: (tipo: Tipo, d: { nome: string; descricao: string | null; cor?: string }) => Promise<string | null>;
  aoAlterar: (tipo: Tipo, id: string, d: { nome?: string; descricao?: string | null; cor?: string }) => Promise<string | null>;
  aoDesativar: (tipo: Tipo, id: string) => Promise<string | null>;
}) {
  const [aba, setAba] = useState<Tipo>(abaInicial);
  const [nome, setNome] = useState('');
  const [descricao, setDescricao] = useState('');
  const [cor, setCor] = useState(CORES_DO_TIME[0].token);
  const [erro, setErro] = useState<string | null>(null);
  const [ocupado, setOcupado] = useState<string | null>(null);
  const [editando, setEditando] = useState<{ id: string; nome: string } | null>(null);
  const [desativando, setDesativando] = useState<ItemDaOrganizacao | null>(null);
  // A confirmação fica dentro do modal: o foco volta ao "Desativar" que a abriu (ou, se o
  // item saiu da lista, ao campo de criar), nunca ao <body>.
  const voltarDesativar = useRef<HTMLElement | null>(null);
  const campoNovo = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (!aberto) return;
    setAba(abaInicial);
    setNome('');
    setDescricao('');
    setErro(null);
    setEditando(null);
  }, [aberto, abaInicial]);

  const lista = aba === 'times' ? times : funcoes;
  const semNome = aba === 'times' ? 'Dê um nome ao time.' : 'Dê um nome à função.';
  const fazer = async (chave: string, f: () => Promise<string | null>) => {
    setOcupado(chave);
    setErro(null);
    const r = await f();
    setOcupado(null);
    if (r) setErro(r);
    return r;
  };
  const criar = async () => {
    if (!nome.trim()) return setErro(semNome);
    const r = await fazer('novo', () => aoCriar(aba, { nome: nome.trim(), descricao: descricao.trim() || null, ...(aba === 'times' ? { cor: valorDaCor(cor) } : {}) }));
    if (!r) {
      setNome('');
      setDescricao('');
    }
  };

  return (
    <Dialog open={aberto} onOpenChange={(a) => !a && !ocupado && aoFechar()}>
      <DialogContent
        className="w-[calc(100%-32px)] sm:max-w-modal-md"
        onCloseAutoFocus={(e) => {
          if (!voltarPara?.isConnected) return;
          e.preventDefault();
          voltarPara.focus();
        }}
      >
        <DialogTitle>Times e funções</DialogTitle>
        <DialogDescription>Quem recebe cada lead: o atendente ativo com menos negócios abertos; sem atendente, o Responsável pela conta e depois o administrador mais antigo.</DialogDescription>
        <div role="tablist" aria-label="Times e funções" className="vidro-controle flex self-start p-[3px]">
          {(['times', 'funcoes'] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={aba === t} onClick={() => (setAba(t), setErro(null), setEditando(null))} className={cn(ABA, aba === t && 'bg-primary-soft font-bold text-primary-text')}>
              {t === 'times' ? 'Times' : 'Funções'}
            </button>
          ))}
        </div>

        <form
          className="flex flex-col gap-2 rounded-tile bg-field p-3"
          onSubmit={(e) => {
            e.preventDefault();
            void criar();
          }}
        >
          <div className="flex flex-wrap gap-2">
            <input ref={campoNovo} aria-label={aba === 'times' ? 'Nome do time novo' : 'Nome da função nova'} value={nome} onChange={(e) => setNome(e.target.value)} placeholder={aba === 'times' ? 'ex.: Vendas, Pós-venda, Loja 2' : 'ex.: SDR, Closer'} className={cn(CAMPO, 'flex-[1_1_180px] bg-surface')} />
            <input aria-label="Descrição (opcional)" value={descricao} onChange={(e) => setDescricao(e.target.value)} placeholder="Descrição (opcional)" className={cn(CAMPO, 'flex-[1_1_180px] bg-surface')} />
            <Button type="submit" variant="primary" carregando={ocupado === 'novo'}>
              {aba === 'times' ? 'Criar time' : 'Criar função'}
            </Button>
          </div>
          {aba === 'times' && <Cores valor={cor} aoEscolher={setCor} rotulo="Cor do time novo" />}
        </form>

        <div aria-live="polite" className="empty:hidden">
          {erro && <p className="text-small text-danger">{erro}</p>}
        </div>

        {lista.length === 0 ? (
          <p className="py-3 text-center text-small text-text-muted">{aba === 'times' ? 'Nenhum time ainda. Crie o primeiro no campo acima.' : 'Nenhuma função ainda. Crie a primeira no campo acima.'}</p>
        ) : (
          <ul className="flex max-h-[44vh] flex-col gap-1.5 overflow-y-auto">
            {lista.map((i) => (
              <li key={i.id} className="flex flex-col gap-2 rounded-tile border border-border p-2.5">
                <div className="flex items-center gap-2.5">
                  {aba === 'times' && <span aria-hidden="true" className="size-3 shrink-0 rounded-[4px] bg-field" style={i.cor ? { background: i.cor } : undefined} />}
                  {editando?.id === i.id ? (
                    <form
                      className="flex flex-1 gap-2"
                      onSubmit={async (e) => {
                        e.preventDefault();
                        if (!editando.nome.trim()) return setErro(semNome);
                        const r = await fazer(i.id, () => aoAlterar(aba, i.id, { nome: editando.nome.trim() }));
                        if (!r) setEditando(null);
                      }}
                    >
                      <input autoFocus aria-label={`Novo nome de ${i.nome}`} value={editando.nome} onChange={(e) => setEditando({ id: i.id, nome: e.target.value })} className={cn(CAMPO, 'h-9 flex-1')} />
                      <Button type="submit" size="sm" variant="primary" carregando={ocupado === i.id} aria-label={`Salvar o nome de ${i.nome}`}>
                        <Check aria-hidden="true" />
                      </Button>
                    </form>
                  ) : (
                    <>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-body-strong text-text">{i.nome}</p>
                        <p className="truncate text-small text-text-muted">
                          {pessoasNoTexto(i.pessoas)}
                          {i.descricao && ` · ${i.descricao}`}
                        </p>
                      </div>
                      <button type="button" aria-label={`Mudar o nome de ${i.nome}`} onClick={() => setEditando({ id: i.id, nome: i.nome })} className="flex size-[30px] items-center justify-center rounded-control text-text-muted hover:bg-surface-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:size-touch">
                        <Pencil className="size-4" aria-hidden="true" />
                      </button>
                      <Button type="button" size="sm" variant="ghost" className="text-danger hover:bg-danger-soft hover:text-danger" onClick={(ev) => ((voltarDesativar.current = ev.currentTarget), setDesativando(i))}>
                        Desativar
                      </Button>
                    </>
                  )}
                </div>
                {aba === 'times' && editando?.id !== i.id && (
                  <Cores valor={CORES_DO_TIME.find((c) => valorDaCor(c.token) === i.cor)?.token ?? null} rotulo={`Cor de ${i.nome}`} aoEscolher={(token) => void fazer(i.id, () => aoAlterar('times', i.id, { cor: valorDaCor(token) }))} />
                )}
              </li>
            ))}
          </ul>
        )}
        <p className="text-small text-text-faint">Alterações salvam na hora.</p>

        <AlertDialog open={desativando !== null} onOpenChange={(a) => !a && !ocupado && setDesativando(null)}>
          <AlertDialogContent
            className="w-[calc(100%-32px)] max-w-modal-sm"
            onCloseAutoFocus={(e) => {
              e.preventDefault();
              (voltarDesativar.current?.isConnected ? voltarDesativar.current : campoNovo.current)?.focus();
            }}
          >
            <AlertDialogTitle>{aba === 'times' ? `Desativar o time ${desativando?.nome}?` : `Desativar a função ${desativando?.nome}?`}</AlertDialogTitle>
            <AlertDialogDescription>
              {aba === 'times' && desativando && desativando.pessoas > 0
                ? `As ${desativando.pessoas} pessoas deste time ficam sem time.`
                : aba === 'times'
                  ? 'O time sai da lista. Dá para criar de novo depois.'
                  : 'A função sai da lista. Dá para criar de novo depois.'}
            </AlertDialogDescription>
            <AlertDialogFooter>
              <AlertDialogCancel autoFocus disabled={ocupado !== null}>
                Cancelar
              </AlertDialogCancel>
              <Button
                type="button"
                variant="danger"
                carregando={desativando !== null && ocupado === desativando.id}
                onClick={async () => {
                  if (!desativando) return;
                  const r = await fazer(desativando.id, () => aoDesativar(aba, desativando.id));
                  if (!r) setDesativando(null);
                }}
              >
                Desativar
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </DialogContent>
    </Dialog>
  );
}

function Cores({ valor, rotulo, aoEscolher }: { valor: string | null; rotulo: string; aoEscolher: (token: string) => void }) {
  return (
    <div role="radiogroup" aria-label={rotulo} className="flex items-center gap-2">
      <span className="text-small text-text-muted">Cor</span>
      {CORES_DO_TIME.map((c) => (
        <button
          key={c.token}
          type="button"
          role="radio"
          aria-checked={valor === c.token}
          aria-label={c.nome}
          onClick={() => aoEscolher(c.token)}
          className={cn('size-6 rounded-full ring-offset-2 ring-offset-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:size-8', valor === c.token && 'ring-2 ring-text')}
          style={{ background: `var(${c.token})` }}
        />
      ))}
    </div>
  );
}
