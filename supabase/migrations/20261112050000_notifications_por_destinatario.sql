-- Lentidão (medição de 11/11, próximo item; OK do tech lead em 12/11): índice para a
-- `get_my_notifications` (sininho, chamada a cada ~25 s por tela aberta).
--
-- A RPC filtra por `recipient_user_id` (sem tenant: o sininho é do usuário em todas as empresas)
-- e ordena por `created_at desc` com limite (20261109235500, `get_my_notifications`). O único
-- índice com o destinatário começa por `tenant_id` (notifications_destinatario_idx), então a
-- lista lia TODAS as notificações do usuário e ordenava: 1.033 linhas e 1.954 páginas para 30.
-- EXPLAIN ANALYZE (usuário com mais notificações), antes -> depois:
--   lista (limit 30)            12,9 ms -> 1,1 ms (252 páginas, sem Sort)
--   get_my_notifications(30)    27-29 ms -> 14 ms (o resto é a contagem de não lidas)
--
-- NA PRODUÇÃO foi criado ANTES desta migration com CREATE INDEX CONCURRENTLY (fora de transação,
-- sem travar escrita), pela exceção registrada em docs/provas/LENTIDAO-1.md; aqui fica
-- `if not exists` (no-op na produção, DDL completo num banco novo).
create index if not exists notifications_destinatario_data_idx
  on public.notifications (recipient_user_id, created_at desc);
