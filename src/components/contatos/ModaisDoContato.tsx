import { useEffect, useState } from 'react';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { toast } from 'sonner';
import { textoAoApagar } from '@/lib/contatos';
import { ehRecusaDePermissao } from '@/lib/pipeline';
import { formatPhone } from '@/lib/utils';
import { api } from '@/services/api';

// docs/03-FLUXO.md §8 (D25.1): editar e apagar contato.

const CAMPO =
  'h-11 w-full rounded-control border border-border bg-field px-3 text-body text-text placeholder:text-text-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:text-[16px]';

/** CX1112-D26 item 9: ao fechar, o foco volta ao botão que abriu. O botão fica desligado
 *  enquanto o chunk dos modais baixa e perde o foco; sem isto, o Radix devolve ao <body>. */
const devolverFoco = (voltarPara: HTMLElement | null) => (e: Event) => {
  if (!voltarPara?.isConnected) return;
  e.preventDefault();
  voltarPara.focus();
};

/** Igual a src/components/EditContactModal.tsx:56-97 (origin/main): grava nome e e-mail
 *  pelo `updateContact`; o telefone é só leitura ("Para trocar o número, crie um novo
 *  contato."), porque é a chave da conversa do WhatsApp. Erro: texto nosso, não fecha. */
export function ModalEditarContato({
  contato,
  aoFechar,
  aoSalvar,
  voltarPara,
}: {
  contato: { id: string; nome: string; telefone: string | null; email: string | null } | null;
  aoFechar: () => void;
  voltarPara: HTMLElement | null;
  /** Devolve o texto do erro, ou null quando salvou. */
  aoSalvar: (dados: { name: string; email: string }) => Promise<string | null>;
}) {
  const [nome, setNome] = useState('');
  const [email, setEmail] = useState('');
  const [erro, setErro] = useState<string | null>(null);
  const [salvando, setSalvando] = useState(false);

  useEffect(() => {
    if (!contato) return;
    setNome(contato.nome);
    setEmail(contato.email ?? '');
    setErro(null);
  }, [contato]);

  const salvar = async () => {
    setSalvando(true);
    setErro(null);
    const r = await aoSalvar({ name: nome.trim(), email: email.trim() });
    setSalvando(false);
    if (r) setErro(r);
  };

  return (
    <Dialog open={contato !== null} onOpenChange={(a) => !a && !salvando && aoFechar()}>
      <DialogContent className="w-[calc(100%-32px)] max-w-modal-sm" onCloseAutoFocus={devolverFoco(voltarPara)}>
        <DialogTitle>Editar contato</DialogTitle>
        <DialogDescription className="sr-only">Nome e e-mail do contato.</DialogDescription>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void salvar();
          }}
        >
          <label className="flex flex-col gap-1 text-label text-text-muted">
            Nome
            <input autoFocus value={nome} onChange={(e) => setNome(e.target.value)} className={CAMPO} />
          </label>
          <div className="flex flex-col gap-1 text-label text-text-muted">
            <span id="telefone-do-contato">Telefone (WhatsApp)</span>
            <p aria-labelledby="telefone-do-contato" className="flex h-11 items-center rounded-control border border-border bg-bg-subtle px-3 text-body tabular-nums text-text">
              {contato?.telefone ? formatPhone(contato.telefone) : 'Sem telefone'}
            </p>
            <span className="text-small text-text-faint">Para trocar o número, crie um novo contato.</span>
          </div>
          <label className="flex flex-col gap-1 text-label text-text-muted">
            E-mail
            <input type="email" inputMode="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} className={CAMPO} />
          </label>
          <div aria-live="polite" className="empty:hidden">
            {erro && <p className="text-small text-danger">{erro}</p>}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="secondary" disabled={salvando} onClick={aoFechar}>
              Cancelar
            </Button>
            <Button type="submit" variant="primary" carregando={salvando} disabled={salvando}>
              {salvando ? 'Salvando…' : 'Salvar'}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Apagar: só owner e admin (RPC `delete_contact`, D21). Mostra o nome, diz que não dá
 *  para desfazer; o foco abre no "Cancelar". */
export function ConfirmarApagarContato({
  nome,
  aoFechar,
  aoApagar,
  voltarPara,
}: {
  nome: string | null;
  aoFechar: () => void;
  voltarPara: HTMLElement | null;
  /** Devolve o texto do erro, ou null quando apagou. */
  aoApagar: () => Promise<string | null>;
}) {
  const [erro, setErro] = useState<string | null>(null);
  const [apagando, setApagando] = useState(false);
  useEffect(() => {
    if (nome !== null) setErro(null);
  }, [nome]);

  return (
    <AlertDialog open={nome !== null} onOpenChange={(a) => !a && !apagando && aoFechar()}>
      <AlertDialogContent className="w-[calc(100%-32px)] max-w-modal-sm" onCloseAutoFocus={devolverFoco(voltarPara)}>
        <AlertDialogTitle>Apagar {nome}?</AlertDialogTitle>
        <AlertDialogDescription>
          Não dá para desfazer. A conversa continua no Atendimento, só para consulta. Se esse número mandar mensagem de novo, vira um contato novo.
        </AlertDialogDescription>
        <div aria-live="polite" className="empty:hidden">
          {erro && <p className="text-small text-danger">{erro}</p>}
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel autoFocus disabled={apagando}>
            Cancelar
          </AlertDialogCancel>
          <Button
            type="button"
            variant="danger"
            carregando={apagando}
            disabled={apagando}
            onClick={async () => {
              setApagando(true);
              setErro(null);
              const r = await aoApagar();
              setApagando(false);
              if (r) setErro(r);
            }}
          >
            {apagando ? 'Apagando…' : 'Apagar contato'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Os dois modais juntos, num chunk próprio (D25.1b): a página os carrega sob demanda no
 *  primeiro "Editar" ou "Apagar". Grava pelo `updateContact` e apaga pelo `deleteContact`
 *  (os mesmos de antes); o erro vira texto nosso. */
export default function ModaisDoContato({
  editando,
  apagando,
  aoFecharEdicao,
  aoFecharApagar,
  aoSalvo,
  aoApagado,
  voltarPara,
}: {
  editando: { id: string; nome: string; telefone: string | null; email: string | null } | null;
  apagando: { id: string; nome: string } | null;
  aoFecharEdicao: () => void;
  aoFecharApagar: () => void;
  aoSalvo: (id: string, mudou: { nome: string; email: string | null }) => void;
  aoApagado: (id: string) => void;
  /** O botão que abriu o modal (o foco volta a ele ao fechar). */
  voltarPara: HTMLElement | null;
}) {
  const salvar = async (dados: { name: string; email: string }): Promise<string | null> => {
    if (!editando) return null;
    try {
      const salvo = await api.updateContact(editando.id, dados);
      aoSalvo(editando.id, { nome: salvo.name || editando.nome, email: salvo.email || null });
      toast.success('Contato atualizado.');
      return null;
    } catch (e) {
      return ehRecusaDePermissao(e) ? 'Você não tem permissão para editar este contato.' : 'Não deu para salvar. Tentar de novo.';
    }
  };
  const apagar = async (): Promise<string | null> => {
    if (!apagando) return null;
    try {
      await api.deleteContact(apagando.id);
      aoApagado(apagando.id);
      toast.success('Contato apagado.');
      return null;
    } catch (e) {
      return textoAoApagar(e);
    }
  };
  return (
    <>
      <ModalEditarContato contato={editando} aoFechar={aoFecharEdicao} aoSalvar={salvar} voltarPara={voltarPara} />
      <ConfirmarApagarContato nome={apagando?.nome ?? null} aoFechar={aoFecharApagar} aoApagar={apagar} voltarPara={voltarPara} />
    </>
  );
}
