-- ============================================================================
-- B6.2 (3/3) — ai_model_mode = 'pro' nos 10 tenants existentes (decisão de
-- 25/09: `pro`, effort medium, é o padrão). Lista de 27/09, todos em 'flash'.
--
-- EFEITO EM PRODUÇÃO DE CLIENTE: no primeiro turno depois do push, a IA desses
-- tenants passa de effort low para medium (nina-orchestrator:3091-3093).
--
-- O id-40 entra por autorização explícita em 27/09, SÓ esta coluna. Por
-- isso o UPDATE roda com `session_replication_role = replica`: os dois triggers
-- de updated_at e o nina_settings_traduz_horario_legado não disparam, e nenhuma
-- outra coluna muda em nenhum dos 10. O WHERE repete `ai_model_mode = 'flash'`:
-- em banco onde o tenant não existe ou já mudou de modo, casa zero linhas.
-- ============================================================================
set session_replication_role = replica;

update public.nina_settings
   set ai_model_mode = 'pro'
 where ai_model_mode = 'flash'
   and tenant_id in (
     '00000000-0000-4000-8000-000000000028',
     '00000000-0000-4000-8000-000000000029',
     '00000000-0000-4000-8000-000000000030',
     '00000000-0000-4000-8000-000000000031',
     '00000000-0000-4000-8000-000000000002',
     '00000000-0000-4000-8000-000000000032',
     '00000000-0000-4000-8000-000000000033',
     '00000000-0000-4000-8000-000000000034',
     '00000000-0000-4000-8000-000000000035',
     '00000000-0000-4000-8000-000000000036'
   );

set session_replication_role = origin;
