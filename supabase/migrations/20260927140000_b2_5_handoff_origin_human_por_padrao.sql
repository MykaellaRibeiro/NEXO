-- ============================================================================
-- B2.5 (1/3) — virada para 'human' sem origem passa a gravar handoff_origin='human'.
--
-- A CAUSA: `api.updateConversationStatus` (src/services/api.ts:2509), chamado
-- pelo "Assumir conversa" (useConversations.ts:393), faz `.update({ status })`
-- sem `handoff_origin`. Os outros dois caminhos já mandam a origem no MESMO
-- UPDATE: o orquestrador 'ai' (nina-orchestrator:2310) e o trigger de etapa
-- 'stage' (desligar_ia_em_etapa_nao_gerenciada). Resultado: 17 conversas human
-- com origem NULL em 27/09, 5 delas de 21 a 26/09 — o buraco estava vivo.
--
-- POR QUE NO TRIGGER e não no front: este BEFORE UPDATE já é o ponto único por
-- onde toda virada para 'human' passa (grava `handoff_at`), venha de onde vier.
-- `coalesce` preserva quem já mandou 'ai' ou 'stage'; só o NULL vira 'human',
-- que é o significado da coluna para "uma pessoa assumiu".
--
-- Resto da função IDÊNTICO ao que está no ar (pg_get_functiondef de 27/09):
-- mesma assinatura, SECURITY DEFINER, search_path = public.
-- ============================================================================
CREATE OR REPLACE FUNCTION public.mark_conversation_handoff()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF OLD.status <> 'human' AND NEW.status = 'human' THEN
    NEW.handoff_at := now();
    NEW.human_first_reply_at := NULL;
    -- B2.5: sem origem no UPDATE = uma pessoa assumiu. 'ai' e 'stage' ficam.
    NEW.handoff_origin := coalesce(NEW.handoff_origin, 'human');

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
$function$;
