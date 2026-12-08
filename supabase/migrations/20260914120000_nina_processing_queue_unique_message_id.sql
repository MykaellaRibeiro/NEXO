-- UNIQUE(message_id) em nina_processing_queue.
--
-- POR QUE EXISTE: message-grouper trata 23505 como "já enfileirado por outra
-- invocação". Sem esta constraint esse branch é código morto e o guard de
-- duplicata volta a ser só leitura-antes-de-insert, que não é atômico.
--
-- POR QUE NÃO É PARCIAL: message_id é NOT NULL. `where message_id is not null`
-- seria sempre verdadeiro — condição decorativa que esconde a garantia real.

-- 1) Duplicatas históricas: 33 linhas em 18 grupos.
--
-- O DESEMPATE NÃO É SÓ `created_at`. Num grupo (tenant id-44) a linha mais
-- antiga está `failed` e a segunda `completed`: a retentativa foi a que
-- funcionou. Manter a mais antiga deixaria a fila afirmando falha numa mensagem
-- que foi respondida. Por isso status decide primeiro; created_at desempata
-- dentro do mesmo status.
--
-- Apagar aqui NÃO perde resposta enviada: a resposta vive em `messages` e
-- nenhuma FK referencia esta tabela. Some o rastro da duplicata, não o efeito.
with ranqueadas as (
  select
    id,
    row_number() over (
      partition by message_id
      order by
        case status::text when 'completed' then 0 when 'pending' then 1 else 2 end,
        created_at asc,
        id asc
    ) as rn
  from public.nina_processing_queue
)
delete from public.nina_processing_queue q
using ranqueadas r
where q.id = r.id
  and r.rn > 1;

-- 2) A garantia. Substitui o índice não-único que já existia na coluna —
-- `idx_nina_processing_queue_message_id` vira redundante, o UNIQUE atende as
-- mesmas buscas por igualdade.
drop index if exists public.idx_nina_processing_queue_message_id;

create unique index if not exists nina_processing_queue_message_id_uniq
  on public.nina_processing_queue (message_id);
