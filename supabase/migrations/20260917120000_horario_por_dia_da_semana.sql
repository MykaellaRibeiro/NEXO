-- ============================================================================
-- HORARIO DE ATENDIMENTO POR DIA DA SEMANA
-- ============================================================================
-- O QUE O MODELO ANTIGO NAO CONSEGUIA DIZER
--
-- `business_hours_start`/`business_hours_end` (UM par) mais `business_days` (uma
-- lista de dias) so consegue expressar "os mesmos horarios em todos os dias
-- abertos". A empresa real abre 9h-18h na semana, 9h-13h no sabado e fecha no
-- domingo — e com um par unico o sabado herdava 18h. O lead lia no aviso de
-- handoff uma hora de atendimento que nao existe.
--
-- ESCLARECIMENTO DE SIGNIFICADO, porque o nome engana: este horario NAO limita a
-- IA. A Nina responde 24h. E o horario de funcionamento da EMPRESA — quando um
-- humano atende — e serve para o aviso de handoff dizer ao lead quando ele sera
-- atendido de verdade.
--
-- ----------------------------------------------------------------------------
-- TABELA, E NAO jsonb EM `nina_settings`
-- ----------------------------------------------------------------------------
-- jsonb quebraria menos hoje: os cinco leitores de backend ja fazem `select` em
-- `nina_settings` e bastaria uma coluna a mais, sem query nova. Foi recusado
-- porque jsonb nao valida nada. Aqui, `unique (tenant_id, weekday)` e o CHECK de
-- intervalo sao o que impede o estado impossivel — dia repetido, fechamento antes
-- da abertura, dia 9 da semana. A tela nova grava os 7 registros de uma vez; com
-- jsonb, um payload malformado entraria calado e so apareceria semanas depois
-- como "o aviso falou o dia errado". O custo aceito e um SELECT a mais no
-- orquestrador e na varredura.
--
-- ----------------------------------------------------------------------------
-- >>> AS COLUNAS ANTIGAS FICAM, E A REDUCAO E LOSSY. <<<
-- ----------------------------------------------------------------------------
-- `business_hours_start/end/days` continuam existindo e passam a ser DERIVADAS
-- desta tabela, porque o front (StepBusinessHours, AgentSettings,
-- useOnboardingStatus) ainda le as tres, e a view `nina_settings_public`
-- (20260908160000:46-49) as expoe — enquanto ela as listar, DROP COLUMN e
-- recusado pelo banco.
--
-- A derivacao NAO tem volta: `start = min(abertura)` e `end = max(fechamento)`
-- entre os dias abertos. Um tenant 9h-18h na semana e 9h-13h no sabado vai
-- continuar mostrando "09:00 - 18:00" nas telas antigas, porque um par de horas
-- nao cabe cinco horarios diferentes. Isso NAO e bug a corrigir na derivacao: e a
-- razao pela qual as telas precisam ser refeitas. Some quando o front migrar.
--
-- POR QUE ISSO NAO REABRE O ONBOARDING DE NINGUEM. `useOnboardingStatus:249-256`
-- decide "passo de horario ja feito" com
-- `isComplete = !isDefaultConfig || hasSeenWizard`, onde `isDefaultConfig` compara
-- a tripla com '09:00:00'/'18:00:00'/{1,2,3,4,5}. A conversao abaixo grava em cada
-- dia aberto exatamente o par que o tenant ja tinha, entao `min` devolve o proprio
-- `start`, `max` o proprio `end` e os dias abertos sao o proprio `business_days`:
-- a tripla de todo tenant existente permanece IDENTICA. Divergencia so comeca
-- quando alguem usar a capacidade nova, o que exige a tela nova — e sair do
-- default so pode COMPLETAR o passo, nunca reabri-lo.
--
-- ----------------------------------------------------------------------------
-- MEIA-NOITE NAO CRUZA
-- ----------------------------------------------------------------------------
-- O CHECK exige `closes_at > opens_at`, entao um bar que abre 18h e fecha 2h da
-- manha NAO e representavel. E deliberado: `next-business-slot.ts` compara
-- minutos dentro do mesmo dia, e aceitar o intervalo invertido no banco daria uma
-- tabela que o calculo nao sabe ler. Quando esse caso aparecer, muda-se o calculo
-- e o CHECK juntos, nao um sem o outro.

-- ----------------------------------------------------------------------------
-- 1. A TABELA
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.nina_business_hours (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid        NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  -- 0=domingo ... 6=sabado. MESMO indice de `getDay()` do JS e de `business_days`,
  -- para nao existir uma segunda convencao de numeracao de dia no projeto.
  weekday    smallint    NOT NULL,
  opens_at   time,
  closes_at  time,
  is_closed  boolean     NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.nina_business_hours
  DROP CONSTRAINT IF EXISTS nina_business_hours_weekday_check;
ALTER TABLE public.nina_business_hours
  ADD CONSTRAINT nina_business_hours_weekday_check CHECK (weekday BETWEEN 0 AND 6);

-- Um registro por dia por tenant. E tambem o alvo do ON CONFLICT que torna a
-- semeadura e o backfill repetiveis.
ALTER TABLE public.nina_business_hours
  DROP CONSTRAINT IF EXISTS nina_business_hours_tenant_weekday_uniq;
ALTER TABLE public.nina_business_hours
  ADD CONSTRAINT nina_business_hours_tenant_weekday_uniq UNIQUE (tenant_id, weekday);

-- O ESTADO TEM DUAS FORMAS LEGITIMAS E NENHUMA TERCEIRA: fechado sem horario, ou
-- aberto com os dois horarios e fechamento depois da abertura. "Aberto sem hora"
-- e "fechado com hora" sao os dois jeitos de a tela errar, e os dois batem aqui.
ALTER TABLE public.nina_business_hours
  DROP CONSTRAINT IF EXISTS nina_business_hours_intervalo_check;
ALTER TABLE public.nina_business_hours
  ADD CONSTRAINT nina_business_hours_intervalo_check CHECK (
    (is_closed = true  AND opens_at IS NULL     AND closes_at IS NULL)
    OR
    (is_closed = false AND opens_at IS NOT NULL AND closes_at IS NOT NULL AND closes_at > opens_at)
  );

CREATE INDEX IF NOT EXISTS idx_nina_business_hours_tenant
  ON public.nina_business_hours (tenant_id, weekday);

COMMENT ON TABLE public.nina_business_hours IS
  'Horario de funcionamento da EMPRESA por dia da semana, uma linha por dia por tenant (7 linhas). Nao limita a IA, que responde 24h: e o horario em que um humano atende, e e o que o aviso de handoff usa para dizer ao lead quando ele sera atendido. Substitui o par unico business_hours_start/end + business_days de nina_settings, que nao conseguia expressar sabado com horario proprio.';
COMMENT ON COLUMN public.nina_business_hours.weekday IS
  '0=domingo ... 6=sabado. Mesmo indice de getDay() do JS e da coluna legada business_days.';
COMMENT ON COLUMN public.nina_business_hours.is_closed IS
  'true = fechado neste dia, e entao opens_at/closes_at sao NULL (garantido por CHECK). O calculo (next-business-slot.ts) recebe SO os dias abertos: dia ausente da lista esta fechado.';

DROP TRIGGER IF EXISTS set_updated_at ON public.nina_business_hours;
CREATE TRIGGER set_updated_at BEFORE UPDATE ON public.nina_business_hours
  FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- ----------------------------------------------------------------------------
-- 2. PRIVILEGIOS
-- ----------------------------------------------------------------------------
-- 20260819170000:73-74 da ALL para `authenticated` por default privileges; troca-se
-- o herdado por uma lista declarada.
REVOKE ALL ON public.nina_business_hours FROM authenticated;
REVOKE ALL ON public.nina_business_hours FROM anon;
REVOKE ALL ON public.nina_business_hours FROM PUBLIC;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.nina_business_hours TO authenticated;

ALTER TABLE public.nina_business_hours ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- 3. POLICIES — leitura para membro, escrita para owner/admin
-- ----------------------------------------------------------------------------
-- Mesmo desenho de `pipeline_stages` (20260911150000): todo membro precisa LER o
-- horario (a tela de conversa mostra se a empresa esta aberta), mas configurar e
-- de quem administra. Separadas por comando, nunca `FOR ALL`.
DROP POLICY IF EXISTS "Members read tenant nina_business_hours" ON public.nina_business_hours;
CREATE POLICY "Members read tenant nina_business_hours"
  ON public.nina_business_hours FOR SELECT
  USING (public.is_tenant_member(tenant_id));

DROP POLICY IF EXISTS "Owners admins insert tenant nina_business_hours" ON public.nina_business_hours;
CREATE POLICY "Owners admins insert tenant nina_business_hours"
  ON public.nina_business_hours FOR INSERT
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]));

DROP POLICY IF EXISTS "Owners admins update tenant nina_business_hours" ON public.nina_business_hours;
CREATE POLICY "Owners admins update tenant nina_business_hours"
  ON public.nina_business_hours FOR UPDATE
  USING (public.has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]))
  WITH CHECK (public.has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]));

DROP POLICY IF EXISTS "Owners admins delete tenant nina_business_hours" ON public.nina_business_hours;
CREATE POLICY "Owners admins delete tenant nina_business_hours"
  ON public.nina_business_hours FOR DELETE
  USING (public.has_tenant_role(tenant_id, ARRAY['owner'::tenant_role, 'admin'::tenant_role]));

-- ----------------------------------------------------------------------------
-- 4. A DERIVACAO: 7 LINHAS -> A TRIPLA LEGADA
-- ----------------------------------------------------------------------------
-- A tabela e a fonte. As colunas antigas passam a ser um cache para o front que
-- ainda nao migrou — nao um segundo escritor.
--
-- O SINALIZADOR `app.horario_derivando` NAO E ENFEITE, e sem ele os dois gatilhos
-- se comem: esta funcao escreve em `nina_settings`, e o gatilho da secao 5
-- escreve de volta nas 7 linhas ao ver `nina_settings` mudar. O segundo passo
-- ACHATARIA os horarios por dia de volta num par unico — bastaria alguem mudar
-- so o sabado para as horas de todos os dias serem reescritas. `set_config(...,
-- true)` e local a transacao, entao nao vaza para outra sessao.
CREATE OR REPLACE FUNCTION public.nina_business_hours_deriva_legado()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_tenant uuid := COALESCE(NEW.tenant_id, OLD.tenant_id);
  v_abre   time;
  v_fecha  time;
  v_dias   integer[];
BEGIN
  SELECT MIN(h.opens_at), MAX(h.closes_at), array_agg(h.weekday ORDER BY h.weekday)
    INTO v_abre, v_fecha, v_dias
  FROM public.nina_business_hours h
  WHERE h.tenant_id = v_tenant
    AND h.is_closed = false;

  -- NENHUM DIA ABERTO: preserva o que esta la. As tres colunas legadas sao NOT
  -- NULL (20251126124558:279-281) e gravar NULL estouraria; e mesmo que
  -- aceitassem, zerar a tripla de um tenant que so marcou "fechado em todos os
  -- dias" o devolveria ao estado default e reabriria o passo de onboarding dele.
  IF v_dias IS NULL OR array_length(v_dias, 1) IS NULL THEN
    RETURN NULL;
  END IF;

  PERFORM set_config('app.horario_derivando', '1', true);

  UPDATE public.nina_settings s
  SET business_hours_start = v_abre,
      business_hours_end   = v_fecha,
      business_days        = v_dias
  WHERE s.tenant_id = v_tenant
    AND (s.business_hours_start IS DISTINCT FROM v_abre
      OR s.business_hours_end   IS DISTINCT FROM v_fecha
      OR s.business_days        IS DISTINCT FROM v_dias);

  PERFORM set_config('app.horario_derivando', '0', true);

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.nina_business_hours_deriva_legado() IS
  'Mantem nina_settings.business_hours_start/end/business_days como CACHE DERIVADO de nina_business_hours, para o front que ainda le as colunas antigas. A reducao e lossy de proposito: start=min(abertura) e end=max(fechamento) entre os dias abertos, entao horarios diferentes por dia aparecem achatados nas telas antigas. Nenhum dia aberto = nao escreve nada (as colunas sao NOT NULL e zerar reabriria o onboarding do tenant).';

DROP TRIGGER IF EXISTS nina_business_hours_deriva_legado ON public.nina_business_hours;
CREATE TRIGGER nina_business_hours_deriva_legado
  AFTER INSERT OR UPDATE OR DELETE ON public.nina_business_hours
  FOR EACH ROW EXECUTE FUNCTION public.nina_business_hours_deriva_legado();

-- ----------------------------------------------------------------------------
-- 5. O CAMINHO DE VOLTA, ENQUANTO A TELA ANTIGA EXISTIR
-- ----------------------------------------------------------------------------
-- `AgentSettings.tsx:159-161` ainda GRAVA as tres colunas antigas, e essa tela
-- esta no ar para os 8 tenants agora. Sem este gatilho, salvar horario por la
-- mudaria o cache e nao mudaria a fonte: o cliente veria o valor novo na tela e a
-- Nina continuaria prometendo o horario velho ao lead. Tela que mente e pior que
-- tela quebrada.
--
-- Entao a escrita antiga e TRADUZIDA para a fonte: o par vira o horario de todos
-- os dias listados, e os demais dias ficam fechados. ACHATA horario por dia — e
-- tem que achatar mesmo, porque a tela antiga so sabe dizer um par. Quem salva
-- por ela esta afirmando "todos os meus dias abertos tem estas horas".
--
-- Some junto com a tela antiga.
CREATE OR REPLACE FUNCTION public.nina_settings_traduz_horario_legado()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_dia integer;
BEGIN
  -- Veio da derivacao da secao 4: sair, senao o par recem-derivado seria
  -- reescrito por cima dos horarios por dia que o originaram.
  IF COALESCE(current_setting('app.horario_derivando', true), '0') = '1' THEN
    RETURN NULL;
  END IF;

  IF NEW.tenant_id IS NULL THEN
    RETURN NULL;
  END IF;

  FOR v_dia IN 0..6 LOOP
    INSERT INTO public.nina_business_hours (tenant_id, weekday, opens_at, closes_at, is_closed)
    VALUES (
      NEW.tenant_id,
      v_dia,
      CASE WHEN v_dia = ANY(NEW.business_days) THEN NEW.business_hours_start END,
      CASE WHEN v_dia = ANY(NEW.business_days) THEN NEW.business_hours_end   END,
      NOT (v_dia = ANY(NEW.business_days))
    )
    ON CONFLICT (tenant_id, weekday) DO UPDATE
    SET opens_at  = EXCLUDED.opens_at,
        closes_at = EXCLUDED.closes_at,
        is_closed = EXCLUDED.is_closed;
  END LOOP;

  RETURN NULL;
END;
$$;

COMMENT ON FUNCTION public.nina_settings_traduz_horario_legado() IS
  'Traduz a escrita da TELA ANTIGA de horario (AgentSettings, que grava o par business_hours_start/end + business_days) para nina_business_hours, que e a fonte. ACHATA horarios por dia num par unico — comportamento correto, porque a tela antiga so consegue afirmar um par. Guardado por app.horario_derivando para nao entrar em ciclo com nina_business_hours_deriva_legado. Este gatilho sai quando a tela for refeita.';

DROP TRIGGER IF EXISTS nina_settings_traduz_horario_legado ON public.nina_settings;
CREATE TRIGGER nina_settings_traduz_horario_legado
  AFTER UPDATE ON public.nina_settings
  FOR EACH ROW
  WHEN (
    OLD.business_hours_start IS DISTINCT FROM NEW.business_hours_start
    OR OLD.business_hours_end IS DISTINCT FROM NEW.business_hours_end
    OR OLD.business_days      IS DISTINCT FROM NEW.business_days
  )
  EXECUTE FUNCTION public.nina_settings_traduz_horario_legado();

-- ----------------------------------------------------------------------------
-- 6. OS 8 TENANTS QUE JA EXISTEM
-- ----------------------------------------------------------------------------
-- O horario atual vale para os dias marcados em `business_days`; o resto fica
-- fechado. E a unica conversao que preserva a tripla derivada byte a byte — ver o
-- cabecalho sobre o onboarding.
--
-- `ON CONFLICT DO NOTHING` e nao `DO UPDATE`: se este arquivo rodar de novo num
-- banco onde alguem ja configurou horario por dia, o backfill NAO pode achatar o
-- que a tela nova gravou.
INSERT INTO public.nina_business_hours (tenant_id, weekday, opens_at, closes_at, is_closed)
SELECT s.tenant_id,
       d.weekday,
       CASE WHEN d.weekday = ANY(s.business_days) THEN s.business_hours_start END,
       CASE WHEN d.weekday = ANY(s.business_days) THEN s.business_hours_end   END,
       NOT (d.weekday = ANY(s.business_days))
FROM public.nina_settings s
CROSS JOIN generate_series(0, 6) AS d(weekday)
WHERE s.tenant_id IS NOT NULL
ON CONFLICT (tenant_id, weekday) DO NOTHING;

-- ----------------------------------------------------------------------------
-- 7. TENANT NOVO
-- ----------------------------------------------------------------------------
-- Dentro de `seed_tenant_defaults`, junto de settings, pipeline e motivos de
-- perda. Corpo repetido inteiro porque `CREATE OR REPLACE FUNCTION` exige; a
-- UNICA diferenca em relacao a 20260916210000 e o bloco 2.4 no fim.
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

  IF _user_id IS NULL THEN
    RAISE NOTICE '[seed_tenant_defaults] tenant % PULADO: sem dono (created_by nulo e nenhum tenant_members). Confira docs/testes/verifica-seed.sql', _tenant_id;
    RETURN;
  END IF;

  -- 2.1 settings do tenant
  IF NOT EXISTS (SELECT 1 FROM public.nina_settings WHERE tenant_id = _tenant_id) THEN
    INSERT INTO public.nina_settings (tenant_id, user_id, is_active, whatsapp_verify_token)
    VALUES (_tenant_id, _user_id, true, encode(extensions.gen_random_bytes(24), 'hex'));
  END IF;

  -- 2.2 estagios do Kanban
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

  -- 2.3 motivos de perda de fabrica
  INSERT INTO public.deal_lost_reasons (tenant_id, label, system_key, position)
  VALUES
    (_tenant_id, 'Sem resposta',  'sem_resposta',  0),
    (_tenant_id, 'Sem interesse', 'sem_interesse', 1)
  ON CONFLICT (tenant_id, system_key) DO NOTHING;

  -- >>> 2.4 HORARIO POR DIA — O UNICO BLOCO NOVO DESTA VERSAO. <<<
  -- Os 7 dias sempre, para que `nina_business_hours` nunca tenha tenant pela
  -- metade: seg-sex 09-18 aberto, sabado e domingo fechados. E o mesmo default
  -- que as colunas antigas ja tinham (20251126124558:279-281), agora escrito no
  -- unico lugar que o calculo le.
  INSERT INTO public.nina_business_hours (tenant_id, weekday, opens_at, closes_at, is_closed)
  SELECT _tenant_id,
         d.weekday,
         CASE WHEN d.weekday BETWEEN 1 AND 5 THEN TIME '09:00' END,
         CASE WHEN d.weekday BETWEEN 1 AND 5 THEN TIME '18:00' END,
         NOT (d.weekday BETWEEN 1 AND 5)
  FROM generate_series(0, 6) AS d(weekday)
  ON CONFLICT (tenant_id, weekday) DO NOTHING;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.seed_tenant_defaults(uuid, uuid) FROM PUBLIC, anon, authenticated;
