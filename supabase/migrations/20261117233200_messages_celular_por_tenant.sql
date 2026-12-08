-- Desempenho (17/11): índice parcial das mensagens enviadas pelo celular, por empresa.
--
-- Quem lê: o corte da 1ª resposta (1ª mensagem com `metadata->>'origem' = 'celular'` do tenant,
-- 20261117210000). Sem índice próprio, o EXPLAIN de 17/11 percorria `idx_messages_created_at` de
-- trás para frente filtrando 47.611 linhas (176 ms e 13 mil blocos na id-38, que não tem
-- nenhuma) e lia as 1.312 humanas da Cliente A (69 ms). Parcial: só as linhas do celular (1.666 no
-- banco em 17/11), então o `min(created_at)` vira a primeira entrada do índice.
--
-- Um comando só e CONCURRENTLY: não trava a escrita em `messages` enquanto cria.
create index concurrently if not exists messages_tenant_celular_created_at_idx
  on public.messages (tenant_id, created_at)
  where (metadata ->> 'origem') = 'celular';
