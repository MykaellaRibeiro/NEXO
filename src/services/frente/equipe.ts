// F95 (13/11, decisão da tech lead): as funções da tela Equipe (/equipe) saem do src/services/api.ts e
// ficam aqui, importadas só pela rota dela (o chunk do api.ts, que toda rota baixa, não as
// carrega mais). Mesmas regras do bloco "Front novo": marcador literal acima de cada export,
// corpo inteiro no try, { ok }, filtro de tenant, colunas explícitas, log só com o código.
// Os ajudantes comuns (codigoDoErro, rpcSemTipo, erroSimples, SEM_LINHA) ficam no api.ts.
import { supabase } from '@/integrations/supabase/client';
import { getActiveTenantId } from '@/lib/activeTenant';
import { codigoDoErro, rpcSemTipo, erroSimples, SEM_LINHA, type ErroSimples, type Resposta } from '@/services/api';

// --- Front novo · EQUIPE ---
// D19 · Equipe (/equipe). Cópias do antigo: src/components/Team.tsx e
// src/services/api.ts da origin/main (d9a37de). Nada aqui lança: cada função devolve
// { ok }, e o log leva só o código do erro — nunca o objeto do erro, a mensagem crua nem
// o token de convite. Papel, remoção, convites e a entrega são DEFINER no banco (quem
// tranca é a função: owner/admin, "ninguém muda o próprio papel", "último dono"); o
// convite é a Edge `invite-member`, que roda com a chave de servidor (usa `auth.admin`) e
// confere o papel de quem chama.

export type PapelNaEmpresa = 'owner' | 'admin' | 'agent' | 'viewer';
const PAPEIS_NA_EMPRESA: readonly string[] = ['owner', 'admin', 'agent', 'viewer'];
const papelLido = (r: unknown): PapelNaEmpresa => (PAPEIS_NA_EMPRESA.includes(String(r)) ? (String(r) as PapelNaEmpresa) : 'viewer');

/** Um membro com acesso à empresa (`tenant_members`), com nome e e-mail da `list_tenant_members`. */
export interface MembroDaEquipe {
  /** `tenant_members.id`. */
  id: string;
  userId: string;
  papel: PapelNaEmpresa;
  nome: string | null;
  email: string | null;
  entrouEm: string;
  /** Conta da equipe Wolf (`membros_equipe_wolf`): só o selo; a permissão é o papel. */
  daWolf: boolean;
}

/** Um convite pendente (`list_tenant_invites`: sem aceite, sem cancelamento, não vencido). */
export interface ConviteDaEquipe {
  id: string;
  email: string;
  papel: PapelNaEmpresa;
  criadoEm: string;
  expiraEm: string;
  /** `email` = foi por e-mail (o link só vale a partir do e-mail); `link_only` = só o link. */
  envio: 'email' | 'link_only' | null;
  /** Só para o "Copiar link" (área de transferência). Nunca em log, toast, URL ou tela. */
  token: string;
}

/** Erro de RPC → código nosso, pelo prefixo "codigo: texto" que as RPCs da D14 usam e pelo
 *  `message` das da P01 ('forbidden', 'not_found', 'invalid_input' com o motivo em `details`). */
export type ErroDaEquipe = 'proprio' | 'ultimo_dono' | 'so_dono' | 'forbidden' | 'not_found' | 'invalid_input' | 'unknown';
function erroDaEquipe(e: unknown): { error: ErroDaEquipe; detalhe?: string } {
  const { code, message, details } = (e ?? {}) as { code?: string; message?: string; details?: string };
  const m = typeof message === 'string' ? message : '';
  if (m.startsWith('ultimo_dono')) return { error: 'ultimo_dono' };
  if (/^invalid_input: voce nao (muda o proprio papel|remove a si mesmo)/.test(m)) return { error: 'proprio' };
  if (/^papel_negado: so o dono (mexe em|remove) dono/.test(m)) return { error: 'so_dono' };
  if (code === '42501' || m === 'forbidden' || m.startsWith('papel_negado') || m.startsWith('linha_de_outro_tenant')) return { error: 'forbidden' };
  if (m === 'not_found') return { error: 'not_found' };
  // `hand_over_tenant` devolve o motivo em pt-BR no `details` (docs/03-FLUXO.md §16).
  if (m === 'invalid_input' && typeof details === 'string' && details.trim()) return { error: 'invalid_input', detalhe: details.trim() };
  return { error: 'unknown' };
}

/** Front novo · igual a src/components/Team.tsx:147-178 da origin/main (d9a37de): os
 *  membros (`tenant_members`: id, user_id, role, created_at, do tenant), o nome e o e-mail
 *  (`list_tenant_members`) e o selo da equipe Wolf (`membros_equipe_wolf`; se falhar, sem
 *  selo, como o antigo). Diferente do antigo: sem nome e e-mail, é erro (o antigo mostrava
 *  "Convite aceito, nome não informado"). Nunca lança. */
export async function lerMembrosDaEquipe(): Promise<{ ok: true; membros: MembroDaEquipe[] } | { ok: false; error: 'forbidden' | 'unknown' }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    type Linha = { id: string; user_id: string; role: string; created_at: string };
    const [mem, wolf, nomes] = await Promise.all([
      supabase.from('tenant_members').select('id, user_id, role, created_at').eq('tenant_id', tenantId) as unknown as PromiseLike<{ data: Linha[] | null; error: unknown }>,
      rpcSemTipo('membros_equipe_wolf', { p_tenant_id: tenantId }),
      rpcSemTipo('list_tenant_members', { p_tenant_id: tenantId }),
    ]);
    if (mem.error) throw mem.error;
    if (nomes.error) throw nomes.error;
    if (wolf.error) console.error('[API] membros_equipe_wolf falhou:', { code: codigoDoErro(wolf.error) });
    const daWolf = new Set(((wolf.error ? [] : wolf.data ?? []) as { user_id: string }[]).map((w) => w.user_id));
    const porUsuario = new Map(((nomes.data ?? []) as { user_id: string; full_name: string | null; email: string | null }[]).map((n) => [n.user_id, n]));
    return {
      ok: true,
      membros: (mem.data ?? []).map((m) => ({
        id: m.id,
        userId: m.user_id,
        papel: papelLido(m.role),
        nome: porUsuario.get(m.user_id)?.full_name?.trim() || null,
        email: porUsuario.get(m.user_id)?.email?.trim() || null,
        entrouEm: m.created_at,
        daWolf: daWolf.has(m.user_id),
      })),
    };
  } catch (e) {
    const code = codigoDoErro(e);
    console.error('[API] lerMembrosDaEquipe falhou:', { code });
    return { ok: false, error: code === '42501' ? 'forbidden' : 'unknown' };
  }
}

/** Front novo · igual a src/components/Team.tsx:148-150 da origin/main (d9a37de):
 *  `list_tenant_invites` (owner e admin; DEFINER), com o `token` para o "Copiar link"
 *  (migration 20261106140200, que o devolve). Nunca lança. */
export async function lerConvitesPendentes(): Promise<{ ok: true; convites: ConviteDaEquipe[] } | { ok: false; error: ErroDaEquipe }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const { data, error } = await rpcSemTipo('list_tenant_invites', { p_tenant_id: tenantId });
    if (error) throw error;
    type Linha = { id: string; email: string; role: string; created_at: string; expires_at: string; sent_via: string | null; token: string };
    return {
      ok: true,
      convites: ((data ?? []) as Linha[]).map((i) => ({
        id: i.id,
        email: i.email,
        papel: papelLido(i.role),
        criadoEm: i.created_at,
        expiraEm: i.expires_at,
        envio: i.sent_via === 'email' || i.sent_via === 'link_only' ? i.sent_via : null,
        token: i.token,
      })),
    };
  } catch (e) {
    console.error('[API] lerConvitesPendentes falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroDaEquipe(e).error };
  }
}

/** Front novo · igual a src/components/Team.tsx:365-392 da origin/main (d9a37de): a Edge
 *  `invite-member` ({ tenant_id, email, role }) cancela o pendente do mesmo e-mail e cria
 *  um novo (reenviar é convidar de novo, Team.tsx:402-407). Volta `email` (foi por e-mail)
 *  ou `link_only` com o link (o envio falhou; o motivo vem junto). O erro vem do corpo da
 *  Edge (`context`, como em Team.tsx:55-61): conflict · invalid_input · forbidden ·
 *  email_failed. Nunca lança; o link não vai para o log. */
export async function convidarMembro(
  email: string,
  papel: PapelNaEmpresa,
): Promise<{ ok: true; envio: 'email' } | { ok: true; envio: 'link_only'; link: string } | { ok: false; error: 'conflict' | 'invalid_input' | 'forbidden' | 'email_failed' | 'unknown' }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const { data, error } = await supabase.functions.invoke('invite-member', { body: { tenant_id: tenantId, email: email.trim().toLowerCase(), role: papel } });
    if (error) {
      let codigo = 'unknown';
      try {
        const corpo = await (error as { context?: Response }).context?.clone().json();
        if (corpo && typeof corpo.error === 'string') codigo = corpo.error;
      } catch {
        /* corpo ilegível: fica 'unknown' */
      }
      console.error('[API] convidarMembro falhou:', { code: codigo });
      return { ok: false, error: (['conflict', 'invalid_input', 'forbidden', 'email_failed'] as const).find((c) => c === codigo) ?? 'unknown' };
    }
    // CX1511: o `motivo` do `link_only` é o texto cru do Auth (`otpErr.message`), erro técnico: não
    // volta para a tela.
    const r = (data ?? {}) as { sent_via?: string; link?: string };
    if (r.sent_via === 'link_only' && typeof r.link === 'string') return { ok: true, envio: 'link_only', link: r.link };
    return { ok: true, envio: 'email' };
  } catch (e) {
    console.error('[API] convidarMembro falhou:', { code: codigoDoErro(e) ?? 'lançou' });
    return { ok: false, error: 'unknown' };
  }
}

/** Front novo · igual a src/components/Team.tsx:480-490 da origin/main (d9a37de):
 *  `cancel_invite` marca `canceled_at` (o convite não é apagado). Nunca lança. */
export async function cancelarConvite(conviteId: string): Promise<{ ok: true } | { ok: false; error: ErroDaEquipe }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const { error } = await rpcSemTipo('cancel_invite', { p_tenant_id: tenantId, p_invite_id: conviteId });
    if (error) throw error;
    return { ok: true };
  } catch (e) {
    console.error('[API] cancelarConvite falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroDaEquipe(e).error };
  }
}

/** Front novo · envelope de setMemberRole (api.ts:2340-2347) da origin/main
 *  (d9a37de): `set_member_role(p_tenant_id, p_user_id, p_role)`. Nunca lança. */
export async function trocarPapel(userId: string, papel: PapelNaEmpresa): Promise<{ ok: true } | { ok: false; error: ErroDaEquipe }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const { error } = await rpcSemTipo('set_member_role', { p_tenant_id: tenantId, p_user_id: userId, p_role: papel });
    if (error) throw error;
    return { ok: true };
  } catch (e) {
    console.error('[API] trocarPapel falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroDaEquipe(e).error };
  }
}

/** Front novo · envelope de removeMember (api.ts:2349-2356) da origin/main
 *  (d9a37de): `remove_member(p_tenant_id, p_user_id)` apaga o acesso. Nunca lança. */
export async function removerMembro(userId: string): Promise<{ ok: true } | { ok: false; error: ErroDaEquipe }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const { error } = await rpcSemTipo('remove_member', { p_tenant_id: tenantId, p_user_id: userId });
    if (error) throw error;
    return { ok: true };
  } catch (e) {
    console.error('[API] removerMembro falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroDaEquipe(e).error };
  }
}

/** Front novo · igual a src/components/Team.tsx:409-421 da origin/main (d9a37de):
 *  `hand_over_tenant(p_tenant_id)` — o dono que entrega passa a admin e sai do
 *  atendimento; só depois que o dono do cliente entrou (senão `invalid_input` com o
 *  motivo em pt-BR, que volta em `detalhe`). Nunca lança. */
export async function entregarEmpresa(): Promise<{ ok: true } | { ok: false; error: ErroDaEquipe; detalhe?: string }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const { error } = await rpcSemTipo('hand_over_tenant', { p_tenant_id: tenantId });
    if (error) throw error;
    return { ok: true };
  } catch (e) {
    console.error('[API] entregarEmpresa falhou:', { code: codigoDoErro(e) });
    return { ok: false, ...erroDaEquipe(e) };
  }
}

/** Front novo · igual a src/components/Team.tsx:193-197 da origin/main (d9a37de): canal
 *  de `team_members` da empresa ativa (filtro `tenant_id`); cada evento só avisa
 *  (`aoMudar`), e quem chama relê pelo api. `cancelar` sai do canal (troca de empresa e
 *  saída da tela). Nunca lança. */
export function assinarEquipe(aoMudar: () => void): { ok: true; cancelar: () => void } | { ok: false; error: 'unknown' } {
  let ativo = true;
  let canal: ReturnType<typeof supabase.channel> | null = null;
  const cancelar = () => {
    ativo = false;
    const c = canal;
    canal = null;
    if (!c) return;
    // `unsubscribe` (sai do canal e o tira da lista), e não `removeChannel` como o antigo:
    // o `removeChannel` do último canal desconecta o socket, e o canal da empresa nova,
    // criado logo depois (troca de empresa), cai na janela "desconectando", em que o
    // realtime-js 2.84 ignora o `connect()` — e nunca entra (roteiro D19, cenário 9).
    try {
      void c.unsubscribe().catch(() => undefined);
    } catch {
      console.error('[Realtime] unsubscribe da Equipe falhou');
    }
  };
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    canal = supabase
      .channel(`team-members-changes-${tenantId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'team_members', filter: `tenant_id=eq.${tenantId}` }, () => {
        if (ativo) aoMudar();
      });
    canal.subscribe();
    return { ok: true, cancelar };
  } catch (e) {
    console.error('[Realtime] assinarEquipe falhou:', { code: codigoDoErro(e) ?? 'lançou' });
    cancelar();
    return { ok: false, error: 'unknown' };
  }
}

// --- Front novo · EQUIPE · times, funções, roteamento e meta (D19b) ---
// Cópias do antigo (src/services/api.ts da origin/main, 5effd0c), no formato do bloco:
// { ok }, nunca lançam, log só com o código. As escritas conferem a linha gravada
// (`.select('id').single()`, como o `assertWrote` do antigo): a RLS que recusa sem erro
// (0 linhas) volta como 'forbidden', nunca como gravado.

export interface LinhaDeRoteamento {
  /** `team_members.id`. */
  id: string;
  email: string | null;
  userId: string | null;
  status: string | null;
  timeId: string | null;
  funcaoId: string | null;
}
export interface TimeDaEquipe {
  id: string;
  nome: string;
  descricao: string | null;
  /** Como a main grava (o valor calculado do token); dado, mostrado como veio. */
  cor: string | null;
}
export interface FuncaoDaEquipe {
  id: string;
  nome: string;
  descricao: string | null;
}

/** Front novo · envelope de fetchTeam (api.ts:1474) da origin/main (5effd0c),
 *  só com as colunas que a tela usa: as linhas de roteamento (`team_members`) da empresa. */
export async function lerRoteamento(): Promise<{ ok: true; linhas: LinhaDeRoteamento[] } | { ok: false; error: ErroSimples }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    type Linha = { id: string; email: string | null; user_id: string | null; status: string | null; team_id: string | null; function_id: string | null };
    const { data, error } = (await (supabase.from('team_members').select('id, email, user_id, status, team_id, function_id').eq('tenant_id', tenantId) as unknown as Resposta)) as { data: Linha[] | null; error: unknown };
    if (error) throw error;
    return { ok: true, linhas: (data ?? []).map((l) => ({ id: l.id, email: l.email, userId: l.user_id, status: l.status, timeId: l.team_id, funcaoId: l.function_id })) };
  } catch (e) {
    console.error('[API] lerRoteamento falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroSimples(e) };
  }
}

/** Front novo · envelope de fetchTeams (api.ts:1585) da origin/main: times ativos, por nome. */
export async function lerTimes(): Promise<{ ok: true; times: TimeDaEquipe[] } | { ok: false; error: ErroSimples }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    type Linha = { id: string; name: string; description: string | null; color: string | null };
    const { data, error } = (await (supabase.from('teams').select('id, name, description, color').eq('tenant_id', tenantId).eq('is_active', true).order('name', { ascending: true }) as unknown as Resposta)) as {
      data: Linha[] | null;
      error: unknown;
    };
    if (error) throw error;
    return { ok: true, times: (data ?? []).map((t) => ({ id: t.id, nome: t.name, descricao: t.description || null, cor: t.color || null })) };
  } catch (e) {
    console.error('[API] lerTimes falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroSimples(e) };
  }
}

/** Front novo · envelope de fetchTeamFunctions (api.ts:1639) da origin/main: funções ativas, por nome. */
export async function lerFuncoes(): Promise<{ ok: true; funcoes: FuncaoDaEquipe[] } | { ok: false; error: ErroSimples }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    type Linha = { id: string; name: string; description: string | null };
    const { data, error } = (await (supabase.from('team_functions').select('id, name, description').eq('tenant_id', tenantId).eq('is_active', true).order('name', { ascending: true }) as unknown as Resposta)) as {
      data: Linha[] | null;
      error: unknown;
    };
    if (error) throw error;
    return { ok: true, funcoes: (data ?? []).map((f) => ({ id: f.id, nome: f.name, descricao: f.description || null })) };
  } catch (e) {
    console.error('[API] lerFuncoes falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroSimples(e) };
  }
}

/** Uma escrita de uma linha, com a confirmação do antigo (`.select('id').single()`). */
async function escreverUma(nome: string, f: (tenantId: string) => Resposta): Promise<{ ok: true; id: string } | { ok: false; error: ErroSimples }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const { data, error } = await f(tenantId);
    if (error) throw error;
    const id = (data as { id?: string } | null)?.id;
    if (!id) throw SEM_LINHA;
    return { ok: true, id };
  } catch (e) {
    console.error(`[API] ${nome} falhou:`, { code: codigoDoErro(e) });
    return { ok: false, error: erroSimples(e) };
  }
}

/** Front novo · envelope de createTeam (api.ts:1598) da origin/main: a cor vem
 *  sempre da tela (o valor calculado do token, como a main grava). */
export function criarTime(t: { nome: string; descricao: string | null; cor: string }) {
  return escreverUma('criarTime', (tenantId) => supabase.from('teams').insert({ name: t.nome, description: t.descricao, color: t.cor, user_id: null, tenant_id: tenantId }).select('id').single() as unknown as Resposta);
}

/** Front novo · envelope de updateTeam (api.ts:1615) da origin/main: nome, descrição ou cor. */
export function alterarTime(id: string, mudou: { nome?: string; descricao?: string | null; cor?: string }) {
  return escreverUma('alterarTime', (tenantId) => {
    const colunas: Record<string, unknown> = {};
    if (mudou.nome !== undefined) colunas.name = mudou.nome;
    if (mudou.descricao !== undefined) colunas.description = mudou.descricao ?? '';
    if (mudou.cor !== undefined) colunas.color = mudou.cor;
    return supabase.from('teams').update(colunas).eq('id', id).eq('tenant_id', tenantId).select('id').single() as unknown as Resposta;
  });
}

/** Front novo · envelope de deleteTeam (api.ts:1627) da origin/main: o time não
 *  é apagado, sai da lista (`is_active = false`). */
export function desativarTime(id: string) {
  return escreverUma('desativarTime', (tenantId) => supabase.from('teams').update({ is_active: false }).eq('id', id).eq('tenant_id', tenantId).select('id').single() as unknown as Resposta);
}

/** Front novo · envelope de createTeamFunction (api.ts:1652) da origin/main. */
export function criarFuncao(f: { nome: string; descricao: string | null }) {
  return escreverUma('criarFuncao', (tenantId) => supabase.from('team_functions').insert({ name: f.nome, description: f.descricao, user_id: null, tenant_id: tenantId }).select('id').single() as unknown as Resposta);
}

/** Front novo · envelope de updateTeamFunction (api.ts:1668) da origin/main. */
export function alterarFuncao(id: string, mudou: { nome?: string; descricao?: string | null }) {
  return escreverUma('alterarFuncao', (tenantId) => {
    const colunas: Record<string, unknown> = {};
    if (mudou.nome !== undefined) colunas.name = mudou.nome;
    if (mudou.descricao !== undefined) colunas.description = mudou.descricao ?? '';
    return supabase.from('team_functions').update(colunas).eq('id', id).eq('tenant_id', tenantId).select('id').single() as unknown as Resposta;
  });
}

/** Front novo · envelope de deleteTeamFunction (api.ts:1680) da origin/main: `is_active = false`. */
export function desativarFuncao(id: string) {
  return escreverUma('desativarFuncao', (tenantId) => supabase.from('team_functions').update({ is_active: false }).eq('id', id).eq('tenant_id', tenantId).select('id').single() as unknown as Resposta);
}

/** Front novo · envelope de updateTeamMember (api.ts:1549) da origin/main com
 *  `team_id` ou `function_id` (Team.tsx:456-466): o time ou a função da linha de roteamento. */
export function definirRoteamento(linhaId: string, mudou: { timeId: string | null } | { funcaoId: string | null }) {
  return escreverUma('definirRoteamento', (tenantId) => {
    const colunas = 'timeId' in mudou ? { team_id: mudou.timeId } : { function_id: mudou.funcaoId };
    return supabase.from('team_members').update(colunas).eq('id', linhaId).eq('tenant_id', tenantId).select('id').single() as unknown as Resposta;
  });
}

/** Front novo · envelope de fetchDashboardResumo (api.ts:3389) da origin/main com
 *  o período nulo: só a receita do mês e a meta (`dashboard_resumo`, com a visibilidade de
 *  quem olha — o agent vê a carteira dele). */
export async function lerMetaDoMes(): Promise<{ ok: true; receitaMes: number; meta: number | null } | { ok: false; error: ErroSimples }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const { data, error } = await rpcSemTipo('dashboard_resumo', { p_tenant_id: tenantId, p_from: null, p_to: null });
    if (error) throw error;
    const r = ((Array.isArray(data) ? data[0] : data) ?? {}) as { receita_mes?: number | string | null; meta_mensal?: number | string | null };
    return { ok: true, receitaMes: Number(r.receita_mes ?? 0), meta: r.meta_mensal == null ? null : Number(r.meta_mensal) };
  } catch (e) {
    console.error('[API] lerMetaDoMes falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroSimples(e) };
  }
}
