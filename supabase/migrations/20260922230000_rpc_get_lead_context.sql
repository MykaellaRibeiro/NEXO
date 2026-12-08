-- ============================================================================
-- B3.4 — get_lead_context: o drawer do lead em UMA chamada.
--
-- O drawer abre de dois lugares: da conversa (Atendimento) e do card (Kanban).
-- Eram dois caminhos de dado para a mesma tela, e duas chances de divergir. Aqui
-- os dois entram pela mesma porta e saem com o MESMO json — quem chama escolhe
-- so por qual ponta conhece o lead.
--
-- SECURITY DEFINER: ESTA FUNCAO BYPASSA A RLS de contacts, conversations, deals,
-- pipeline_stages e team_members. O isolamento e o `is_tenant_member` checado
-- ANTES de qualquer leitura de dado do lead, mais o `tenant_id` repetido em
-- TODOS os joins. Nenhum dos dois e decorativo.
--
-- DTO MINIMO: a lista de colunas abaixo e fechada e escrita a mao. Nada de
-- `select *` — `contacts` tem `client_memory` (historico inteiro da conversa) e
-- `nina_settings` nao entra aqui de jeito nenhum. O drawer recebe o que o drawer
-- mostra.
--
-- NOMES: `pipeline_stages.title` sai como `name`/`stage_name` e `deals.value`
-- sai como `deal_value` — o front foi contratado assim. E alias no retorno; as
-- colunas do banco NAO mudam de nome.
-- ============================================================================

create or replace function public.get_lead_context(
  p_conversation_id uuid default null,
  p_deal_id         uuid default null
)
returns json
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_tenant_id       uuid;
  v_contact_id      uuid;
  v_conversation_id uuid;
  v_deal_id         uuid;
begin
  -- 1. EXATAMENTE UM DOS DOIS. `(a is null) = (b is null)` pega os dois casos de
  -- uma vez: ambos nulos e ambos preenchidos. Receber os dois e ambiguo — se
  -- apontassem para leads diferentes, qual venceria seria decisao escondida.
  if (p_conversation_id is null) = (p_deal_id is null) then
    raise exception 'get_lead_context: informe exatamente um de p_conversation_id ou p_deal_id'
      using errcode = '22023';
  end if;

  -- 2. DE QUEM E O REGISTRO. Uma leitura so, da chave que veio, e sem devolver
  -- nada ainda: aqui so se descobre o tenant.
  if p_conversation_id is not null then
    select c.tenant_id, c.contact_id, c.id
      into v_tenant_id, v_contact_id, v_conversation_id
      from public.conversations c
     where c.id = p_conversation_id;
  else
    select d.tenant_id, d.contact_id, d.id
      into v_tenant_id, v_contact_id, v_deal_id
      from public.deals d
     where d.id = p_deal_id;
  end if;

  -- Registro inexistente e registro sem tenant caem no mesmo ramo da falta de
  -- permissao, de proposito: responder "nao existe" para um id de outro cliente
  -- e responder "existe, mas nao e seu" para outro transforma a mensagem de erro
  -- num jeito de descobrir ids alheios.
  if v_tenant_id is null then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  -- 3. AUTORIZACAO ANTES DE QUALQUER DADO DO LEAD. Nenhuma coluna de nome,
  -- telefone ou valor foi lida ate esta linha.
  if not public.is_tenant_member(v_tenant_id) then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  if v_contact_id is null then
    raise exception 'get_lead_context: registro sem contato vinculado — nao ha lead a montar'
      using errcode = 'P0002';
  end if;

  -- 4. COMPLETA A OUTRA PONTA. Hoje nenhum contato do banco tem mais de um deal
  -- nem mais de uma conversa (maximo 1 de cada, medido em 22/09/2026), entao o
  -- `order by ... desc limit 1` nunca desempata nada na pratica. Ele esta escrito
  -- assim mesmo para que, no dia em que desempatar, a regra seja "o mais recente"
  -- por escrito, e nao a ordem fisica das linhas.
  --
  -- `tenant_id` no where de novo: estamos sem RLS aqui dentro.
  if v_deal_id is null then
    select d.id
      into v_deal_id
      from public.deals d
     where d.contact_id = v_contact_id
       and d.tenant_id  = v_tenant_id
     order by d.created_at desc
     limit 1;
  end if;

  if v_conversation_id is null then
    select c.id
      into v_conversation_id
      from public.conversations c
     where c.contact_id = v_contact_id
       and c.tenant_id  = v_tenant_id
     order by c.created_at desc
     limit 1;
  end if;

  -- 5. O RETORNO. `json_build_object` preserva a ordem das chaves como escritas.
  --
  -- Os `left join` sao o que permite deal ausente ou conversa ausente virarem
  -- `null` em vez de sumirem com a linha inteira: contato que ainda nao tem deal
  -- e caso normal, nao erro.
  --
  -- `team_members` entra com `tenant_id` no ON, e nao so pelo id:
  -- `conversations.assigned_user_id` NAO TEM FK (conferido em 22/09/2026), entao
  -- um id gravado errado poderia trazer o nome de uma pessoa de outro cliente
  -- para dentro do drawer. Sem casar no tenant, `assigned_name` volta null — que
  -- e a resposta honesta, e nao um fallback inventado.
  return (
    select json_build_object(
      'tenant_id',                  v_tenant_id,
      'contact_id',                 ct.id,
      'contact_name',               ct.name,
      'phone_number',               ct.phone_number,
      'source',                     ct.source,
      'conversation_id',            cv.id,
      'conversation_status',        cv.status,
      'assigned_user_id',           cv.assigned_user_id,
      'assigned_name',              tm.name,
      'deal_id',                    d.id,
      'stage_id',                   d.stage_id,
      'stage_name',                 ps.title,
      'stage_position',             ps.position,
      'stage_entered_at',           d.stage_entered_at,
      'stage_entered_at_estimated', d.stage_entered_at_estimated,
      'deal_value',                 d.value,
      'priority',                   d.priority,
      -- TODAS as etapas do tenant, para o seletor do drawer nao precisar de uma
      -- segunda chamada. Ordenado por `position`, que e a ordem do funil.
      'pipeline_stages', coalesce((
        select json_agg(
                 json_build_object(
                   'id',        s.id,
                   'name',      s.title,
                   'position',  s.position,
                   'is_system', s.is_system,
                   'color',     s.color
                 )
                 order by s.position
               )
          from public.pipeline_stages s
         where s.tenant_id = v_tenant_id
      ), '[]'::json)
    )
      from public.contacts ct
      left join public.conversations cv
             on cv.id = v_conversation_id
            and cv.tenant_id = v_tenant_id
      left join public.deals d
             on d.id = v_deal_id
            and d.tenant_id = v_tenant_id
      left join public.pipeline_stages ps
             on ps.id = d.stage_id
            and ps.tenant_id = v_tenant_id
      left join public.team_members tm
             on tm.id = cv.assigned_user_id
            and tm.tenant_id = v_tenant_id
     where ct.id = v_contact_id
       and ct.tenant_id = v_tenant_id
  );
end;
$$;

comment on function public.get_lead_context(uuid, uuid) is
  'Contexto do lead para o drawer, em uma chamada. Aceita p_conversation_id OU p_deal_id '
  '(exatamente um) e devolve o mesmo json nos dois casos. SECURITY DEFINER: bypassa RLS; a '
  'autorizacao e is_tenant_member checado antes de ler qualquer dado do lead, e todo join '
  'repete tenant_id. Aliases: pipeline_stages.title sai como name/stage_name, deals.value '
  'sai como deal_value. assigned_name e null quando assigned_user_id nao casa com nenhum '
  'team_members do tenant (a coluna nao tem FK). '
  'Erros: 42501 insufficient_privilege (nao membro, ou registro inexistente), '
  '22023 quando os dois argumentos vem nulos ou os dois preenchidos, '
  'P0002 quando o registro nao tem contato vinculado.';

-- Leitura so para quem tem sessao. O Postgres concede EXECUTE a PUBLIC por
-- padrao, e PUBLIC inclui `anon` — o papel da chave publica do navegador antes
-- do login.
revoke all on function public.get_lead_context(uuid, uuid) from public;
grant execute on function public.get_lead_context(uuid, uuid) to authenticated;
