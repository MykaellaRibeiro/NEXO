-- ORDEM (E97-C1, 27/11): esta migration SÓ entra DEPOIS da 20261126020000 (D, e87) e da
-- 20261126030000 (#8, e91). A 20261126020000 também recria followup_relogio: a de cá é a dela
-- (com a guarda `nexo.recuperacao`) + o follow-up com a vendedora. Aplicada antes, a 020000
-- apagaria a espera da vendedora do gatilho. Logo depois desta: 20261127160000 (cron de 15 min).
--
-- Follow-up com a VENDEDORA (regra de produto da Pessoa A, 24/11; prazos de 27/11): até 2
-- follow-ups automáticos quando a conversa está com a equipe (status 'human'), a vendedora falou
-- por último e o cliente não respondeu. 1º = última mensagem da vendedora + 1 h; 2º = a MESMA
-- mensagem + 5 h (relógio corrido); o que cair fora do expediente sai na abertura do próximo
-- horário comercial da empresa. Para na hora se o cliente responder ou a vendedora mandar qualquer
-- mensagem. Nunca em negócio Ganho/Perdido; só com followup_enabled + IA ligada. Quem decide
-- QUEM e QUANDO é o followup-sweeper (modo observação até o nina-orchestrator escrever a mensagem).
--
-- Colunas PRÓPRIAS, separadas do follow-up da IA (followup_count/next_at/last_sent_at), porque
-- aquele fecha o card em Perdido ao chegar no limite, conta recuperação no handoff e é lido por
-- relatórios. Aqui o relógio só marca o início da espera; os prazos (1 h e 5 h) ficam no sweeper.
--   followup_humano_desde         início da espera = sent_at da última mensagem da vendedora
--                                 (from_type 'human'); NULL = nenhuma espera aberta
--   followup_humano_count         quantos follow-ups já saíram nesta espera (0, 1, 2)
--   followup_humano_last_sent_at  quando saiu o último (registro; os prazos contam de _desde)
--
-- O MESMO ESCRITOR de sempre (sem caminho paralelo):
--   followup_relogio (AFTER INSERT em messages)
--     user  -> zera a espera (além do que já zerava);
--     human -> abre/reabre a espera em sent_at, contador 0 (além de tirar o vencimento da IA);
--     nina  -> com a conversa em 'nina', zera a espera (a IA voltou a conversar); com a conversa
--              em 'human' NÃO mexe (é o próprio follow-up desta espera ou a passagem de bastão).
--   mark_conversation_handoff (BEFORE UPDATE em conversations)
--     qualquer volta para 'nina' zera a espera.
-- As colunas do follow-up da IA mudam EXATAMENTE como antes em todos os casos: onde o UPDATE
-- passou a rodar em mais linhas (user, human), ele grava nelas o mesmo valor que elas já tinham.
-- Prova: supabase/tests/followup_humano_antes_depois.sql (função antiga x nova em pg_temp,
-- sobre tabelas temporárias, em transação desfeita).
--
-- Corpos: cópia do pg_get_functiondef no ar em 24/11 (followup_relogio md5 ab265677…,
-- mark_conversation_handoff md5 8e7bb124…), mudando só o marcado com "follow-up com a vendedora".
-- Colunas novas com default constante: sem reescrita da tabela.

alter table public.conversations
  add column if not exists followup_humano_desde timestamptz,
  add column if not exists followup_humano_count integer not null default 0,
  add column if not exists followup_humano_last_sent_at timestamptz;

comment on column public.conversations.followup_humano_desde is
  'Follow-up com a vendedora: início da espera (sent_at da última mensagem human). NULL = sem espera. Escrito só por followup_relogio e mark_conversation_handoff.';
comment on column public.conversations.followup_humano_count is
  'Follow-up com a vendedora: quantos saíram nesta espera (máximo 2). Zera junto com a espera.';
comment on column public.conversations.followup_humano_last_sent_at is
  'Follow-up com a vendedora: quando saiu o último (registro). Os prazos contam de followup_humano_desde: 1º + 1 h, 2º + 5 h (followup-sweeper).';

CREATE OR REPLACE FUNCTION public.followup_relogio()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_delay integer;
  v_conv  record;
BEGIN
  -- e87 PR 3 (20261126020000): mensagem gravada como HISTORICO pela
  -- gravar_mensagens_recuperadas (marca local da transacao) nao mexe em nada.
  IF current_setting('nexo.recuperacao', true) = 'on' THEN
    RETURN NULL;
  END IF;
  SELECT c.status, c.followup_liberado, c.tenant_id
    INTO v_conv
  FROM public.conversations c
  WHERE c.id = NEW.conversation_id;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- Mensagem de um tenant nao mexe no relogio da conversa de outro. Conversa sem
  -- tenant tambem nao: sem tenant nao ha de quem ser o relogio.
  IF v_conv.tenant_id IS NULL OR NEW.tenant_id IS DISTINCT FROM v_conv.tenant_id THEN
    RAISE WARNING 'followup_relogio: mensagem % (tenant %) aponta conversa % (tenant %) — relogio intacto',
      NEW.id, NEW.tenant_id, NEW.conversation_id, v_conv.tenant_id;
    RETURN NULL;
  END IF;

  -- MENSAGEM DO LEAD: zera a rodada inteira.
  --
  -- `followup_next_at = NULL` e nao "agora + N": o relogio conta da ULTIMA
  -- MENSAGEM DA NINA, e a Nina ainda nao respondeu esta. Quando ela responder, o
  -- ramo de baixo agenda. Deixar um vencimento aqui faria a cadencia contar a
  -- partir da fala do lead, que e o oposto da regra.
  --
  -- Follow-up com a vendedora: o cliente respondeu, a espera acaba. A condicao do
  -- WHERE ficou mais larga, mas onde ela passa a casar as colunas da IA ja valem
  -- 0/NULL: o resultado delas e o mesmo de antes.
  IF NEW.from_type = 'user' THEN
    UPDATE public.conversations
    SET followup_count   = 0,
        followup_next_at = NULL,
        followup_humano_desde        = NULL,
        followup_humano_count        = 0,
        followup_humano_last_sent_at = NULL
    WHERE id = NEW.conversation_id
      AND (followup_count <> 0 OR followup_next_at IS NOT NULL
           OR followup_humano_desde IS NOT NULL OR followup_humano_count <> 0
           OR followup_humano_last_sent_at IS NOT NULL);
    RETURN NULL;
  END IF;

  -- PESSOA ASSUMIU A FALA: a Nina nao cobra em cima de atendimento humano. Nao
  -- zera o contador (a rodada continua sendo a mesma se ela voltar), so tira o
  -- vencimento do caminho.
  --
  -- Follow-up com a vendedora: a mensagem dela abre (ou reabre) a espera, contador
  -- zerado. O UPDATE passou a rodar sempre; `followup_next_at` ja NULL continua NULL.
  IF NEW.from_type = 'human' THEN
    UPDATE public.conversations
    SET followup_next_at = NULL,
        followup_humano_desde        = NEW.sent_at,
        followup_humano_count        = 0,
        followup_humano_last_sent_at = NULL
    WHERE id = NEW.conversation_id;
    RETURN NULL;
  END IF;

  -- MENSAGEM DA NINA: (re)agenda.
  --
  -- As TRES condicoes de disparo sao conferidas aqui, e nao so na varredura: uma
  -- conversa que ja foi para o vendedor nao deve nem ficar com vencimento
  -- marcado, senao um toggle ligado depois a faria cobrar um lead que ja esta com
  -- gente. A terceira condicao (estagio com is_ai_managed) e do deal, muda sem
  -- passar por aqui, e por isso e conferida na varredura — este ponto so garante
  -- que a linha nao nasce agendada quando ja e obvio que nao deve.
  IF NEW.from_type <> 'nina' THEN
    RETURN NULL;
  END IF;

  -- Follow-up com a vendedora: a IA voltou a conversar (conversa em 'nina'), a espera
  -- acaba. Com a conversa em 'human' a mensagem da Nina e o proprio follow-up desta
  -- espera (ou a passagem de bastao): nao mexe.
  IF v_conv.status = 'nina' THEN
    UPDATE public.conversations
    SET followup_humano_desde        = NULL,
        followup_humano_count        = 0,
        followup_humano_last_sent_at = NULL
    WHERE id = NEW.conversation_id
      AND (followup_humano_desde IS NOT NULL OR followup_humano_count <> 0
           OR followup_humano_last_sent_at IS NOT NULL);
  END IF;

  -- e72: `followup_liberado` (nunca teve handoff, ou voltou para a IA depois do ultimo)
  -- em vez de `handoff_at IS NOT NULL`.
  IF v_conv.status <> 'nina' OR NOT v_conv.followup_liberado THEN
    RETURN NULL;
  END IF;

  SELECT s.followup_delay_hours INTO v_delay
  FROM public.nina_settings s
  WHERE s.tenant_id = v_conv.tenant_id;

  -- Sem linha de settings, o default da coluna. Tenant sem configuracao nao e
  -- motivo para a conversa ficar sem relogio — o toggle e que decide se alguem
  -- vai ler este vencimento.
  v_delay := COALESCE(v_delay, 26);

  -- NAO checamos `followup_enabled` aqui DE PROPOSITO: o vencimento e um fato do
  -- relogio, nao uma decisao de produto. Assim, ligar o toggle passa a valer para
  -- as conversas que ja estao em andamento, em vez de so para as que receberem
  -- mensagem depois.
  --
  -- Uma resposta da Nina vira N linhas (chunks) e portanto N execucoes desta
  -- trigger, todas gravando o mesmo `now() + delay` com segundos de diferenca. A
  -- ultima vence, que e exatamente "contar a partir da ultima mensagem dela".
  UPDATE public.conversations
  SET followup_next_at = NEW.created_at + make_interval(hours => v_delay)
  WHERE id = NEW.conversation_id;

  RETURN NULL;
END;
$function$;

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
    -- e72 (19/11): desde que a conversa devolvida para a IA volta ao follow-up
    -- (followup_liberado), pode haver follow-up DEPOIS de um handoff anterior. Um novo
    -- handoff depois dele conta como recuperacao, uma vez por lead (decisao de 19/11);
    -- a regra "uma vez" continua sendo `followup_recovered_at IS NULL` abaixo.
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

  -- e72: volta para a IA de uma conversa que teve handoff. handoff_at fica (historico) e
  -- followup_liberado passa a valer. O vencimento de antes do handoff sai: o follow-up so
  -- volta depois que a IA falar de novo (o relogio arma na proxima mensagem da Nina). Conversa
  -- que nunca teve handoff (pausada e retomada) nao muda.
  IF OLD.status <> 'nina' AND NEW.status = 'nina' AND NEW.handoff_at IS NOT NULL THEN
    NEW.ia_retomada_em := now();
    NEW.followup_next_at := NULL;
  END IF;

  -- Follow-up com a vendedora: qualquer volta para a IA encerra a espera.
  IF OLD.status <> 'nina' AND NEW.status = 'nina' THEN
    NEW.followup_humano_desde        := NULL;
    NEW.followup_humano_count        := 0;
    NEW.followup_humano_last_sent_at := NULL;
  END IF;

  RETURN NEW;
END;
$function$;

-- e97 parte 2 (24/11): RASCUNHO do follow-up com a vendedora, MODO OBSERVAÇÃO. O followup-sweeper
-- (com service_role) escreve aqui o texto que o modelo gerou e o desfecho da conferência do v85
-- (_shared/followup-humano.ts), SÓ das empresas liberadas na lista do código, e NÃO envia nada.
-- A Pessoa A lê antes de o envio existir. Um rascunho por conversa, espera e tentativa (o sweeper
-- não chama o modelo de novo para a mesma espera). A conversa e a empresa ficam amarradas pela
-- chave composta (conversation_id, tenant_id) -> conversations(id, tenant_id).
-- Leitura: só a equipe Wolf (platform_admins). Escrita: só service_role (nenhuma policy de escrita).
create table if not exists public.followup_humano_rascunhos (
  id                    uuid primary key default gen_random_uuid(),
  tenant_id             uuid not null references public.tenants(id) on delete cascade,
  conversation_id       uuid not null,
  tentativa             smallint not null check (tentativa between 1 and 2),
  followup_humano_desde timestamptz not null,
  texto                 text not null,
  desfecho              text not null,
  created_at            timestamptz not null default now(),
  constraint followup_humano_rascunhos_conversa_fk foreign key (conversation_id, tenant_id)
    references public.conversations(id, tenant_id) on delete cascade,
  constraint followup_humano_rascunhos_unico unique (conversation_id, followup_humano_desde, tentativa)
);

create index if not exists followup_humano_rascunhos_tenant_criado_idx
  on public.followup_humano_rascunhos (tenant_id, created_at desc);

comment on table public.followup_humano_rascunhos is
  'Follow-up com a vendedora em MODO OBSERVAÇÃO: texto gerado e desfecho da conferência, nada enviado. Escreve só o followup-sweeper (service_role); lê só platform_admins.';

alter table public.followup_humano_rascunhos enable row level security;
revoke all on table public.followup_humano_rascunhos from public, anon, authenticated;
grant select on table public.followup_humano_rascunhos to authenticated;
grant all on table public.followup_humano_rascunhos to service_role;

drop policy if exists followup_humano_rascunhos_so_wolf_le on public.followup_humano_rascunhos;
create policy followup_humano_rascunhos_so_wolf_le on public.followup_humano_rascunhos
  for select to authenticated
  using (public.is_platform_admin());
