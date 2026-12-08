-- ============================================================================
-- RECUPERACAO POR FOLLOW-UP — o lead que foi cobrado e depois chegou ao handoff.
-- ============================================================================
-- A PERGUNTA QUE ISTO RESPONDE, E POR QUE ELA NAO DAVA PARA FAZER COM O QUE HAVIA
--
-- "Quantos leads o follow-up recuperou" = recebeu ao menos UM follow-up e DEPOIS
-- chegou ao handoff. Uma vez por lead, nao por resposta.
--
-- `followup_count` NAO SERVE como "ja recebeu follow-up": ele ZERA por trigger
-- quando o lead responde (20260916120000:141-145). Como responder e justamente o
-- que precede a recuperacao, o contador vale 0 em TODO lead recuperado — medir
-- por ele daria zero para sempre.
--
-- ----------------------------------------------------------------------------
-- O QUE E LOAD-BEARING A PARTIR DAQUI: `followup_last_sent_at`
-- ----------------------------------------------------------------------------
-- Ela nasceu "so para diagnostico" (20260916120000:70). Deixa de ser: e ela que
-- responde "este lead ja foi cobrado alguma vez". Pode assumir esse papel porque
-- e MONOTONICA — a trigger de zeragem toca `followup_count` e `followup_next_at`
-- e nao encosta nela. O UNICO ponto do sistema que a apaga e o rollback de
-- enfileiramento falho (followup-sweeper:486-489), e apagar ali e correto: aquela
-- tentativa foi contada sem nada ter sido dito ao lead, entao ela nao aconteceu.
--
-- COLUNA NOVA em `conversations` para a mesma pergunta foi recusada: seriam duas
-- colunas quase iguais, e no primeiro bug alguem leria a errada. O COMMENT abaixo
-- e a mudanca real — quem for mexer nela precisa saber que ha uma metrica pendurada.
--
-- ----------------------------------------------------------------------------
-- POR QUE A MARCA MORA EM `contacts`, E NAO EM `conversations` NEM EM `deals`
-- ----------------------------------------------------------------------------
-- "Uma vez por lead" e o requisito inteiro. `conversations` NAO e unica por
-- contato (nao ha unique em `contact_id`, 20251126124558:98) e o
-- `rpc_reiniciar_historico_do_contato` (20260914190000) existe justamente para
-- abrir historico novo — o mesmo lead pode ter N conversas, e contar por conversa
-- contaria o mesmo lead N vezes. `deals` tem o mesmo problema por outro caminho:
-- um contato pode ter varios deals (atribuicao por campanha, 20260826160000).
--
-- Em `contacts` a unicidade nao e convencao de leitura, e estrutura: uma linha por
-- lead, e a escrita so acontece quando a coluna ainda esta NULL. O Dashboard conta
-- linhas, sem `DISTINCT` e sem depender de quem escreve a query acertar o
-- agrupamento.
--
-- ----------------------------------------------------------------------------
-- >>> A ESCRITA CRUZADA NAO PODE DERRUBAR O HANDOFF. <<<
-- ----------------------------------------------------------------------------
-- Esta e a decisao mais importante do arquivo. `mark_conversation_handoff` e
-- BEFORE UPDATE em `conversations`: qualquer excecao dentro dela ABORTA O UPDATE
-- INTEIRO. Sem protecao, um erro escrevendo em `contacts` — uma policy futura em
-- `contacts` com FORCE ROW LEVEL SECURITY, um deadlock com outro escritor do
-- mesmo contato, uma constraint nova — faria o handoff FALHAR. E do lado do
-- orquestrador o handoff nao lanca (nina-orchestrator:1361-1366): a mensagem
-- "o vendedor assume" JA FOI enfileirada, entao o lead leria a promessa e a
-- conversa continuaria com a Nina. Metrica derrubando atendimento.
--
-- Por isso a escrita esta dentro de um bloco `BEGIN ... EXCEPTION WHEN OTHERS`,
-- que em plpgsql abre uma subtransacao: o que falha ali dentro volta atras
-- sozinho e o UPDATE de `conversations` segue. O preco e um savepoint por
-- handoff — evento raro, uma vez por lead — e um WARNING no log com o contato,
-- que e o dado que permite consertar. PERDER A MARCA E ACEITAVEL; PERDER O
-- HANDOFF NAO.
--
-- A escrita fica DENTRO do `IF` da virada, e nao no corpo da funcao: sem isso todo
-- UPDATE de `conversations` (e ha muitos — `last_message_at`, o proprio relogio do
-- follow-up) pagaria um savepoint e um UPDATE em `contacts` para nao fazer nada.
--
-- ----------------------------------------------------------------------------
-- ESCOPO DE TENANT: E O `WHERE`, NAO A RLS
-- ----------------------------------------------------------------------------
-- A funcao e SECURITY DEFINER — roda como dona e a RLS nao participa. O que impede
-- de carimbar contato de OUTRO cliente e o `tenant_id = NEW.tenant_id` no WHERE,
-- e mais nada. `conversations.tenant_id` e `contacts.tenant_id` sao ambos
-- NULLABLE no banco: com NULL dos dois lados a comparacao nunca casa e a marca
-- seria perdida em silencio. Por isso a guarda explicita de NULL, que faz o caso
-- virar WARNING em vez de sumir.
--
-- ----------------------------------------------------------------------------
-- O TRIGGER NAO E RECRIADO
-- ----------------------------------------------------------------------------
-- So a FUNCAO e substituida. `DROP TRIGGER`/`CREATE TRIGGER` abriria uma janela,
-- ainda que de milissegundos, em que um handoff concorrente passaria sem carimbo
-- de `handoff_at` — e o carimbo e a base da metrica do B6.
--
-- EFEITO COLATERAL DECLARADO: a escrita em `contacts` dispara
-- `update_contacts_updated_at`, entao o contato recuperado tem `updated_at`
-- bumpado no instante do handoff. Nenhuma tela ordena por essa coluna hoje; fica
-- registrado porque e mudanca de comportamento, nao efeito invisivel.

-- ----------------------------------------------------------------------------
-- 1. A MARCA, NO LEAD
-- ----------------------------------------------------------------------------
ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS followup_recovered_at timestamptz;

COMMENT ON COLUMN public.contacts.followup_recovered_at IS
  'Instante em que este lead foi RECUPERADO pelo follow-up: recebeu ao menos um follow-up (conversations.followup_last_sent_at preenchido) e depois chegou ao handoff. Escrita UMA UNICA VEZ, pelo trigger mark_conversation_handoff, e so quando ainda esta NULL — o segundo handoff do mesmo lead NAO sobrescreve, porque a pergunta e "foi recuperado?" e nao "quando foi o ultimo handoff". NULL = nunca recuperado. Contar recuperados = contar linhas de contacts com esta coluna preenchida, por tenant_id; sem DISTINCT, a unicidade e a propria linha do contato.';

-- LEITURA DO DASHBOARD: partial index. Recuperado e minoria permanente, e a
-- pergunta e sempre "por tenant, os que tem marca" — indice cheio carregaria a
-- base inteira de contatos para responder sobre um punhado.
CREATE INDEX IF NOT EXISTS idx_contacts_followup_recovered
  ON public.contacts (tenant_id, followup_recovered_at)
  WHERE followup_recovered_at IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 2. `followup_last_sent_at` DEIXA DE SER DIAGNOSTICO
-- ----------------------------------------------------------------------------
COMMENT ON COLUMN public.conversations.followup_last_sent_at IS
  'Quando saiu o ultimo follow-up desta conversa. LOAD-BEARING: e o unico registro de "este lead ja foi cobrado alguma vez", e a recuperacao por follow-up (contacts.followup_recovered_at) depende dela. NAO ZERA quando o lead responde — a trigger followup_relogio toca followup_count e followup_next_at e nao encosta aqui; e essa monotonicidade que a torna utilizavel, ja que followup_count vale 0 em todo lead recuperado. O UNICO ponto que a apaga e o rollback de enfileiramento falho no followup-sweeper, onde apagar e correto: a tentativa foi contada sem nada ter sido dito ao lead. Quem for mexer nesta coluna esta mexendo na metrica.';

-- ----------------------------------------------------------------------------
-- 3. O CARIMBO, NO MESMO PONTO POR ONDE PASSAM OS DOIS ESCRITORES DO HANDOFF
-- ----------------------------------------------------------------------------
-- Os dois caminhos que viram uma conversa para 'human' — o botao "Assumir"
-- (api.ts:2083) e a Nina encerrando sozinha (nina-orchestrator:1352-1359) —
-- passam por esta trigger. Marcar aqui pega os dois sem tocar em nenhum deles:
-- nenhuma linha de guard, de contrato JSON ou de MANDATORY_APPEND e alterada.
-- O bloco de `handoff_at` / `human_first_reply_at` e identico ao de
-- 20260824210000:89-101 e nao deve mudar.
CREATE OR REPLACE FUNCTION public.mark_conversation_handoff()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.status <> 'human' AND NEW.status = 'human' THEN
    NEW.handoff_at := now();
    NEW.human_first_reply_at := NULL;

    -- RECUPERACAO POR FOLLOW-UP.
    --
    -- `NEW.followup_last_sent_at` e lido do proprio NEW, sem ida ao banco: num
    -- UPDATE, as colunas nao mexidas carregam o valor atual, e nem o front nem o
    -- orquestrador tocam essa coluna no UPDATE do handoff.
    --
    -- A ORDEM "follow-up ANTES do handoff" nao precisa de comparacao de datas: a
    -- varredura so age sobre conversa com `handoff_at IS NULL`
    -- (followup-sweeper:271), entao nao existe follow-up enviado depois do
    -- handoff. Comparar timestamps aqui adicionaria um jeito de errar.
    IF NEW.followup_last_sent_at IS NOT NULL THEN
      IF NEW.contact_id IS NULL OR NEW.tenant_id IS NULL THEN
        RAISE WARNING '[followup_recuperacao] conversa % virou para human com follow-up enviado, mas contact_id ou tenant_id e NULL — recuperacao NAO registrada.', NEW.id;
      ELSE
        BEGIN
          -- `followup_recovered_at IS NULL` e a regra de "uma vez por lead"
          -- APLICADA NA ESCRITA. Segundo handoff do mesmo contato, ou handoff de
          -- uma segunda conversa dele, casa zero linhas — e isso e o desfecho
          -- certo, nao erro.
          UPDATE public.contacts
          SET followup_recovered_at = now()
          WHERE id = NEW.contact_id
            AND tenant_id = NEW.tenant_id
            AND followup_recovered_at IS NULL;
        EXCEPTION WHEN OTHERS THEN
          -- O HANDOFF SEGUE. Ver o cabecalho: derrubar o UPDATE aqui deixaria o
          -- lead lendo "o vendedor assume" numa conversa que continua com a Nina.
          RAISE WARNING '[followup_recuperacao] falha ao marcar recuperacao do contato % (tenant %, conversa %): % — HANDOFF PRESERVADO, marca perdida.',
            NEW.contact_id, NEW.tenant_id, NEW.id, SQLERRM;
        END;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

COMMENT ON FUNCTION public.mark_conversation_handoff() IS
  'BEFORE UPDATE em conversations. Na virada de status para human: carimba handoff_at, reseta human_first_reply_at e, se a conversa ja recebeu follow-up (followup_last_sent_at preenchido), marca contacts.followup_recovered_at — uma vez por lead, so quando ainda NULL. A escrita em contacts e isolada por bloco EXCEPTION: ela NUNCA derruba o handoff, porque a mensagem de transferencia ao lead ja foi enfileirada quando este trigger roda. Escopo de tenant e o WHERE (tenant_id = NEW.tenant_id), nao RLS: a funcao e SECURITY DEFINER.';

-- ----------------------------------------------------------------------------
-- 4. RETROATIVO
-- ----------------------------------------------------------------------------
-- Mesma regra da trigger, aplicada ao que ja aconteceu. No banco de construcao
-- isto pega ZERO linhas hoje (conferido: nenhuma conversa tem
-- `followup_last_sent_at`, porque `followup_enabled` nasce false e a varredura
-- subiu hoje). Fica no arquivo assim mesmo, por duas razoes: producao e montada a
-- partir das migrations e pode receber a cadeia depois de ja ter rodado
-- follow-up, e um `db push` atrasado em relacao ao deploy da varredura produz
-- exatamente esse estado.
--
-- `MIN(handoff_at)` e nao `now()`: o retroativo reconstroi QUANDO a recuperacao
-- aconteceu. Com mais de uma conversa recuperada do mesmo lead, vale a primeira —
-- e a mesma regra do "uma vez por lead", so que resolvida por agregacao em vez de
-- pela guarda de NULL.
WITH recuperados AS (
  SELECT c.contact_id,
         c.tenant_id,
         MIN(c.handoff_at) AS recuperado_em
  FROM public.conversations c
  WHERE c.followup_last_sent_at IS NOT NULL
    AND c.handoff_at IS NOT NULL
    AND c.contact_id IS NOT NULL
    AND c.tenant_id IS NOT NULL
  GROUP BY c.contact_id, c.tenant_id
)
UPDATE public.contacts ct
SET followup_recovered_at = r.recuperado_em
FROM recuperados r
WHERE ct.id = r.contact_id
  AND ct.tenant_id = r.tenant_id
  AND ct.followup_recovered_at IS NULL;
