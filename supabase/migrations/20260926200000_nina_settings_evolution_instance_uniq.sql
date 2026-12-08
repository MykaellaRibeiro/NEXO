-- ============================================================================
-- B2.2 passo 1 — `nina_settings.evolution_instance_name` unico.
--
-- O `evolution-webhook` resolve o tenant pelo nome da instancia com
-- `.maybeSingle()` (:117-122). Duas linhas com o mesmo nome = erro de leitura e
-- `settings_lookup_failed` para os DOIS tenants: um owner que gravasse o nome
-- da instancia de outro cliente derrubaria a entrada de WhatsApp dele. Ate aqui
-- quem impedia isso na pratica era o `nina_settings_guard_client_update`, que
-- sai em 20260926210000.
--
-- Medido antes (26/09/2026 16:41Z): 0 duplicatas em 4 instancias.
-- Parcial (so onde ha valor), no mesmo desenho de
-- `nina_settings_zapi_instance_id_uniq` e `nina_settings_whatsapp_phone_number_id_uniq`.
-- E indice e nao CONSTRAINT porque constraint UNIQUE nao aceita WHERE; o nome
-- e explicito e e o que aparece no 23505.
-- ============================================================================

CREATE UNIQUE INDEX nina_settings_evolution_instance_name_uniq
  ON public.nina_settings (evolution_instance_name)
  WHERE evolution_instance_name IS NOT NULL;
