import { useEffect, useState } from 'react';
import { abrirNotificacao, autoria, podeAbrir, tempoRelativo, type ContextoDeAbrir } from '@/lib/notificacoes';
import { cn } from '@/lib/utils';
import { lerMembrosDaEquipe } from '@/services/frente/equipe';
import { lerPendencias, type ItemDoSino } from '@/services/frente/notificacoes';

// Ícone por tipo igual a src/components/notifications/NotificationsBell.tsx:45-53 da origin/main
// (tipo sem ícone na main, o sino), mais os da linha de cima (:250, :266, :270). F122: ficam aqui,
// no painel que só baixa quando o sino abre, nunca na lateral. São o desenho do lucide-react 0.462
// copiado (dist/esm/icons/*.js), e não o import: importados, os que o Atendimento e o Pipeline também
// usam (check-check, arrow-right-left) e o sino da lateral viravam pedaços à parte e pesavam na
// lateral e nessas rotas (medida de 14/11, docs/provas/F122). Mesma troca do F120.
type Traco =
  | ['path', { d: string }]
  | ['circle', { cx: string; cy: string; r: string }]
  | ['polyline', { points: string }]
  | ['rect', { width: string; height: string; x: string; y: string; rx: string }]
  | ['line', { x1: string; x2: string; y1: string; y2: string }];
const DESENHO: Record<string, Traco[]> = {
  bell: [['path', { d: 'M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9' }], ['path', { d: 'M10.3 21a1.94 1.94 0 0 0 3.4 0' }]],
  checkCheck: [['path', { d: 'M18 6 7 17l-5-5' }], ['path', { d: 'm22 10-7.5 7.5L13 16' }]],
  alertTriangle: [['path', { d: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3' }], ['path', { d: 'M12 9v4' }], ['path', { d: 'M12 17h.01' }]],
  clock: [['circle', { cx: '12', cy: '12', r: '10' }], ['polyline', { points: '12 6 12 12 16 14' }]],
  stage_moved: [['path', { d: 'm16 3 4 4-4 4' }], ['path', { d: 'M20 7H4' }], ['path', { d: 'm8 21-4-4 4-4' }], ['path', { d: 'M4 17h16' }]],
  conversation_assigned: [['path', { d: 'M7.9 20A9 9 0 1 0 4 16.1L2 22Z' }]],
  note_created: [['path', { d: 'M16 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V8Z' }], ['path', { d: 'M15 3v4a2 2 0 0 0 2 2h4' }]],
  task_created: [['path', { d: 'M21 10.5V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12.5' }], ['path', { d: 'm9 11 3 3L22 4' }]],
  stage_created: [['rect', { width: '18', height: '18', x: '3', y: '3', rx: '2' }], ['path', { d: 'M9 3v18' }], ['path', { d: 'M15 3v18' }]],
  new_message: [['path', { d: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z' }]],
  lead_sem_vendedor: [
    ['path', { d: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' }],
    ['circle', { cx: '9', cy: '7', r: '4' }],
    ['line', { x1: '17', x2: '22', y1: '8', y2: '13' }],
    ['line', { x1: '22', x2: '17', y1: '8', y2: '13' }],
  ],
};
function Icone({ nome, className, traco = 2 }: { nome: string; className: string; traco?: number }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={traco} strokeLinecap="round" strokeLinejoin="round" className={className}>
      {(DESENHO[nome] ?? DESENHO.bell).map(([Tag, a], i) => (
        <Tag key={i} {...(a as Record<string, string>)} />
      ))}
    </svg>
  );
}

// O painel do sino (src/components/notifications/NotificationsBell.tsx:210-350 da origin/main),
// sob demanda: só baixa quando o sino abre. "Marcar todas como lidas"; as tarefas vencidas e de
// hoje (dois números, nunca somados; `get_my_pending_counts`, que só roda aqui) levam às
// Atividades; a lista com o tipo, o texto, quem fez (nome só da empresa aberta), há quanto tempo
// e, se for de outra empresa, o nome dela — o clique troca para ela e abre. Não lida: ponto e
// título forte; conversa atribuída a quem lê: destacada.
export default function PainelDoSino({
  itens,
  erro,
  usuario,
  contexto,
  nomeDaEmpresa,
  aoMarcarTodas,
  aoNaoLidas,
  aoFechar,
}: {
  itens: ItemDoSino[] | null;
  erro: boolean;
  usuario: string | null;
  contexto: ContextoDeAbrir;
  nomeDaEmpresa: (id: string) => string | null;
  aoMarcarTodas: () => void;
  aoNaoLidas: (n: number) => void;
  aoFechar: () => void;
}) {
  const [pend, setPend] = useState<{ vencidas: number | null; hoje: number | null } | null>(null);
  const [nomes, setNomes] = useState<Map<string, string>>(new Map());
  const agora = Date.now();

  useEffect(() => {
    let vivo = true;
    void lerPendencias().then((r) => {
      if (!vivo || 'error' in r) return;
      setPend({ vencidas: r.vencidas, hoje: r.hoje });
      if (r.naoLidas !== null) aoNaoLidas(r.naoLidas);
    });
    // Quem fez, só da empresa aberta (como a main: membros do tenant atual); falhou, sem nome.
    void lerMembrosDaEquipe().then((r) => vivo && 'membros' in r && setNomes(new Map(r.membros.filter((m) => m.nome).map((m) => [m.userId, m.nome as string]))));
    return () => {
      vivo = false;
    };
  }, [aoNaoLidas]);

  return (
    <div className="flex max-h-[min(440px,70dvh)] w-full flex-col">
      <div className="flex items-center justify-between gap-2 border-b border-divisor px-3 py-2.5">
        <span className="text-body-strong text-text">Notificações</span>
        <button
          type="button"
          onClick={aoMarcarTodas}
          className="inline-flex items-center gap-1.5 rounded-control px-2 py-1 text-small text-text-muted hover:bg-surface-hover hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:min-h-touch"
        >
          <Icone nome="checkCheck" className="size-3.5" />
          Marcar todas como lidas
        </button>
      </div>
      <button
        type="button"
        onClick={() => {
          aoFechar();
          // F152: com alteração não salva na tela, pergunta antes.
          contexto.antesDeSair(() => contexto.navegar('/atividades'));
        }}
        aria-label={`Tarefas: ${pend?.vencidas ?? '—'} vencidas, ${pend?.hoje ?? '—'} para hoje. Abrir Atividades`}
        className="flex items-center gap-4 border-b border-divisor px-3 py-2.5 text-left text-small text-text-muted hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-text"
      >
        <span className="inline-flex items-center gap-1.5">
          <Icone nome="alertTriangle" className="size-3.5 text-danger" />
          <strong className="tabular-nums text-text">{pend?.vencidas ?? '—'}</strong> vencidas
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Icone nome="clock" className="size-3.5" />
          <strong className="tabular-nums text-text">{pend?.hoje ?? '—'}</strong> para hoje
        </span>
      </button>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {erro && itens === null ? (
          <p className="px-3 py-6 text-center text-small text-text-faint">Não consegui carregar as notificações.</p>
        ) : itens === null ? (
          <p className="px-3 py-6 text-center text-small text-text-faint">Carregando…</p>
        ) : itens.length === 0 ? (
          <p className="px-3 py-6 text-center text-small text-text-faint">Nenhuma notificação</p>
        ) : (
          <ul aria-label="Notificações" className="flex flex-col">
            {itens.map((n) => {
              const naoLida = !n.read_at;
              const clicavel = podeAbrir(n, contexto);
              const deOutra = n.tenant_id && n.tenant_id !== contexto.empresaAtual ? (nomeDaEmpresa(n.tenant_id) ?? 'Outra empresa') : null;
              const atribuidaAMim = n.kind === 'conversation_assigned' && !!usuario && n.meta?.to_member_user_id === usuario;
              const nomeDeQuem = !deOutra && n.meta?.actor_user_id ? (nomes.get(n.meta.actor_user_id) ?? null) : null;
              const conteudo = (
                <>
                  <span aria-hidden="true" className={cn('mt-1.5 size-1.5 shrink-0 rounded-full', naoLida ? 'bg-primary' : 'bg-transparent')} />
                  <Icone nome={n.kind} traco={1.75} className="mt-0.5 size-3.5 shrink-0 text-text-faint" />
                  <span className="min-w-0 flex-1">
                    <span className={cn('block text-small', naoLida ? 'font-bold text-text' : 'text-text-muted')}>
                      {naoLida && <span className="sr-only">Não lida: </span>}
                      {n.title}
                    </span>
                    {n.body && <span className="block truncate text-[11px] text-text-faint">{n.body}</span>}
                    {deOutra && <span className="block text-[11px] font-bold text-primary-text">{deOutra}</span>}
                    <span className="block text-[11px] text-text-faint">
                      {autoria(n.kind, nomeDeQuem)} · {tempoRelativo(n.created_at, agora)}
                    </span>
                  </span>
                </>
              );
              const classe = cn('flex w-full items-start gap-2.5 border-b border-divisor px-3 py-2.5 text-left', atribuidaAMim && 'bg-primary-soft shadow-[inset_2px_0_0_var(--primary)]');
              return (
                <li key={n.id}>
                  {clicavel ? (
                    <button
                      type="button"
                      onClick={() => {
                        aoFechar();
                        abrirNotificacao(n, contexto);
                      }}
                      className={cn(classe, 'hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-text')}
                    >
                      {conteudo}
                    </button>
                  ) : (
                    <div className={classe}>{conteudo}</div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
