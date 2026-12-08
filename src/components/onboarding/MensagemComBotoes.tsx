import { useRef } from 'react';
import { Plus } from 'lucide-react';
import { Textarea } from '@/components/ui/textarea';
import {
  inserirVariavel,
  LIMITE_DA_MENSAGEM,
  partesDaPrevia,
  VARIAVEIS,
  type QualMensagem,
} from '@/lib/mensagensDoAtendimento';

// docs/03-FLUXO.md §4, Passo 3 · as duas mensagens. O botão põe no cursor a
// variável que o backend troca NESTA mensagem; o usuário vê o rótulo. A variável
// aparece como pílula numa prévia logo abaixo do campo (pílula dentro do campo
// pediria um editor novo).
export function MensagemComBotoes({
  qual,
  id,
  texto,
  aoMudar,
  idTitulo,
}: {
  qual: QualMensagem;
  id: string;
  texto: string;
  aoMudar: (texto: string) => void;
  idTitulo: string;
}) {
  const campo = useRef<HTMLTextAreaElement>(null);
  const partes = partesDaPrevia(qual, texto);
  const temVariavel = partes.some((p) => p.tipo === 'variavel');

  const inserir = (valor: string) => {
    const el = campo.current;
    const inicio = el?.selectionStart ?? texto.length;
    const fim = el?.selectionEnd ?? texto.length;
    const r = inserirVariavel(texto, inicio, fim, valor);
    if (!r) return;
    aoMudar(r.texto);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(r.cursor, r.cursor);
    });
  };

  return (
    <div className="flex flex-col gap-2">
      <Textarea
        ref={campo}
        id={id}
        value={texto}
        maxLength={LIMITE_DA_MENSAGEM}
        aria-labelledby={idTitulo}
        onChange={(e) => aoMudar(e.target.value.slice(0, LIMITE_DA_MENSAGEM))}
        className="min-h-[84px] bg-field"
      />
      {temVariavel && (
        <p className="text-small leading-6 text-text-muted" aria-hidden="true">
          {partes.map((p, i) =>
            p.tipo === 'texto' ? (
              <span key={i}>{p.texto}</span>
            ) : (
              <span key={i} className="mx-0.5 inline-flex h-[22px] items-center rounded-sm bg-primary-soft px-2 align-baseline text-small font-bold text-primary-text">
                {p.rotulo}
              </span>
            ),
          )}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-0.5 text-small text-text-faint">Inserir:</span>
        {VARIAVEIS[qual].map((v) => (
          <button
            key={v.valor}
            type="button"
            onClick={() => inserir(v.valor)}
            className="inline-flex h-7 items-center gap-1 rounded-sm border border-dashed border-border-strong px-2.5 text-small font-bold text-text-muted transition-colors duration-150 ease-out hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:min-h-touch"
          >
            <Plus className="size-3" aria-hidden="true" />
            {v.rotulo}
          </button>
        ))}
        <span className="flex-1" />
        <span className="text-small tabular-nums text-text-faint">
          {texto.length}/{LIMITE_DA_MENSAGEM}
        </span>
      </div>
    </div>
  );
}
