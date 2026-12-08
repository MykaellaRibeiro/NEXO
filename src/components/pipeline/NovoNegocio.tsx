import { useEffect, useId, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";
import {
  lerNovoNegocio,
  PRIORIDADES,
  type CampoDoNovo,
  type FormularioDoNovo,
  type NovoNegocio as Novo,
} from "@/lib/pipeline";
import type { TeamMember } from "@/types";
import {
  CAMPO_DA_ATIVIDADE,
  devolverFoco,
} from "@/components/atividades/ModalReagendar";

const SEM_RESPONSAVEL = "__sem__";
const VAZIO: FormularioDoNovo = {
  nome: "",
  telefone: "",
  email: "",
  titulo: "",
  empresa: "",
  valor: "",
  prioridade: "medium",
  responsavelId: null,
  tags: "",
};

/** Um campo com rótulo, a frase do erro abaixo (ligada pelo aria-describedby) e a dica. */
function Campo({
  id,
  rotulo,
  erro,
  dica,
  children,
  className,
}: {
  id: string;
  rotulo: string;
  erro?: string;
  dica?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("flex flex-col gap-1", className)}>
      <label htmlFor={id} className="text-label text-text-muted">
        {rotulo}
      </label>
      {children}
      {erro ? (
        <p id={`${id}-erro`} className="text-small text-danger">
          {erro}
        </p>
      ) : (
        dica && (
          <p id={`${id}-dica`} className="text-small text-text-muted">
            {dica}
          </p>
        )
      )}
    </div>
  );
}

// F185 · docs/03-FLUXO.md §7 "Novo negócio": o CreateDealModal.tsx da origin/main (os mesmos
// campos e regras: contato novo com nome, telefone e e-mail; título, empresa, valor, prioridade,
// responsável e tags). Grava pelo `usePipeline.criar`, sem apagar negócio. Nada salvo: a frase
// fica aqui e o modal continua aberto; salvo pela metade ou criado: quem chama fecha e avisa.
export function NovoNegocio({
  aberto,
  equipe,
  voltarPara,
  aoFechar,
  aoCriar,
}: {
  aberto: boolean;
  equipe: TeamMember[];
  voltarPara: HTMLElement | null;
  aoFechar: () => void;
  /** Devolve a frase do erro quando nada foi salvo; null quando o modal pode fechar. */
  aoCriar: (novo: Novo) => Promise<string | null>;
}) {
  const id = useId();
  const [f, setF] = useState<FormularioDoNovo>(VAZIO);
  const [erros, setErros] = useState<Partial<Record<CampoDoNovo, string>>>({});
  const [erro, setErro] = useState<string | null>(null);
  const [criando, setCriando] = useState(false);

  useEffect(() => {
    if (!aberto) return;
    setF(VAZIO);
    setErros({});
    setErro(null);
  }, [aberto]);

  const mudar =
    (campo: keyof FormularioDoNovo) => (e: { target: { value: string } }) => {
      setF((x) => ({ ...x, [campo]: e.target.value }));
      if (campo in erros) setErros((x) => ({ ...x, [campo]: undefined }));
    };
  const ligado = (campo: CampoDoNovo, dica?: boolean) => ({
    id: `${id}-${campo}`,
    "aria-invalid": erros[campo] ? true : undefined,
    "aria-describedby": erros[campo]
      ? `${id}-${campo}-erro`
      : dica
        ? `${id}-${campo}-dica`
        : undefined,
  });

  const criar = async () => {
    const lido = lerNovoNegocio(f);
    if ("erros" in lido) {
      setErros(lido.erros);
      // O foco vai para o primeiro campo errado.
      const primeiro = (
        [
          "nome",
          "telefone",
          "email",
          "titulo",
          "empresa",
          "valor",
          "tags",
        ] as CampoDoNovo[]
      ).find((c) => lido.erros[c]);
      if (primeiro) document.getElementById(`${id}-${primeiro}`)?.focus();
      return;
    }
    setErro(null);
    setCriando(true);
    const r = await aoCriar(lido.novo);
    setCriando(false);
    if (r) setErro(r);
  };

  return (
    <Dialog open={aberto} onOpenChange={(a) => !a && !criando && aoFechar()}>
      <DialogContent
        className="flex max-h-[90dvh] w-[calc(100%-32px)] flex-col sm:max-w-modal-md"
        onCloseAutoFocus={devolverFoco(voltarPara)}
      >
        <DialogTitle>Novo negócio</DialogTitle>
        <DialogDescription>
          Um contato novo e o negócio dele, na primeira etapa aberta do funil.
        </DialogDescription>
        <form
          noValidate
          className="-mx-1 flex min-h-0 flex-col gap-3 overflow-y-auto px-1 pb-1"
          onSubmit={(e) => {
            e.preventDefault();
            void criar();
          }}
        >
          <p className="text-body-strong text-text">Contato</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Campo id={`${id}-nome`} rotulo="Nome" erro={erros.nome}>
              <input
                {...ligado("nome")}
                value={f.nome}
                onChange={mudar("nome")}
                autoComplete="off"
                placeholder="Nome do contato"
                className={CAMPO_DA_ATIVIDADE}
              />
            </Campo>
            <Campo
              id={`${id}-telefone`}
              rotulo="Telefone"
              erro={erros.telefone}
            >
              <input
                {...ligado("telefone")}
                type="tel"
                inputMode="tel"
                value={f.telefone}
                onChange={mudar("telefone")}
                autoComplete="off"
                placeholder="5500000000000"
                className={CAMPO_DA_ATIVIDADE}
              />
            </Campo>
          </div>
          <Campo
            id={`${id}-email`}
            rotulo="E-mail (opcional)"
            erro={erros.email}
          >
            <input
              {...ligado("email")}
              type="email"
              inputMode="email"
              value={f.email}
              onChange={mudar("email")}
              autoComplete="off"
              placeholder="pessoa@example.com"
              className={CAMPO_DA_ATIVIDADE}
            />
          </Campo>

          <p className="mt-1 text-body-strong text-text">Negócio</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <Campo id={`${id}-titulo`} rotulo="Título" erro={erros.titulo}>
              <input
                {...ligado("titulo")}
                value={f.titulo}
                onChange={mudar("titulo")}
                placeholder="Ex: Proposta de instalação"
                className={CAMPO_DA_ATIVIDADE}
              />
            </Campo>
            <Campo
              id={`${id}-empresa`}
              rotulo="Empresa (opcional)"
              erro={erros.empresa}
            >
              <input
                {...ligado("empresa")}
                value={f.empresa}
                onChange={mudar("empresa")}
                placeholder="Nome da empresa"
                className={CAMPO_DA_ATIVIDADE}
              />
            </Campo>
            <Campo
              id={`${id}-valor`}
              rotulo="Valor (opcional)"
              erro={erros.valor}
            >
              <input
                {...ligado("valor")}
                inputMode="decimal"
                value={f.valor}
                onChange={mudar("valor")}
                placeholder="1.500,00"
                className={cn(CAMPO_DA_ATIVIDADE, "tabular-nums")}
              />
            </Campo>
            <Campo id={`${id}-prioridade`} rotulo="Prioridade">
              <Select
                value={f.prioridade}
                onValueChange={(v) =>
                  setF((x) => ({
                    ...x,
                    prioridade: v as FormularioDoNovo["prioridade"],
                  }))
                }
              >
                <SelectTrigger id={`${id}-prioridade`} className="h-11">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PRIORIDADES.map((p) => (
                    <SelectItem key={p.valor} value={p.valor}>
                      {p.rotulo}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Campo>
            <Campo
              id={`${id}-responsavel`}
              rotulo="Responsável"
              className="sm:col-span-2"
            >
              <Select
                value={f.responsavelId ?? SEM_RESPONSAVEL}
                onValueChange={(v) =>
                  setF((x) => ({
                    ...x,
                    responsavelId: v === SEM_RESPONSAVEL ? null : v,
                  }))
                }
              >
                <SelectTrigger id={`${id}-responsavel`} className="h-11">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={SEM_RESPONSAVEL}>
                    Sem responsável
                  </SelectItem>
                  {equipe.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Campo>
          </div>
          <Campo
            id={`${id}-tags`}
            rotulo="Tags (opcional)"
            erro={erros.tags}
            dica="Separe as tags com vírgula."
          >
            <input
              {...ligado("tags", true)}
              value={f.tags}
              onChange={mudar("tags")}
              placeholder="premium, urgente"
              className={CAMPO_DA_ATIVIDADE}
            />
          </Campo>

          <div aria-live="polite" className="empty:hidden">
            {erro && (
              <p role="alert" className="text-small text-danger">
                {erro}
              </p>
            )}
          </div>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button
              type="button"
              variant="secondary"
              disabled={criando}
              onClick={aoFechar}
            >
              Cancelar
            </Button>
            <Button type="submit" variant="primary" carregando={criando}>
              {criando ? "Criando…" : "Criar negócio"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
