-- ============================================================================
-- A guarda do seed passa a olhar estágio ATIVO
-- ============================================================================
-- O QUE ESTAVA ERRADO, e como apareceu
-- `seed_tenant_defaults` (`20260820140000:2`) decide se semeia com
-- `IF NOT EXISTS (SELECT 1 FROM pipeline_stages WHERE tenant_id = _tenant_id)`.
-- Isso conta QUALQUER estágio, ativo ou não. Mas quem consome exige ativo:
-- `auto_create_deal_on_contact` (`20260715032159:47`) faz
--   `WHERE is_active = true AND (tenant_id = NEW.tenant_id OR tenant_id IS NULL)`
-- e, sem achar, **retorna sem escrever nada** — o lead entra, a IA responde e
-- nenhum card aparece no Kanban, sem erro e sem log. É exatamente a falha
-- silenciosa que a migration do seed existe para fechar.
--
-- Resultado: tenant com 6 estágios todos DESATIVADOS tem o Kanban tão morto como
-- tenant sem estágio nenhum, e a guarda antiga via "já tem estágio" e não fazia
-- nada. O seed dizia sucesso sobre um estado quebrado.
--
-- Isto foi achado escrevendo `docs/testes/verifica-seed.sql`: a asserção 1 de lá
-- conta estágio ATIVO, porque é o predicado do trigger. A guarda do seed contava
-- outra coisa — verificação e código discordando sobre o que "configurado"
-- significa. Agora os dois usam a mesma definição.
--
-- POR QUE MIGRATION NOVA E NÃO EDIÇÃO DA 20260820140000
-- Migration aplicada não se edita. A definição VIVA da função passa a ser este
-- arquivo; o corpo que está na 20260820140000 é histórico, e é assim que a
-- cadeia sempre funcionou (`auto_create_deal_on_contact` foi redefinido três
-- vezes pelo mesmo mecanismo). Continua existindo UMA função — não há caminho
-- paralelo, há a versão anterior no log.
-- O corpo vem repetido inteiro porque `CREATE OR REPLACE FUNCTION` exige o corpo
-- completo; a única diferença em relação à 20260820140000 é a linha da guarda de
-- `pipeline_stages`, marcada abaixo.
--
-- A CONSEQUÊNCIA, dita por inteiro para ninguém descobrir depois
-- Tenant que tem estágios mas NENHUM ativo passa a receber um conjunto novo de 6
-- ativos, e **os inativos antigos continuam lá** — 12 linhas, com `position`
-- repetida entre os dois conjuntos. É trade deliberado: Kanban sem estágio ativo
-- é Kanban quebrado (o trigger não escreve nada), e 6 colunas funcionando valem
-- mais que preservar 6 linhas que não servem para nada. Quem filtra
-- `is_active = true` — o trigger, `src/services/api.ts:30-35` — vê um conjunto
-- coerente de 6.
-- E a guarda **não pode** produzir dois conjuntos ativos: ela só dispara quando
-- existem ZERO ativos. Tenant com 5 ativos e 1 inativo não recebe nada.
--
-- `is_active` é `BOOLEAN DEFAULT true` e **nullable** (`20251129024326:6`), então
-- `is_active = true` exclui linha com NULL. É de propósito: o predicado do
-- trigger também exclui, e um estágio invisível para quem cria o deal tem que
-- ser invisível para a guarda também.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.seed_tenant_defaults(_tenant_id uuid, _user_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF _tenant_id IS NULL THEN
    RETURN;
  END IF;

  -- Sem dono não há semeadura possível: `user_id` é NOT NULL sem DEFAULT nas duas
  -- tabelas, então o INSERT estouraria. E estourar aqui não é opção — este código
  -- roda DENTRO da transação do `handle_new_user`, e a exceção quebraria o
  -- cadastro inteiro em vez de deixar um tenant sem estágio.
  -- Quem torna este RETURN visível é `docs/testes/verifica-seed.sql`.
  IF _user_id IS NULL THEN
    RAISE NOTICE '[seed_tenant_defaults] tenant % PULADO: sem dono (created_by nulo e nenhum tenant_members). Confira docs/testes/verifica-seed.sql', _tenant_id;
    RETURN;
  END IF;

  -- 2.1 settings do tenant — guarda inalterada: aqui "existe" é o estado certo,
  -- porque não há coluna de ativação em `nina_settings` que o consumo exija.
  IF NOT EXISTS (SELECT 1 FROM public.nina_settings WHERE tenant_id = _tenant_id) THEN
    INSERT INTO public.nina_settings (tenant_id, user_id, is_active, whatsapp_verify_token)
    VALUES (_tenant_id, _user_id, true, encode(extensions.gen_random_bytes(24), 'hex'));
  END IF;

  -- 2.2 estágios do Kanban
  -- Os seis são os mesmos de initialize-system:19-26 (o que está sendo portado).
  -- O `ai_trigger_criteria` NÃO foi inventado aqui: é o texto que a própria cadeia
  -- já escreveu em 20251208215915:3,11,19,26,50,51. Sem ele, os dois estágios com
  -- `is_ai_managed = true` seriam filtrados pelo analyze-conversation
  -- (`.not('ai_trigger_criteria','is',null)`) e a IA nunca moveria deal.
  --
  -- >>> A ÚNICA MUDANÇA DESTA MIGRATION: `AND is_active = true` na guarda. <<<
  -- Antes era só `WHERE tenant_id = _tenant_id`, que aceitava como "configurado"
  -- um tenant cujos estágios estão todos desativados — invisíveis para o
  -- `auto_create_deal_on_contact`, que é quem cria o card.
  IF NOT EXISTS (
    SELECT 1 FROM public.pipeline_stages
     WHERE tenant_id = _tenant_id AND is_active = true
  ) THEN
    INSERT INTO public.pipeline_stages
      (tenant_id, user_id, title, color, position, is_system, is_active, is_ai_managed, ai_trigger_criteria)
    VALUES
      (_tenant_id, _user_id, 'Novos Leads',     'border-blue-500',   0,   false, true, false,
       'Estágio inicial - todo novo contato começa aqui automaticamente'),
      (_tenant_id, _user_id, 'Em Qualificação', 'border-yellow-500', 1,   false, true, true,
       'Mover quando: lead responde mensagens, demonstra interesse inicial, faz perguntas sobre produto/serviço, ou menciona necessidade/problema que podemos resolver'),
      (_tenant_id, _user_id, 'Oportunidade',    'border-purple-500', 2,   false, true, true,
       'Mover quando: lead demonstra intenção de compra, pede preços/propostas/orçamentos, agenda reunião ou demonstração, ou confirma interesse em fechar negócio'),
      (_tenant_id, _user_id, 'Fechamento',      'border-orange-500', 3,   false, true, false,
       'Negociação final - requer intervenção humana para fechar o deal'),
      (_tenant_id, _user_id, 'Ganho',           'border-green-500',  100, true,  true, false,
       'Deal fechado com sucesso - cliente confirmou compra'),
      (_tenant_id, _user_id, 'Perdido',         'border-red-500',    101, true,  true, false,
       'Deal perdido - cliente desistiu ou escolheu concorrente');
  END IF;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.seed_tenant_defaults(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- Backfill de novo, com a guarda nova
-- ----------------------------------------------------------------------------
-- Sem isto a correção só valeria para tenant futuro, e o tenant que HOJE está
-- com todos os estágios desativados continuaria com o Kanban morto — que é
-- justamente o estado que a guarda antiga não via. É a mesma razão pela qual a
-- 20260820140000 tinha backfill: consertar o banco atual, não só o próximo.
--
-- Idempotente: para todo tenant que já tem pelo menos um estágio ativo, este
-- laço é no-op. Rodar de novo não duplica nada.
--
-- O dono vem de `created_by`, com `tenant_members` como segunda fonte — mesma
-- ordem e mesmo motivo da 20260820140000:4 (no backfill a filiação já existe, no
-- trigger não). Tenant sem `created_by` E sem membro fica sem semear, e é
-- correto: não há a quem atribuir a linha.
DO $$
DECLARE
  t record;
  n_ok int := 0;
  n_skip int := 0;
BEGIN
  FOR t IN
    SELECT tn.id,
           COALESCE(
             tn.created_by,
             (SELECT tm.user_id
                FROM public.tenant_members tm
               WHERE tm.tenant_id = tn.id
               ORDER BY (tm.role = 'owner'::public.tenant_role) DESC, tm.created_at
               LIMIT 1)
           ) AS seed_user_id
      FROM public.tenants tn
  LOOP
    IF t.seed_user_id IS NULL THEN
      n_skip := n_skip + 1;
      RAISE NOTICE '[seed_guarda_estagio_ativo] PULOU tenant %: created_by nulo e nenhum tenant_members', t.id;
    ELSE
      PERFORM public.seed_tenant_defaults(t.id, t.seed_user_id);
      n_ok := n_ok + 1;
    END IF;
  END LOOP;
  RAISE NOTICE '[seed_guarda_estagio_ativo] backfill: % tenant(s) com dono resolvido, % pulado(s) sem dono. CONFIRA com docs/testes/verifica-seed.sql (o SQL Editor nao exibe NOTICE)', n_ok, n_skip;
END $$;
