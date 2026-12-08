-- ============================================================================
-- B2.5 (2/3) — correção de dado, SÓ nos ids listados em 27/09 (B2.5 passo 1).
--
-- REGRAS:
--   deal com won_at e lost_at juntos: etapa atual Ganho -> lost_* = null;
--     Perdido -> won_at = null; etapa comum -> as duas null e stage='in_progress'
--     (igual move_deal_stage). O único caso é Ganho (is_system, stage='won'), e
--     lost_reason/lost_reason_id já são null: só lost_at muda.
--   conversa human sem handoff_origin: 'human'. O CHECK aceita human|ai|stage;
--     o único caminho que deixava NULL era o "Assumir" de uma pessoa (ver
--     20260927140000), e todo handoff_at da lista é de 27/08 em diante.
--   mensagem com tenant_id nulo: tenant_id = conversations.tenant_id.
--
-- Os 5 ids do tenant id-40 entram por autorização explícita da dona do
-- projeto em 27/09: SÓ a coluna handoff_origin. Por isso o UPDATE das conversas
-- roda com `session_replication_role = replica`: os dois triggers de
-- `updated_at` de conversations (set_updated_at, update_conversations_updated_at)
-- e o de atribuição não disparam, e nenhuma outra coluna muda. O modo volta a
-- `origin` logo depois do UPDATE.
--
-- Todo UPDATE repete a condição do defeito no WHERE: em banco onde o id não
-- existe ou já está certo (produção montada pelas migrations), casa zero linhas.
-- ============================================================================

-- deal id-05 (tenant id-13), etapa Ganho
update public.deals
   set lost_at = null
 where id = '00000000-0000-4000-8000-000000000009'
   and won_at is not null
   and lost_at is not null;

-- 17 conversas human sem origem
-- `set` e não `set local`: vale com ou sem transação em volta do arquivo, e
-- volta a `origin` explicitamente logo abaixo.
set session_replication_role = replica;

update public.conversations
   set handoff_origin = 'human'
 where status = 'human'
   and handoff_origin is null
   and id in (
     -- id-13
     '00000000-0000-4000-8000-000000000010',
     '00000000-0000-4000-8000-000000000011',
     '00000000-0000-4000-8000-000000000012',
     '00000000-0000-4000-8000-000000000013',
     '00000000-0000-4000-8000-000000000014',
     '00000000-0000-4000-8000-000000000015',
     '00000000-0000-4000-8000-000000000016',
     '00000000-0000-4000-8000-000000000017',
     '00000000-0000-4000-8000-000000000018',
     -- id-23
     '00000000-0000-4000-8000-000000000019',
     '00000000-0000-4000-8000-000000000020',
     -- id-44
     '00000000-0000-4000-8000-000000000021',
     -- id-40 (autorizado: só handoff_origin)
     '00000000-0000-4000-8000-000000000022',
     '00000000-0000-4000-8000-000000000023',
     '00000000-0000-4000-8000-000000000024',
     '00000000-0000-4000-8000-000000000025',
     '00000000-0000-4000-8000-000000000026'
   );

set session_replication_role = origin;

-- mensagem id-19, da conversa id-07 (tenant id-13)
update public.messages m
   set tenant_id = c.tenant_id
  from public.conversations c
 where m.id = '00000000-0000-4000-8000-000000000027'
   and m.tenant_id is null
   and c.id = m.conversation_id
   and c.tenant_id = '00000000-0000-4000-8000-000000000028';
