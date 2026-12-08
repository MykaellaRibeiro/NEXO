import { Check, CheckCheck, Clock, RotateCw, Sparkles } from 'lucide-react';
import { nomeDoAnexo, textoDoBalao, type MensagemNaTela } from '@/lib/atendimento';
import { horaNoFuso } from '@/lib/datasDaConversa';
import { cn } from '@/lib/utils';
import { AnexoDaMensagem } from './AnexoDaMensagem';
import { CitacaoDaMensagem } from './CitacaoDaMensagem';

function StatusDeSaida({ status }: { status: MensagemNaTela['status'] }) {
  if (status === 'processing') return <Clock className="size-3" aria-label="Enviando" />;
  if (status === 'sent') return <Check className="size-3.5" aria-label="Enviada" />;
  if (status === 'delivered') return <CheckCheck className="size-3.5" aria-label="Entregue" />;
  if (status === 'read') return <CheckCheck className="size-3.5 text-primary-text" aria-label="Lida" />;
  return null;
}

// docs/04-DESIGN.md §8 "Balão de mensagem": contato à esquerda; IA e equipe à direita,
// distintas pela etiqueta. Envio que falhou: "Não enviada: {motivo}" e "Enviar de novo".
export function BalaoDaMensagem({
  m,
  nomeDaIa,
  fuso,
  aoReenviar,
  destacada,
  aoIrParaMensagem,
}: {
  m: MensagemNaTela;
  nomeDaIa: string;
  fuso: string | null;
  aoReenviar?: () => void;
  /** Chegou aqui pelo clique na prévia: destaque por ~2 s. */
  destacada?: boolean;
  aoIrParaMensagem: (id: string) => void;
}) {
  const doContato = m.de === 'contato';
  // Igual a chatMedia.ts:93 (origin/main): do contato, a legenda e a transcrição do áudio
  // ficam visíveis; enviado, documento (o nome é o link) e áudio não repetem o texto.
  const texto = textoDoBalao(m);
  const etiqueta = m.de === 'ia' ? nomeDaIa || 'IA' : m.de === 'humano' ? 'Equipe' : null;

  return (
    <li data-msg-id={m.id} className={cn('flex max-w-[72%] flex-col gap-1', doContato ? 'self-start' : 'items-end self-end')}>
      <div
        className={cn(
          'flex flex-col gap-1.5 rounded-[16px] border px-3.5 py-2.5 text-[13.5px] leading-[21px] text-text',
          doContato && 'rounded-bl-sm border-border bg-surface dark:bg-white/[0.06]',
          m.de === 'ia' && 'rounded-br-sm border-[color-mix(in_srgb,var(--primary-text)_25%,transparent)] bg-primary-soft',
          m.de === 'humano' && 'rounded-br-sm border-border bg-surface',
          m.status === 'failed' && 'border-danger',
          destacada && 'relative',
        )}
      >
        {destacada && <span data-testid="destaque-balao" aria-hidden="true" className="pointer-events-none absolute -inset-1 rounded-[18px] ring-2 ring-primary-text" />}
        {etiqueta && (
          <span className={cn('flex items-center gap-1 text-[11px] font-bold', m.de === 'ia' ? 'text-primary-text' : 'text-text-muted')}>
            {m.de === 'ia' && <Sparkles className="size-3" aria-hidden="true" />}
            {etiqueta}
          </span>
        )}
        {m.citacao && <CitacaoDaMensagem citacao={m.citacao} aoIr={aoIrParaMensagem} />}
        {m.anexo && <AnexoDaMensagem midia={m.anexo} nome={nomeDoAnexo(m)} />}
        {texto && <p className="whitespace-pre-wrap break-words">{texto}</p>}
        {(fuso || !doContato) && (
          <span className="flex items-center justify-end gap-1 text-[11px] text-text-faint">
            {fuso && <span className="tabular-nums">{horaNoFuso(m.enviadaEm, fuso)}</span>}
            {!doContato && <StatusDeSaida status={m.status} />}
          </span>
        )}
      </div>
      {m.falha && (
        <p className="flex flex-wrap items-center justify-end gap-x-2 text-small text-danger">
          <span>{m.falha}</span>
          {aoReenviar && m.reenvio && (
            <button
              type="button"
              onClick={aoReenviar}
              className="inline-flex items-center gap-1 font-bold underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:min-h-touch"
            >
              <RotateCw className="size-3" aria-hidden="true" />
              Enviar de novo
            </button>
          )}
        </p>
      )}
    </li>
  );
}
