-- ============================================================================
-- Unicidade dos identificadores de canal em nina_settings
-- ============================================================================
-- Dois motivos, e os dois são do MVP.
--
-- 1. CORRETUDE — é a resolução de tenant na porta de entrada
-- `zapi-webhook:67-71` resolve o tenant por
-- `nina_settings.zapi_instance_id = <instância do evento>`, e
-- `whatsapp-webhook:103-106` faz o mesmo por `whatsapp_phone_number_id`. Esses
-- campos são DIGITADOS PELO CLIENTE no onboarding. Sem unicidade, o cliente B
-- digita a instância do cliente A — por engano de digitação, que é o caso mais
-- provável, ou de propósito — e passa a **receber os leads de A**: os eventos de
-- A resolvem para o tenant de B, e a conversa nasce do lado errado.
-- Não é vazamento de leitura, é desvio de entrada. Nenhuma policy de RLS pega
-- isso: o webhook roda com service_role.
--
-- 2. DESEMPENHO — é o caminho mais quente do sistema
-- Nenhuma das duas colunas tem índice em nenhuma migration da cadeia
-- (`whatsapp_phone_number_id TEXT` em 20251126124558:270,
-- `zapi_instance_id text` em 20260714152224:12, e nada além disso). Ou seja: hoje
-- a resolução de tenant faz **varredura sequencial em nina_settings a cada
-- mensagem recebida**. Com um cliente isso é invisível; é exatamente o tipo de
-- coisa que só aparece quando já tem tráfego, e aí aparece no pior lugar.
-- O índice único abaixo é o mesmo que a busca usa — resolve os dois de uma vez.
--
-- POR QUE É `CREATE UNIQUE INDEX` E NÃO `ADD CONSTRAINT ... UNIQUE`
-- O Postgres não tem constraint UNIQUE parcial: `WHERE` só existe em índice.
-- `ALTER TABLE ... ADD CONSTRAINT ... UNIQUE (col) WHERE ...` é erro de sintaxe.
-- Está escrito aqui porque é o tipo de linha que alguém "arruma" para o formato
-- de constraint e descobre no push.
-- Consequência a saber: índice único não serve de alvo de chave estrangeira. Não
-- há FK apontando para essas colunas, então não custa nada hoje.
--
-- POR QUE PARCIAL, com precisão
-- NÃO é porque NULL colidiria — no Postgres, índice único trata NULLs como
-- distintos, então vários NULL já convivem num UNIQUE comum. O `WHERE ... IS NOT
-- NULL` está aqui por outros dois motivos: o índice cobre só as linhas que têm o
-- canal configurado, e a intenção fica explícita — "dois clientes não podem
-- apontar para a mesma instância" e não "todo cliente precisa ter uma".
-- Tenant que não usa o canal deixa o campo NULL e fica fora do índice.
--
-- RISCO DE PUSH: nenhum `upsert` nem `ON CONFLICT` sobre `nina_settings` existe no
-- repo (conferido: os que existem são em `conversation_id`, `id`, `key` e
-- `(tenant_id, user_id)`), então índice parcial não muda inferência de arbiter em
-- nenhum caminho de escrita. E a criação só falha se JÁ existir duplicata —
-- confira antes com:
--   SELECT zapi_instance_id, count(*) FROM public.nina_settings
--    WHERE zapi_instance_id IS NOT NULL GROUP BY 1 HAVING count(*) > 1;
--   SELECT whatsapp_phone_number_id, count(*) FROM public.nina_settings
--    WHERE whatsapp_phone_number_id IS NOT NULL GROUP BY 1 HAVING count(*) > 1;
-- Esperado: 0 linhas nas duas. Sem `CONCURRENTLY` de propósito — ele não roda
-- dentro de transação, e numa tabela deste tamanho não há o que otimizar.
--
-- FORA DAQUI, DE PROPÓSITO: `whatsapp_verify_token`. É do caminho da Meta, que
-- não vai rodar no MVP. Fica registrado como pendência do dia em que a Meta
-- entrar, em docs/fallbacks-cross-tenant.md — e ali importa MAIS depois da
-- inversão do handshake, porque um cliente que descubra o token do vizinho pode
-- copiá-lo para o próprio campo e derrubar a inscrição dele.
--
-- O que NÃO está resolvido aqui: a mensagem que o cliente vê ao tentar salvar uma
-- instância já usada. O banco passa a recusar com `23505`, e a tela de
-- configurações mostra o que ela mostra hoje para erro de banco. Traduzir isso em
-- "essa instância já está em uso" é trabalho de front, fora deste passo.
-- ============================================================================

CREATE UNIQUE INDEX IF NOT EXISTS nina_settings_zapi_instance_id_uniq
  ON public.nina_settings (zapi_instance_id)
  WHERE zapi_instance_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS nina_settings_whatsapp_phone_number_id_uniq
  ON public.nina_settings (whatsapp_phone_number_id)
  WHERE whatsapp_phone_number_id IS NOT NULL;
