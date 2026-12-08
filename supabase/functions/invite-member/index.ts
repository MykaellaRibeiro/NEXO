/**
 * invite-member · P01 (docs/05-BACKEND.md §5; divergências na §8 do PLANO)
 *
 * Convida uma pessoa por email para a empresa, com o papel dela.
 * Entrada: `{ tenant_id, email, role }`, role em owner | admin | agent | viewer.
 * Quem chama: owner OU admin do tenant (a Wolf entrega como admin).
 *
 *   1. já é membro da empresa → 409 `conflict`;
 *   2. cancela o convite pendente do mesmo email (o token muda a cada envio);
 *   3. grava o convite novo;
 *   4. `auth.admin.inviteUserByEmail` com `data.invite_token` e `redirectTo` =
 *      PUBLIC_APP_URL/convite/<token> → `sent_via='email'`. A conta criada aqui
 *      não ganha empresa no `handle_new_user`: entra no `accept_tenant_invite`,
 *      quando define a senha. Conta já confirmada → o Auth recusa
 *      (`email_exists`) e a function manda o link de acesso
 *      (`signInWithOtp`, `shouldCreateUser: false`, template "Magic link") para
 *      a mesma /convite → `sent_via='email'`. Se esse envio falhar, o convite
 *      fica `link_only` (o link é copiado na Equipe) e o `motivo` volta.
 *      Outra falha do envio do convite (SMTP) → convite cancelado e 502
 *      `email_failed`.
 *
 * Devolve `{ invite_id, sent_via, link, motivo? }`.
 *
 * `service_role` BYPASSA RLS a partir do client `admin`. A tranca é o
 * `resolveTenantContext` (quem chama é membro do `tenant_id`) + `has_tenant_role`
 * (owner/admin), e TODA query abaixo filtra `tenant_id = ctx.tenantId`.
 * Nunca loga email nem token.
 */
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveTenantContext } from "../_shared/auth.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

const PAPEIS = new Set(['owner', 'admin', 'agent', 'viewer']);
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// `ilike` sem curinga: o email vira texto literal.
const literalLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const inicio = Date.now();
  let tenantLog: string | null = null;
  const json = (payload: Record<string, unknown>, status: number, outcome: string) => {
    console.log(JSON.stringify({ fn: 'invite-member', tenant_id: tenantLog, ms: Date.now() - inicio, outcome }));
    return new Response(JSON.stringify(payload), {
      status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  };

  try {
    const body = await req.json().catch(() => null);
    const { ctx, response } = await resolveTenantContext(req, body, corsHeaders, '[invite-member]');
    if (!ctx) return response;
    tenantLog = ctx.tenantId;

    const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

    const { data: pode, error: papelErr } = await admin.rpc('has_tenant_role', {
      _tenant_id: ctx.tenantId, _roles: ['owner', 'admin'], _user_id: ctx.userId,
    });
    if (papelErr) {
      console.error(`[invite-member] erro em has_tenant_role: ${JSON.stringify(papelErr)}`);
      return json({ error: 'role_lookup_failed' }, 500, 'role_lookup_failed');
    }
    if (pode !== true) return json({ error: 'forbidden' }, 403, 'forbidden');

    const b = (body ?? {}) as { email?: unknown; role?: unknown };
    const email = String(b.email ?? '').trim().toLowerCase();
    const role = String(b.role ?? '');
    if (!EMAIL_RE.test(email) || email.length > 254 || !PAPEIS.has(role)) {
      return json({ error: 'invalid_input' }, 400, 'invalid_input');
    }
    // D14: convidar como Dono e so do Dono (admin convida admin, agent e viewer) —
    // a mesma regra da `set_member_role`.
    if (role === 'owner') {
      const { data: ehDono, error: donoErr } = await admin.rpc('has_tenant_role', {
        _tenant_id: ctx.tenantId, _roles: ['owner'], _user_id: ctx.userId,
      });
      if (donoErr) {
        console.error(`[invite-member] erro em has_tenant_role (owner): ${JSON.stringify(donoErr)}`);
        return json({ error: 'role_lookup_failed' }, 500, 'role_lookup_failed');
      }
      if (ehDono !== true) return json({ error: 'forbidden' }, 403, 'forbidden');
    }

    const appUrl = (Deno.env.get('PUBLIC_APP_URL') ?? '').replace(/\/+$/, '');
    if (!appUrl) {
      console.error('[invite-member] secret PUBLIC_APP_URL ausente');
      return json({ error: 'missing_public_app_url' }, 500, 'missing_public_app_url');
    }

    // 1. Já é membro? `profiles.email` é a cópia de auth.users.email (handle_new_user).
    const { data: perfis, error: perfisErr } = await admin
      .from('profiles')
      .select('user_id')
      .ilike('email', literalLike(email));
    if (perfisErr) {
      console.error(`[invite-member] erro lendo profiles: ${JSON.stringify(perfisErr)}`);
      return json({ error: 'member_lookup_failed' }, 500, 'member_lookup_failed');
    }
    const userIds = (perfis ?? []).map((p) => p.user_id).filter(Boolean);
    if (userIds.length > 0) {
      const { data: membro, error: membroErr } = await admin
        .from('tenant_members')
        .select('id')
        .eq('tenant_id', ctx.tenantId)
        .in('user_id', userIds)
        .limit(1);
      if (membroErr) {
        console.error(`[invite-member] erro lendo tenant_members: ${JSON.stringify(membroErr)}`);
        return json({ error: 'member_lookup_failed' }, 500, 'member_lookup_failed');
      }
      if ((membro ?? []).length > 0) return json({ error: 'conflict' }, 409, 'conflict');
    }

    // 2. Cancela o pendente do mesmo email (inclusive vencido: o índice único conta ele).
    const { error: cancelErr } = await admin
      .from('tenant_invites')
      .update({ canceled_at: new Date().toISOString() })
      .eq('tenant_id', ctx.tenantId)
      .ilike('email', literalLike(email))
      .is('accepted_at', null)
      .is('canceled_at', null);
    if (cancelErr) {
      console.error(`[invite-member] erro cancelando pendente: ${JSON.stringify(cancelErr)}`);
      return json({ error: 'invite_failed' }, 500, 'cancel_failed');
    }

    // 3. Convite novo.
    const { data: convite, error: insErr } = await admin
      .from('tenant_invites')
      .insert({ tenant_id: ctx.tenantId, email, role, invited_by: ctx.userId, sent_via: 'email' })
      .select('id, token')
      .single();
    if (insErr || !convite) {
      if (insErr?.code === '23505') return json({ error: 'conflict' }, 409, 'conflict_pending');
      console.error(`[invite-member] erro gravando convite: ${JSON.stringify(insErr)}`);
      return json({ error: 'invite_failed' }, 500, 'insert_failed');
    }
    const link = `${appUrl}/convite/${convite.token}`;

    // 4. Email do Auth (conta nova, ou conta convidada que ainda não confirmou).
    const { error: authErr } = await admin.auth.admin.inviteUserByEmail(email, {
      data: { invite_token: convite.token },
      redirectTo: link,
    });

    if (authErr) {
      const code = (authErr as { code?: string }).code;
      const jaTemConta = code === 'email_exists'
        || (authErr.status === 422 && /already (been )?registered/i.test(authErr.message));
      if (jaTemConta) {
        // Conta existente também recebe email: link de acesso (template "Magic
        // link" do Auth) que abre a /convite já com sessão. Não cria conta.
        const { error: otpErr } = await admin.auth.signInWithOtp({
          email,
          options: { shouldCreateUser: false, emailRedirectTo: link },
        });
        if (!otpErr) return json({ invite_id: convite.id, sent_via: 'email', link }, 200, 'email_conta_existente');

        // Sem email: o convite fica pendente como `link_only` e o motivo volta.
        const otpCode = (otpErr as { code?: string }).code;
        console.error(`[invite-member] signInWithOtp falhou: status=${otpErr.status} code=${otpCode ?? '-'}`);
        const { error: upErr } = await admin
          .from('tenant_invites')
          .update({ sent_via: 'link_only' })
          .eq('id', convite.id)
          .eq('tenant_id', ctx.tenantId);
        if (upErr) {
          console.error(`[invite-member] erro marcando link_only: ${JSON.stringify(upErr)}`);
          return json({ error: 'invite_failed' }, 500, 'link_only_update_failed');
        }
        return json({ invite_id: convite.id, sent_via: 'link_only', link, motivo: otpErr.message }, 200, 'link_only');
      }

      // Envio falhou (SMTP padrão recusa email de fora da organização, limite, etc.):
      // convite não fica pendurado como se tivesse ido.
      await admin
        .from('tenant_invites')
        .update({ canceled_at: new Date().toISOString() })
        .eq('id', convite.id)
        .eq('tenant_id', ctx.tenantId);
      // Sem `authErr.message` no log: o Auth às vezes cita o email nela.
      console.error(`[invite-member] inviteUserByEmail falhou: status=${authErr.status} code=${code ?? '-'}`);
      return json({ error: 'email_failed', detail: authErr.message }, 502, 'email_failed');
    }

    return json({ invite_id: convite.id, sent_via: 'email', link }, 200, 'email');
  } catch (e) {
    console.error('[invite-member] exceção:', e instanceof Error ? e.message : String(e));
    return json({ error: 'internal_error' }, 500, 'exception');
  }
});
