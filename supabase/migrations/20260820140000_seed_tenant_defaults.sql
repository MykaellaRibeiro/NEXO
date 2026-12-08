-- ============================================================================
-- Todo tenant nasce configurado — a semeadura vira do banco
-- ============================================================================
-- O PROBLEMA, e por que ele é silencioso
-- Hoje o banco tem 0 pipeline_stages. `auto_create_deal_on_contact`
-- (20260715032159:43-53) faz `SELECT ... LIMIT 1` de estágio ativo e
-- `IF first_stage_id IS NOT NULL THEN insert deal`. Sem estágio, não acha, e
-- RETORNA SEM ESCREVER NADA: o lead entra, a conversa acontece, a IA responde, e
-- nenhum card aparece no Kanban. Sem erro, sem log, sem exceção.
-- A `nina_settings` do tenant virou dependência dura no mesmo caminho: depois da
-- remoção dos defaults hardcoded do orquestrador, tenant sem settings levanta
-- NoRetryError e o lead NÃO é respondido.
--
-- A CAUSA ERA A EDGE FUNCTION `initialize-system`, QUE NUNCA RODOU
-- Ela é chamada no cadastro dentro de um try/catch que ignora o erro, e o código
-- não desestrutura `error` — `supabase.functions.invoke` não lança em resposta
-- não-2xx, então o catch nunca dispara e o log imprime sucesso mesmo com 404.
-- Semeadura que depende de chamada de rede que ninguém confere não é semeadura.
--
-- POR QUE ISTO VEM PARA O BANCO
-- Aqui a semeadura pendura no tenant EXISTIR, não em quem o criou. Some a chamada
-- de rede, some o 404, e "tenant criado e não configurado" deixa de ser um estado
-- possível — em vez de ser um estado que alguém trata depois.
--
-- POR QUE TRIGGER EM `tenants` E NÃO DENTRO DO `create_tenant`
-- Existem DOIS caminhos de criação de tenant, e o principal não é o botão:
--   `handle_new_user` (20260715032122:293-336, bloco "Se não havia convite, cria
--     tenant próprio e vira owner") — é por aqui que nasce o tenant de quem SE
--     CADASTRA, ou seja, o caminho dos clientes reais;
--   `create_tenant` (20260715040223) — é o botão "criar outra empresa".
-- Semear só no `create_tenant` não semearia nada para cliente que se cadastra.
-- Pendurando em `AFTER INSERT ON public.tenants`, os dois caminhos ficam cobertos
-- e qualquer caminho futuro também, sem ninguém precisar lembrar de chamar.
--
-- DUAS PROTEÇÕES DELIBERADAS, porque este código roda DENTRO do cadastro
-- Um erro aqui aborta a transação do `handle_new_user` e quebra o cadastro
-- inteiro. Por isso:
--   1. NÃO usa `auth.uid()` em lugar nenhum. O contexto do `handle_new_user` é
--      justamente `auth.uid()` nulo, e qualquer dependência dele seria uma bomba
--      que só explode no cadastro real.
--   2. Recebe tenant e dono por parâmetro e é `SECURITY DEFINER`, então não
--      depende de RLS, de filiação já existir, nem da ordem dos INSERTs de quem a
--      chamou.
-- Conferido, e é o que permite passar `tenant_id` explícito sem susto: o trigger
-- genérico `trg_set_tenant_id` (20260715032159:12-22) está em `pipeline_stages` e
-- `nina_settings`, mas o corpo dele só age `IF NEW.tenant_id IS NULL` — como esta
-- função sempre passa o tenant, ele é no-op aqui.
--
-- ============================================================================
-- O QUE ESTA MIGRATION PASSOU A CARREGAR, e não é de graça
-- ============================================================================
-- `user_id` é NOT NULL nas 9 tabelas de negócio desde 20260714152224:76-84, e
-- **sem DEFAULT em nenhuma**: a coluna entrou como `uuid` puro
-- (20251209152939:104-113 e 20260714152224:20-26), não existe nenhum
-- `ALTER COLUMN user_id SET DEFAULT` na cadeia, e nenhum trigger a preenche — o
-- único trigger genérico de dono é o `trg_set_tenant_id`, que cuida de
-- `tenant_id`. Logo, semear `nina_settings` e `pipeline_stages` OBRIGA a passar
-- `user_id`, e a única origem disponível no momento do INSERT do tenant é
-- `tenants.created_by`.
--
-- REGISTRO PARA QUEM FOR REMOVER O VESTÍGIO: a partir daqui o `user_id` legado
-- deixa de conter só dado velho e passa a receber dado NOVO, escrito por este
-- seed, em toda linha semeada de todo tenant novo. Quem for tirar a coluna não
-- vai poder tratá-la como "resíduo do modelo anterior que ninguém mais escreve":
-- vai ter que derrubar o NOT NULL de 20260714152224:80-81 primeiro, e só então
-- limpar. É custo consciente de um NOT NULL que não pode cair hoje, e está
-- escrito aqui porque é aqui que quem for remover vai olhar.
--
-- O QUE **NÃO** VEIO, e o motivo de cada um
--   `profiles` e `user_roles` — já são escritos pelo `handle_new_user`. Repetir
--     aqui criaria um segundo escritor da mesma linha.
--   o papel global `admin` do primeiro usuário — é a decisão D7, e propagá-lo é o
--     oposto do que ela vai resolver.
--   `system_prompt_override` — fica NULL de propósito. O orquestrador já faz
--     `system_prompt_override || getDefaultSystemPrompt()`, então gravar o texto
--     aqui seria a TERCEIRA cópia do mesmo prompt no repo.
--   `tag_definitions`, `teams`, `team_functions` — não estão no caminho do lead.
--     Tag é rótulo; equipe é Passo 23. Não semear não custa nada hoje.
--
-- ACHADO QUE ESTA MIGRATION RESOLVE DE LAMBUJA
-- `whatsapp_verify_token` tem DEFAULT 'viver-de-ia-nina-webhook' no schema
-- (20251126124558:271) — string versionada no repo, IGUAL para todo tenant. Com o
-- handshake invertido (acha o tenant PELO token), dois tenants no default fariam
-- o `.maybeSingle()` devolver erro e o handshake ser recusado para os dois. Por
-- isso o seed gera token próprio, com `encode(extensions.gen_random_bytes(24),
-- 'hex')` — mesmo padrão de `tenant_invites.token` (20260715032122:52), e
-- `extensions.` qualificado pelo mesmo motivo escrito lá: o DEFAULT é avaliado por
-- quem insere, cujo search_path não é o da migration.
--
-- COMO CONFERIR DEPOIS DO PUSH: `docs/testes/verifica-seed.sql`. O motivo de esse
-- arquivo existir está na seção 4, no bloco sobre o `RAISE NOTICE`.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Unicidade de `nina_settings`: a errada sai, a certa entra
-- ----------------------------------------------------------------------------
-- 1.1 SAI: `nina_settings_user_id_unique` (20251209185919:10)
-- É invariante do modelo de UMA INSTALAÇÃO POR USUÁRIO, de quando cada pessoa
-- tinha uma configuração e ponto. Sob multi-tenant ela é simplesmente falsa: o
-- mesmo dono pode ter várias empresas, e cada empresa tem as SUAS settings.
--
-- Hoje ela dorme, e é isso que a torna armadilha: toda linha de `nina_settings`
-- tem `user_id` NULL, e UNIQUE aceita N NULLs. Ela acorda no instante em que
-- alguém começa a preencher `user_id` — que é exatamente o que esta migration
-- passa a fazer. Sem este DROP:
--   o SEGUNDO tenant do mesmo dono (`create_tenant`, o botão "criar outra
--     empresa") colidiria dentro do trigger AFTER INSERT e derrubaria o INSERT do
--     tenant — o cadastro da segunda empresa falhando por uma constraint de 2025;
--   o backfill da seção 4 já falharia hoje se dois tenants existentes tivessem o
--     mesmo `created_by`, ou se a linha legada de `nina_settings` (a de
--     `tenant_id` NULL) carregasse o `user_id` de um dono atual.
-- É substituída pela unicidade certa — por `tenant_id`, em 1.2, nesta mesma
-- migration, e não em algum passo futuro. `IF EXISTS` porque o banco de
-- construção foi montado pelo script, não pela cadeia, e pode não tê-la.
-- Nada depende dela: não há `upsert`/`onConflict` sobre `user_id` em `nina_settings`
-- em lugar nenhum do repo.
ALTER TABLE public.nina_settings
  DROP CONSTRAINT IF EXISTS nina_settings_user_id_unique;

-- 1.2 ENTRA: uma linha de nina_settings por tenant — invariante, não conveniência
-- É o que sustenta o `.maybeSingle()` da resolução de settings no orquestrador:
-- com duas linhas para o mesmo tenant, o PostgREST devolve erro e o código cai no
-- caminho de "não achei". Parcial porque a linha semeada pela própria cadeia
-- (20251126124558:291, `INSERT INTO nina_settings (is_active)`) tem `tenant_id`
-- NULL e precisa continuar existindo.
CREATE UNIQUE INDEX IF NOT EXISTS nina_settings_tenant_id_uniq
  ON public.nina_settings (tenant_id)
  WHERE tenant_id IS NOT NULL;

-- ----------------------------------------------------------------------------
-- 2. A semeadura, idempotente por tenant
-- ----------------------------------------------------------------------------
-- Idempotência por `NOT EXISTS` sobre o próprio tenant, e não por ON CONFLICT:
-- não há constraint natural em `pipeline_stages` para conflitar (título não é
-- único, e não deve ser — o cliente pode renomear), então a guarda é "este tenant
-- já tem estágio? então não mexe". Consequência desejada: rodar de novo é no-op, e
-- NÃO desfaz personalização — cliente que apagou uma coluna do Kanban não a
-- recebe de volta.

-- A assinatura ganhou o dono, então a de 1 argumento não pode ficar viva ao lado:
-- `CREATE OR REPLACE` com aridade diferente cria SOBRECARGA, não substitui, e
-- ficariam duas funções com o mesmo nome — uma delas incapaz de satisfazer o
-- NOT NULL de `user_id`. `IF EXISTS` porque no repo esta migration nunca foi
-- aplicada; o DROP existe para o caso de o rascunho de 1 argumento ter sido
-- colado no SQL Editor em algum momento.
DROP FUNCTION IF EXISTS public.seed_tenant_defaults(uuid);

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

  -- 2.1 settings do tenant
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
  -- Nota de divergência: a cadeia tem DUAS paletas para os mesmos estágios
  -- (slate/cyan/violet em 20251129024326 e 20251208215915, blue/yellow/purple em
  -- initialize-system). Usei a do initialize-system, que é a que está sendo
  -- portada. Se a tela espera a outra, é aqui que se troca.
  IF NOT EXISTS (SELECT 1 FROM public.pipeline_stages WHERE tenant_id = _tenant_id) THEN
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

-- Mesma linha de endurecimento das outras funções internas SECURITY DEFINER
-- (20260727154920:30-44): esta recebe um tenant_id ARBITRÁRIO e escreve com
-- privilégio de dono, então não pode ser chamável por usuário autenticado.
REVOKE EXECUTE ON FUNCTION public.seed_tenant_defaults(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3. Pendura no tenant existir
-- ----------------------------------------------------------------------------
-- O trigger passa `NEW.created_by` e SÓ ele — não consulta `tenant_members`, e não
-- pode: em `AFTER INSERT ON tenants` a filiação ainda não existe (no
-- `create_tenant` o membro é inserido DEPOIS do tenant, e no `handle_new_user`
-- também). Quem tem as duas fontes é o backfill da seção 4, onde a filiação já
-- está lá.
CREATE OR REPLACE FUNCTION public.trg_seed_tenant_defaults()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.seed_tenant_defaults(NEW.id, NEW.created_by);
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.trg_seed_tenant_defaults() FROM PUBLIC, anon, authenticated;

-- AFTER INSERT: a linha de `tenants` já existe quando o seed roda, então o
-- `tenant_id` das filhas tem alvo válido. Não depende de `tenant_members` já
-- existir — e não pode depender, porque no `create_tenant` a filiação é inserida
-- DEPOIS do tenant.
DROP TRIGGER IF EXISTS trg_tenants_seed_defaults ON public.tenants;
CREATE TRIGGER trg_tenants_seed_defaults
  AFTER INSERT ON public.tenants
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_seed_tenant_defaults();

-- ----------------------------------------------------------------------------
-- 4. Backfill dos tenants que já existem
-- ----------------------------------------------------------------------------
-- Sem isto, o trigger só valeria para tenant novo e o cliente que JÁ existe
-- continuaria sem estágio nenhum — que é exatamente o estado de hoje. É a parte
-- que conserta o banco atual, não só o futuro.
--
-- O DONO VEM DE `created_by`, COM `tenant_members` COMO SEGUNDA FONTE
-- A ordem não é preferência, é o que cada contexto tem à mão: aqui a filiação já
-- existe, no trigger não. Por isso o trigger usa só `created_by` e o backfill pode
-- usar os dois.
-- É necessário porque `created_by` é NULLABLE e `ON DELETE SET NULL`
-- (20260715032122:17): tenant cujo criador foi apagado do `auth.users` tem a coluna
-- nula. Sem o COALESCE, esse tenant estouraria o NOT NULL de `user_id` e **a
-- migration inteira falharia** — um tenant velho com dono apagado impedindo o
-- conserto de todos os outros.
-- O que sobra sem semear é tenant com `created_by` nulo E sem nenhum membro. Esse
-- já é irrecuperável por construção (é o estado da linha 21 da lista "fora do
-- escopo": tenant sem membro nenhum, com dado vivo e invisível), e pular é
-- correto: não há a quem atribuir a linha.
--
-- E O `NOTICE` NÃO BASTA — É POR ISSO QUE EXISTE UM ARQUIVO DE VERIFICAÇÃO
-- O SQL Editor do Supabase **não exibe `RAISE NOTICE`**, só result set e mensagem
-- de erro (é a mesma razão pela qual `teste-isolamento-tenant.sql` entrega o
-- relatório como `RAISE EXCEPTION`). Então o NOTICE abaixo é registro para o log
-- da plataforma, não aviso para quem roda: sozinho, "pulou 1 tenant" seria mais
-- uma falha silenciosa desta mesma família — a migration dizendo sucesso e um
-- tenant ficando sem configuração sem ninguém ver.
-- Quem torna o pulo visível é **`docs/testes/verifica-seed.sql`**, que se roda
-- DEPOIS do push e conta o que ficou sem semear, com o esperado (0) escrito ao
-- lado. Aviso que ninguém lê não é aviso.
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
      RAISE NOTICE '[seed_tenant_defaults] backfill PULOU tenant %: created_by nulo e nenhum tenant_members', t.id;
    ELSE
      PERFORM public.seed_tenant_defaults(t.id, t.seed_user_id);
      n_ok := n_ok + 1;
    END IF;
  END LOOP;
  RAISE NOTICE '[seed_tenant_defaults] backfill: % tenant(s) com dono resolvido, % pulado(s) sem dono. CONFIRA com docs/testes/verifica-seed.sql', n_ok, n_skip;
END $$;
