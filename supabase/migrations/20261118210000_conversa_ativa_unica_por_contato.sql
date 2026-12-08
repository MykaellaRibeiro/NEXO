-- e58 passo 4: no máximo UMA conversa ativa por contato (18/11).
--
-- Duas ativas do mesmo contato quebravam o `maybeSingle()` dos webhooks e cada mensagem abria
-- mais uma (id-22 chegou a 61 para um contato). A junção de 18/11 (backup em
-- e58_juntada_mapa, 20261118190100) deixou 0 contatos com 2+ ativas, conferido de novo antes
-- desta migration, e a sessão B publicou os webhooks corrigidos (evolution-webhook v42 e outros 4).
--
-- Quem cria conversa (evolution-webhook, zapi-webhook, whatsapp-webhook, _shared/gravar-lead.ts)
-- lê a ativa, insere se não houver e, no 23505, relê a vencedora: com este índice a corrida entre
-- duas mensagens do mesmo contato vira 23505 em vez de uma segunda ativa. Nenhum código reativa
-- conversa fechada. A migração de cliente (scripts/migracao/m01) traz só uma ativa por contato e
-- nenhuma para contato que já tem ativa (14b04c2b).
--
-- contact_id nulo não entra na regra (NULL não colide). Teste: supabase/tests/conversa_ativa_unica.sql

create unique index conversations_uma_ativa_por_contato
  on public.conversations (tenant_id, contact_id)
  where is_active;
