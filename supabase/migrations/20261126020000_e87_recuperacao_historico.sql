-- e87 PR 3 (26/11) · MENSAGEM GRAVADA COMO HISTORICO, sem efeito colateral.
--
-- Por que: todo INSERT em `messages` dispara 3 gatilhos AFTER que mexem em outra coisa:
--   - update_conversation_last_message: conversa sobe (last_message_at = now) e o contato
--     ganha last_activity = now;
--   - followup_relogio: mensagem do lead zera followup_count/followup_next_at (cancela o
--     follow-up agendado);
--   - notificar_mensagem_nova: conversa humana -> aviso new_message com 140 caracteres do texto.
-- Para mensagem RECUPERADA (script scripts/recuperacao/evolution.ts) e para a atrasada de
-- conversa encerrada do evolution-webhook (e87 PR 1, "so historico"), nada disso pode
-- acontecer. Decisao (26/11): os 3 gatilhos saem na hora quando a marca local da transacao
-- `nexo.recuperacao` = 'on', e SO a gravar_mensagens_recuperadas (DEFINER, so service_role)
-- liga a marca (set_config local). Insert comum continua disparando os 3.
--
-- As 3 funcoes abaixo sao as de producao em 26/11 (pg_get_functiondef), so com a guarda nova.
-- Nenhuma escreve em nina_processing_queue (nenhum gatilho de messages escreve).

set lock_timeout = '3s';

CREATE OR REPLACE FUNCTION public.update_conversation_last_message()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  -- e87 PR 3 (20261126020000): mensagem gravada como HISTORICO pela
  -- gravar_mensagens_recuperadas (marca local da transacao) nao mexe em nada.
  IF current_setting('nexo.recuperacao', true) = 'on' THEN
    RETURN NEW;
  END IF;
  UPDATE public.conversations
    SET last_message_at = NOW(), updated_at = NOW()
    WHERE id = NEW.conversation_id;
  UPDATE public.contacts
    SET last_activity = NOW(), updated_at = NOW()
    WHERE id = (SELECT contact_id FROM public.conversations WHERE id = NEW.conversation_id);
  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.followup_relogio()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_delay integer;
  v_conv  record;
BEGIN
  -- e87 PR 3 (20261126020000): mensagem gravada como HISTORICO pela
  -- gravar_mensagens_recuperadas (marca local da transacao) nao mexe em nada.
  IF current_setting('nexo.recuperacao', true) = 'on' THEN
    RETURN NULL;
  END IF;
  SELECT c.status, c.followup_liberado, c.tenant_id
    INTO v_conv
  FROM public.conversations c
  WHERE c.id = NEW.conversation_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- Mensagem de um tenant nao mexe no relogio da conversa de outro. Conversa sem
  -- tenant tambem nao: sem tenant nao ha de quem ser o relogio.
  IF v_conv.tenant_id IS NULL OR NEW.tenant_id IS DISTINCT FROM v_conv.tenant_id THEN
    RAISE WARNING 'followup_relogio: mensagem % (tenant %) aponta conversa % (tenant %) — relogio intacto',
      NEW.id, NEW.tenant_id, NEW.conversation_id, v_conv.tenant_id;
    RETURN NULL;
  END IF;

  -- MENSAGEM DO LEAD: zera a rodada inteira.
  --
  -- `followup_next_at = NULL` e nao "agora + N": o relogio conta da ULTIMA
  -- MENSAGEM DA NINA, e a Nina ainda nao respondeu esta. Quando ela responder, o
  -- ramo de baixo agenda. Deixar um vencimento aqui faria a cadencia contar a
  -- partir da fala do lead, que e o oposto da regra.
  IF NEW.from_type = 'user' THEN
    UPDATE public.conversations
    SET followup_count   = 0,
        followup_next_at = NULL
    WHERE id = NEW.conversation_id
      AND (followup_count <> 0 OR followup_next_at IS NOT NULL);
    RETURN NULL;
  END IF;

  -- PESSOA ASSUMIU A FALA: a Nina nao cobra em cima de atendimento humano. Nao
  -- zera o contador (a rodada continua sendo a mesma se ela voltar), so tira o
  -- vencimento do caminho.
  IF NEW.from_type = 'human' THEN
    UPDATE public.conversations
    SET followup_next_at = NULL
    WHERE id = NEW.conversation_id
      AND followup_next_at IS NOT NULL;
    RETURN NULL;
  END IF;

  -- MENSAGEM DA NINA: (re)agenda.
  --
  -- As TRES condicoes de disparo sao conferidas aqui, e nao so na varredura: uma
  -- conversa que ja foi para o vendedor nao deve nem ficar com vencimento
  -- marcado, senao um toggle ligado depois a faria cobrar um lead que ja esta com
  -- gente. A terceira condicao (estagio com is_ai_managed) e do deal, muda sem
  -- passar por aqui, e por isso e conferida na varredura — este ponto so garante
  -- que a linha nao nasce agendada quando ja e obvio que nao deve.
  IF NEW.from_type <> 'nina' THEN
    RETURN NULL;
  END IF;

  -- e72: `followup_liberado` (nunca teve handoff, ou voltou para a IA depois do ultimo)
  -- em vez de `handoff_at IS NOT NULL`.
  IF v_conv.status <> 'nina' OR NOT v_conv.followup_liberado THEN
    RETURN NULL;
  END IF;

  SELECT s.followup_delay_hours INTO v_delay
  FROM public.nina_settings s
  WHERE s.tenant_id = v_conv.tenant_id;

  -- Sem linha de settings, o default da coluna. Tenant sem configuracao nao e
  -- motivo para a conversa ficar sem relogio — o toggle e que decide se alguem
  -- vai ler este vencimento.
  v_delay := COALESCE(v_delay, 26);

  -- NAO checamos `followup_enabled` aqui DE PROPOSITO: o vencimento e um fato do
  -- relogio, nao uma decisao de produto. Assim, ligar o toggle passa a valer para
  -- as conversas que ja estao em andamento, em vez de so para as que receberem
  -- mensagem depois.
  --
  -- Uma resposta da Nina vira N linhas (chunks) e portanto N execucoes desta
  -- trigger, todas gravando o mesmo `now() + delay` com segundos de diferenca. A
  -- ultima vence, que e exatamente "contar a partir da ultima mensagem dela".
  UPDATE public.conversations
  SET followup_next_at = NEW.created_at + make_interval(hours => v_delay)
  WHERE id = NEW.conversation_id;

  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION public.notificar_mensagem_nova()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_conv        record;
  v_responsavel uuid;
  v_contato     text;
begin
  -- e87 PR 3 (20261126020000): mensagem gravada como HISTORICO pela
  -- gravar_mensagens_recuperadas (marca local da transacao) nao mexe em nada.
  IF current_setting('nexo.recuperacao', true) = 'on' THEN
    RETURN NULL;
  END IF;
  -- Filtro mais barato primeiro: só a mensagem VINDA DO LEAD.
  if new.from_type::text <> 'user' then
    return null;
  end if;

  select c.tenant_id, c.contact_id, c.assigned_user_id, c.status
    into v_conv
    from public.conversations c
   where c.id = new.conversation_id;

  if not found or v_conv.tenant_id is null then
    return null;
  end if;

  if v_conv.status::text <> 'human' then
    return null;
  end if;

  -- Responsável só para o caso de teto estourado; pode ser nulo.
  if v_conv.assigned_user_id is not null then
    select m.user_id into v_responsavel
      from public.team_members m
     where m.id = v_conv.assigned_user_id and m.tenant_id = v_conv.tenant_id;
  end if;

  select ct.name into v_contato from public.contacts ct where ct.id = v_conv.contact_id;

  insert into public.notifications (
    tenant_id, recipient_user_id, kind, title, body, conversation_id, contact_id, meta
  )
  select
    v_conv.tenant_id,
    r.user_id,
    'new_message',
    'Nova mensagem de ' || coalesce(nullif(btrim(v_contato), ''), 'contato sem nome'),
    left(coalesce(new.content, ''), 140),
    new.conversation_id,
    v_conv.contact_id,
    jsonb_build_object(
      'message_id',         new.id,
      'conversation_id',    new.conversation_id,
      'contact_id',         v_conv.contact_id,
      'from_type',          new.from_type,
      'message_type',       new.type,
      'assigned_member_id', v_conv.assigned_user_id,
      'actor_user_id',      auth.uid(),
      'sent_at',            new.sent_at
    )
    from public.destinatarios_do_tenant(v_conv.tenant_id, auth.uid(), v_responsavel) as r(user_id)
   where not exists (
           select 1 from public.notifications n
            where n.kind              = 'new_message'
              and n.conversation_id   = new.conversation_id
              and n.recipient_user_id = r.user_id
              and n.read_at is null
         );

  return null;
end;
$function$;

-- Grava mensagens do LEAD como historico: conversa desta empresa (nunca cria contato nem
-- conversa), status 'read' (historico nao vira "nao lida"), sem fila, sem IA, sem mexer na
-- conversa (marca acima). O unico (tenant_id, whatsapp_message_id) segura a duplicata.
-- Item: {conversation_id, whatsapp_message_id, type, content, media_type, sent_at, metadata,
-- reply_to_id?}. E87-C1: created_at = sent_at (hora real da mensagem, nunca now()): o
-- contexto da IA (nina-orchestrator, ultimas 40 por created_at) fica na ordem real.
-- reply_to_id so quando a original e desta empresa. Tambem e o caminho do "so historico"
-- do evolution-webhook (e87 PR 1).
-- Retorno: contagens + ids das inseridas (o webhook sobe a midia pela linha gravada).
create or replace function public.gravar_mensagens_recuperadas(p_tenant_id uuid, p_itens jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'public'
as $$
declare
  v_dono uuid;
  v_item jsonb;
  v_id uuid;
  v_inseridas integer := 0;
  v_ja_existiam integer := 0;
  v_recusadas integer := 0;
  v_ids jsonb := '[]'::jsonb;
begin
  if p_tenant_id is null then
    raise exception 'tenant_obrigatorio: informe p_tenant_id' using errcode = '22023';
  end if;
  if jsonb_typeof(p_itens) is distinct from 'array' or jsonb_array_length(p_itens) > 500 then
    raise exception 'itens_invalidos: lista de ate 500 itens' using errcode = '22023';
  end if;
  -- Mesmo dono que o evolution-webhook grava (nina_settings.user_id); messages.user_id e obrigatorio.
  select ns.user_id into v_dono from public.nina_settings ns where ns.tenant_id = p_tenant_id limit 1;
  if v_dono is null then
    raise exception 'empresa_sem_configuracao' using errcode = '22023';
  end if;

  perform set_config('nexo.recuperacao', 'on', true);
  for v_item in select value from jsonb_array_elements(p_itens) loop
    if coalesce(v_item->>'whatsapp_message_id', '') = ''
       or coalesce(v_item->>'sent_at', '') = ''
       or not exists (select 1 from public.conversations c
                       where c.id = (v_item->>'conversation_id')::uuid and c.tenant_id = p_tenant_id) then
      v_recusadas := v_recusadas + 1;
      continue;
    end if;
    v_id := null;
    insert into public.messages (conversation_id, whatsapp_message_id, content, type, from_type, status,
                                 media_type, media_url, user_id, tenant_id, sent_at, created_at, reply_to_id, metadata)
    values ((v_item->>'conversation_id')::uuid, v_item->>'whatsapp_message_id', v_item->>'content',
            (v_item->>'type')::message_type, 'user', 'read',
            nullif(v_item->>'media_type', ''), null, v_dono, p_tenant_id, (v_item->>'sent_at')::timestamptz,
            (v_item->>'sent_at')::timestamptz,
            (select o.id from public.messages o
              where o.id = nullif(v_item->>'reply_to_id', '')::uuid and o.tenant_id = p_tenant_id),
            coalesce(v_item->'metadata', '{}'::jsonb) || jsonb_build_object('recuperada', 'e87'))
    on conflict (tenant_id, whatsapp_message_id) where whatsapp_message_id is not null do nothing
    returning id into v_id;
    if v_id is null then
      v_ja_existiam := v_ja_existiam + 1;
    else
      v_inseridas := v_inseridas + 1;
      v_ids := v_ids || to_jsonb(v_id);
    end if;
  end loop;
  perform set_config('nexo.recuperacao', 'off', true);

  return jsonb_build_object('inseridas', v_inseridas, 'ja_existiam', v_ja_existiam, 'recusadas', v_recusadas, 'ids', v_ids);
end;
$$;

revoke all on function public.gravar_mensagens_recuperadas(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.gravar_mensagens_recuperadas(uuid, jsonb) to service_role;
