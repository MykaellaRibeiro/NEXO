-- ============================================================================
-- REGRA: ETAPA QUE A IA NAO ATENDE DESLIGA A IA NA CONVERSA
--
-- Quando um deal entra numa etapa com `ia_atende = false`, a conversa do contato
-- passa a `status = 'human'`. Vale para os CINCO escritores de `stage_id`, e e
-- por isso que mora em trigger e nao em `move_deal_stage` (que o front sequer
-- usa hoje) nem no orquestrador (que deixaria a conversa calada com
-- `status='nina'`, fazendo a tela mentir sobre quem atende).
--
-- ============================================================================
-- POR QUE UMA COLUNA NOVA, E NAO `is_ai_managed`
-- ============================================================================
-- `is_ai_managed` significa UMA coisa so: "a IA pode MOVER o card para esta
-- etapa". E assim que `analyze-conversation:156-163` a usa — ela monta o `enum`
-- de destinos da tool `determine_deal_stage`. NAO significa "a IA atende aqui".
--
-- A prova esta em "Novos Leads": `is_ai_managed = false` nos NOVE tenants, e e
-- exatamente onde todo lead nasce e e atendido pela IA. Reusar a coluna faria a
-- regra desligar a IA justamente na etapa em que ela mais trabalha.
--
-- E NAO E CASO HIPOTETICO. No historico real (`deal_stage_history`, 208 linhas):
--
--   76 entradas em etapa nao gerenciada  <- os movimentos que a regra alcanca
--   21 delas sao RETORNO para position 0 <- 28%, em 14 deals de 3 tenants
--
-- O mais recente foi em 22/09 (Pessoa E, de "Agendado" para "Novos Leads").
-- Com `is_ai_managed`, esses 21 movimentos teriam desligado a IA de conversas
-- que ela deve atender.
--
-- ============================================================================
-- `position = 0` APARECE UMA VEZ, NO BACKFILL, E NUNCA MAIS
-- ============================================================================
-- O backfill e `ia_atende = (is_ai_managed OR position = 0)`. O `position = 0`
-- e uma DECISAO DE SEMEADURA, tomada uma vez com o banco na mao: hoje a primeira
-- coluna de todo funil e a de entrada, e e onde a IA atende.
--
-- ELE NAO PODE VIRAR REGRA DE RUNTIME, e isto e a armadilha declarada do projeto
-- (CLAUDE.md): "indice de coluna hard-coded (0/1/2). O padrao correto e binding
-- explicito por estagio. O indice nao fica como fallback: ele volta a ser a
-- verdade no primeiro bug."
--
-- Os motivos concretos de `position` nao servir como regra:
--   * a tela permite DUAS etapas ativas na mesma position — o desempate por id
--     em `reiniciar_historico_do_contato` existe por causa disso;
--   * o cliente reordena o funil, e a semantica mudaria sem ninguem saber;
--   * ja ha tenant que pula posicao (Pessoa F vai de 2 para 4) e tenants com
--     100/101 nas terminais.
--
-- Depois desta migration, a verdade e a COLUNA, editada pela Wolf no painel.
-- Nenhum caminho de runtime le `position` para decidir atendimento.
--
-- DEFAULT `true`, e nao `false`: etapa nova criada pela Wolf atende por padrao, e
-- desligar a IA e ato deliberado. O contrario faria uma etapa recem-criada
-- silenciar a IA sem ninguem ter pedido.
-- ============================================================================


-- ----------------------------------------------------------------------------
-- (1) pipeline_stages.ia_atende
--
-- Nasce NULLABLE e sem default de proposito. `NOT NULL DEFAULT true` preencheria
-- as 55 linhas com `true` ANTES do backfill, e o backfill entao nao teria como
-- distinguir o que ja era `true` do que ele proprio pos — as 29 etapas que devem
-- nascer `false` sairiam todas ligadas. O default entra DEPOIS, para valer so
-- das proximas.
-- ----------------------------------------------------------------------------
alter table public.pipeline_stages
  add column if not exists ia_atende boolean;

update public.pipeline_stages
   set ia_atende = (is_ai_managed or position = 0)
 where ia_atende is null;

alter table public.pipeline_stages alter column ia_atende set default true;
alter table public.pipeline_stages alter column ia_atende set not null;

comment on column public.pipeline_stages.ia_atende is
  'A IA ATENDE a conversa enquanto o deal esta nesta etapa. NAO CONFUNDIR com is_ai_managed, '
  'que significa "a IA pode MOVER o card para ca" e e o que analyze-conversation:156-163 le '
  'para montar o enum de destinos. As duas sao perguntas diferentes: "Novos Leads" tem '
  'is_ai_managed=false nos nove tenants e e onde a IA mais atende. Lida pelo trigger '
  'trg_deal_stage_ia_off, que poe a conversa em status=human quando o deal entra numa etapa '
  'com ia_atende=false. Semeada por (is_ai_managed OR position=0) em 20260923070000; '
  'position NAO e consultada em runtime e nao deve voltar a ser.';


-- ----------------------------------------------------------------------------
-- (2) handoff_origin ganha 'stage'
--
-- O CHECK atual so aceita ('human','ai'), entao gravar um terceiro valor faria o
-- UPDATE da conversa FALHAR — e, como o trigger roda na mesma transacao do move,
-- derrubaria o movimento do card junto. Ampliar o conjunto e pre-requisito da
-- regra, nao enfeite.
--
-- Valor proprio, e nao 'ai': o handoff da IA e uma DECISAO do modelo
-- (nina-orchestrator:2169, tool encerrar_para_vendedor); este aqui e consequencia
-- automatica de alguem mover um card. Somar os dois num 'ai' so apagaria a
-- diferenca justamente em cima da metrica de quantos handoffs a IA decide.
-- ----------------------------------------------------------------------------
alter table public.conversations drop constraint if exists conversations_handoff_origin_check;
alter table public.conversations add  constraint conversations_handoff_origin_check
  check (handoff_origin is null or handoff_origin = any (array['human', 'ai', 'stage']));

comment on column public.conversations.handoff_origin is
  'Quem causou a passagem para atendimento humano: ai = a IA decidiu (tool '
  'encerrar_para_vendedor, nina-orchestrator:2169); human = uma pessoa clicou em "Assumir '
  'conversa" (ChatInterface.tsx:443); stage = o deal entrou numa etapa com ia_atende=false e '
  'o trigger trg_deal_stage_ia_off desligou a IA. NULL = nunca virou humano.';


-- ============================================================================
-- (3) O TRIGGER
-- ============================================================================
-- FUNCAO PROPRIA, e nao um bloco dentro de `registrar_entrada_em_estagio`:
-- aquele levanta excecao quando o deal nao tem `tenant_id`, e misturar faria uma
-- falha de roteamento de atendimento derrubar a gravacao do historico, e o
-- contrario tambem. Responsabilidades diferentes, funcoes diferentes.
--
-- O NOME faz a ordem: `trg_deal_stage_history` < `trg_deal_stage_ia_off`
-- (alfabetica), entao o movimento e REGISTRADO antes de ser reagido. Os dois sao
-- independentes — um escreve `deal_stage_history` e `deals.stage_entered_at`, o
-- outro escreve `conversations` — e, como tudo e uma transacao, se qualquer um
-- falhar os dois sao desfeitos.
--
-- ----------------------------------------------------------------------------
-- TRANSICAO, NUNCA ESTADO — A LINHA QUE NAO PODE SER "CONSERTADA"
-- ----------------------------------------------------------------------------
-- Este trigger e `AFTER UPDATE OF stage_id` e NAO tem `INSERT`. Isso e
-- deliberado e e o que mantem o sistema funcionando:
--
-- Se a regra valesse para o ESTADO (ou se disparasse no INSERT), todo lead novo
-- nasceria com a IA desligada — porque `auto_create_deal_on_contact` cria o deal
-- na primeira etapa do funil, e ha tenant cuja primeira etapa pode ter
-- `ia_atende = false` no dia em que a Wolf editar. A regra e sobre MUDAR para uma
-- etapa que a IA nao atende, nao sobre estar nela.
--
-- Quem "consertar" isto acrescentando `OR INSERT` desliga a IA de todos os leads
-- novos daquele tenant, e o sintoma aparece como "a Nina parou de responder" sem
-- nada no log.
--
-- ----------------------------------------------------------------------------
-- SEM VOLTA AUTOMATICA
-- ----------------------------------------------------------------------------
-- Card voltando para etapa com `ia_atende = true` NAO religa a IA. O retorno e o
-- botao que ja existe (`ChatInterface.tsx:434`). Tres razoes:
--   * o vendedor assumiu por um motivo que o banco nao registra;
--   * `conversations.handoff_at` e permanente, e `followup_relogio` testa
--     `status <> 'nina' OR handoff_at IS NOT NULL` — religar produziria uma IA
--     que responde mas nunca mais faz follow-up, estado que hoje nao existe;
--   * mover card e acao de qualquer membro; devolver a fala para a IA no meio de
--     um atendimento humano nao pode ser efeito colateral de arrastar um card.
-- ============================================================================
create or replace function public.desligar_ia_em_etapa_nao_gerenciada()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_ia_atende boolean;
  v_conv_id   uuid;
begin
  -- Deal orfao nao tem conversa que se possa achar com seguranca. Silencio aqui
  -- e correto: quem grita sobre deal sem tenant e o trigger de historico, e duas
  -- excecoes para o mesmo defeito so tornariam a mensagem pior.
  if NEW.tenant_id is null or NEW.contact_id is null then
    return null;
  end if;

  -- MESMA ETAPA NAO E TRANSICAO. `UPDATE OF stage_id` dispara quando a coluna
  -- esta na statement mesmo com valor igual, e `moveDealStage` sempre a inclui —
  -- sem esta guarda, salvar o card sem mover desligaria a IA.
  if NEW.stage_id is not distinct from OLD.stage_id then
    return null;
  end if;

  select ps.ia_atende
    into v_ia_atende
    from public.pipeline_stages ps
   where ps.id = NEW.stage_id
     and ps.tenant_id = NEW.tenant_id;

  -- `is not false` cobre os tres casos de uma vez: `true` (a IA atende), e
  -- `NULL` (etapa de outro tenant, ou apagada entre o move e este SELECT). Na
  -- duvida, NAO desliga: errar para o lado de deixar a IA atendendo e recuperavel
  -- por um clique; errar para o lado de silenciar a IA some do radar.
  if v_ia_atende is not false then
    return null;
  end if;

  -- A CONVERSA. `status = 'nina'` esta no WHERE, e nao num `if` depois: e o que
  -- garante que 'human' (ja e humano) e 'paused' (pausa e decisao de outra
  -- natureza) nunca sejam tocados, nem mesmo em corrida.
  --
  -- UMA SO, A MAIS RECENTE. O inventario do B3.4 mediu 0 contatos com mais de
  -- uma conversa, entao hoje o `limit 1` nunca escolhe. Ele existe para o dia em
  -- que houver: desligar a IA em conversa antiga e reaberta ao mesmo tempo
  -- deixaria o lead sem ninguem respondendo no canal que ele esta usando.
  -- `nulls last` porque conversa sem `last_message_at` nunca recebeu mensagem e
  -- perde para qualquer uma que recebeu.
  select c.id
    into v_conv_id
    from public.conversations c
   where c.contact_id = NEW.contact_id
     and c.tenant_id  = NEW.tenant_id
     and c.status     = 'nina'
   order by c.last_message_at desc nulls last, c.created_at desc
   limit 1;

  if v_conv_id is null then
    return null;  -- contato sem conversa, ou nenhuma em 'nina'. Nada a fazer.
  end if;

  -- SECURITY DEFINER BYPASSA A RLS de `conversations`. O isolamento e o
  -- `tenant_id = NEW.tenant_id` no SELECT acima e no UPDATE abaixo — os dois, e
  -- nenhum deles e opcional.
  update public.conversations c
     set status         = 'human',
         handoff_origin = 'stage',
         -- DONO SO SE AINDA NAO HOUVER UM. `coalesce` e o que impede esta regra
         -- de roubar uma conversa ja atribuida: se alguem do time assumiu, o
         -- nome dele fica. `deals.owner_id` referencia `team_members(id)`, a
         -- mesma coisa que `assigned_user_id` guarda — conferido, os dois falam
         -- a mesma lingua. Conversa humana sem dono e o problema que o B2.3
         -- resolveu, e nao pode voltar por esta porta.
         assigned_user_id = coalesce(c.assigned_user_id, NEW.owner_id)
   where c.id        = v_conv_id
     and c.tenant_id = NEW.tenant_id
     and c.status    = 'nina';

  return null;  -- AFTER trigger: o retorno e ignorado.
end;
$$;

comment on function public.desligar_ia_em_etapa_nao_gerenciada() is
  'Poe a conversa do contato em status=human quando o deal ENTRA numa etapa com '
  'ia_atende=false. AFTER UPDATE OF stage_id e SEM INSERT: a regra e sobre a TRANSICAO, nunca '
  'sobre o estado — acrescentar INSERT desligaria a IA de todo lead novo. So age sobre '
  'status=nina (o WHERE garante, nao um if): human e paused nunca sao tocados. Grava '
  'handoff_origin=stage e, se a conversa nao tiver dono, assigned_user_id = deals.owner_id. '
  'Mais de uma conversa: so a mais recente por last_message_at. NAO HA VOLTA AUTOMATICA — '
  'card voltando para etapa atendida nao religa a IA, porque handoff_at e permanente e o '
  'follow-up ja nao voltaria. SECURITY DEFINER: bypassa RLS; o isolamento e o tenant_id no '
  'SELECT e no UPDATE.';

drop trigger if exists trg_deal_stage_ia_off on public.deals;
create trigger trg_deal_stage_ia_off
  after update of stage_id on public.deals
  for each row
  execute function public.desligar_ia_em_etapa_nao_gerenciada();


-- ============================================================================
-- (4) O PAINEL DA WOLF PASSA A EDITAR E LER `ia_atende`
-- ============================================================================
-- `update_stage_ai_criteria` ganha um quarto argumento, entao a assinatura muda e
-- a versao de tres argumentos tem de SAIR — sem o drop ficariam duas sobrecargas
-- e uma chamada sem `p_ia_atende` resolveria para a antiga, que nao conhece a
-- coluna nova. Nenhum consumidor quebra: a RPC nao tem nenhuma chamada em `src/`
-- (o painel da plataforma ainda nao existe em tela).
drop function if exists public.update_stage_ai_criteria(uuid, text, boolean);

create or replace function public.update_stage_ai_criteria(
  p_stage_id       uuid,
  p_criteria       text,
  p_is_ai_managed  boolean,
  p_ia_atende      boolean
)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin     uuid := auth.uid();
  v_tenant_id uuid;
begin
  if not public.is_platform_admin() then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  if p_stage_id is null or p_is_ai_managed is null or p_ia_atende is null then
    raise exception 'update_stage_ai_criteria: p_stage_id, p_is_ai_managed e p_ia_atende sao obrigatorios'
      using errcode = '22004';
  end if;

  select ps.tenant_id into v_tenant_id
    from public.pipeline_stages ps
   where ps.id = p_stage_id;

  if not found then
    raise exception 'etapa % nao encontrada', p_stage_id using errcode = 'P0002';
  end if;

  -- Etapa gerenciada sem criterio e cadastro morto: analyze-conversation:156-163
  -- filtra por `ai_trigger_criteria not null`, entao ela nunca seria oferecida a
  -- IA e o admin sairia da tela achando que ligou.
  if p_is_ai_managed and btrim(coalesce(p_criteria, '')) = '' then
    raise exception 'etapa marcada como gerenciada pela IA precisa de criterio: '
                    'analyze-conversation ignora etapa com ai_trigger_criteria vazio'
      using errcode = '22023';
  end if;

  -- `is_ai_managed = true` COM `ia_atende = false` e recusado. A IA poderia mover
  -- o card para ca e, ao chegar, se desligaria sozinha — no mesmo turno, por
  -- decisao dela. Nao ha leitura util dessa combinacao, e deixar passar criaria
  -- um desligamento que ninguem pediu e que o log atribui a um movimento
  -- automatico. O inverso (`false`/`true`) e legitimo e comum: "Novos Leads".
  if p_is_ai_managed and not p_ia_atende then
    raise exception 'combinacao invalida: is_ai_managed=true com ia_atende=false faria a IA '
                    'mover o card para esta etapa e se desligar ao chegar'
      using errcode = '22023';
  end if;

  update public.pipeline_stages ps
     set ai_trigger_criteria = nullif(btrim(coalesce(p_criteria, '')), ''),
         is_ai_managed       = p_is_ai_managed,
         ia_atende           = p_ia_atende
   where ps.id = p_stage_id;

  insert into public.platform_admin_access_log (admin_user_id, tenant_id, action, target)
  values (v_admin, v_tenant_id, 'update_stage_ai_criteria', p_stage_id::text);

  return json_build_object(
    'stage_id',      p_stage_id,
    'tenant_id',     v_tenant_id,
    'is_ai_managed', p_is_ai_managed,
    'ia_atende',     p_ia_atende,
    'has_criteria',  nullif(btrim(coalesce(p_criteria, '')), '') is not null
  );
end;
$$;

comment on function public.update_stage_ai_criteria(uuid, text, boolean, boolean) is
  'UNICO caminho para gravar ai_trigger_criteria, is_ai_managed e ia_atende. Exige '
  'is_platform_admin(); o tenant sai do p_stage_id. is_ai_managed = "a IA pode mover o card '
  'para ca"; ia_atende = "a IA atende enquanto o deal esta aqui" — perguntas diferentes. '
  'Recusa is_ai_managed=true sem criterio, e recusa is_ai_managed=true com ia_atende=false '
  '(a IA moveria o card e se desligaria ao chegar). Grava log. '
  'Erros: 42501, 22004, 22023, P0002.';

revoke all on function public.update_stage_ai_criteria(uuid, text, boolean, boolean) from public;
grant execute on function public.update_stage_ai_criteria(uuid, text, boolean, boolean) to authenticated;


-- `get_tenant_ai_config` passa a devolver `ia_atende` em cada etapa. Unica
-- mudanca em relacao a versao de 20260923040000: a chave nova nos dois
-- json_build_object de etapa (o caminho normal e o do tenant sem nina_settings).
create or replace function public.get_tenant_ai_config(p_tenant_id uuid)
returns json
language plpgsql
security definer
set search_path = public
as $$
declare
  v_admin uuid := auth.uid();
  v_out   json;
begin
  if not public.is_platform_admin() then
    raise exception 'insufficient_privilege' using errcode = '42501';
  end if;

  if p_tenant_id is null then
    raise exception 'get_tenant_ai_config: p_tenant_id e obrigatorio' using errcode = '22004';
  end if;

  if not exists (select 1 from public.tenants t where t.id = p_tenant_id) then
    raise exception 'tenant % nao encontrado', p_tenant_id using errcode = 'P0002';
  end if;

  insert into public.platform_admin_access_log (admin_user_id, tenant_id, action, target)
  values (v_admin, p_tenant_id, 'get_tenant_ai_config', null);

  select json_build_object(
    'tenant_id',               p_tenant_id,
    'qualification_questions', ns.qualification_questions,
    'sdr_name',                ns.sdr_name,
    'company_name',            ns.company_name,
    'stages', coalesce((
      select json_agg(json_build_object(
               'id',                  ps.id,
               'title',               ps.title,
               'position',            ps.position,
               'is_ai_managed',       ps.is_ai_managed,
               'ia_atende',           ps.ia_atende,
               'ai_trigger_criteria', ps.ai_trigger_criteria
             ) order by ps.position, ps.id)
        from public.pipeline_stages ps
       where ps.tenant_id = p_tenant_id
         and ps.is_active = true
    ), '[]'::json)
  )
    into v_out
    from public.nina_settings ns
   where ns.tenant_id = p_tenant_id;

  if v_out is null then
    select json_build_object(
      'tenant_id',               p_tenant_id,
      'qualification_questions', null,
      'sdr_name',                null,
      'company_name',            null,
      'stages', coalesce((
        select json_agg(json_build_object(
                 'id',                  ps.id,
                 'title',               ps.title,
                 'position',            ps.position,
                 'is_ai_managed',       ps.is_ai_managed,
                 'ia_atende',           ps.ia_atende,
                 'ai_trigger_criteria', ps.ai_trigger_criteria
               ) order by ps.position, ps.id)
          from public.pipeline_stages ps
         where ps.tenant_id = p_tenant_id
           and ps.is_active = true
      ), '[]'::json)
    ) into v_out;
  end if;

  return v_out;
end;
$$;

comment on function public.get_tenant_ai_config(uuid) is
  'Configuracao de IA de UM tenant para a equipe da Wolf. p_tenant_id e SELETOR, nao '
  'credencial: quem autoriza e is_platform_admin(). Devolve tenant_id, '
  'qualification_questions (cru), sdr_name, company_name e stages ativos '
  '[{id,title,position,is_ai_managed,ia_atende,ai_trigger_criteria}]. NENHUMA credencial e '
  'nenhum system_prompt_override. Grava log. '
  'Erros: 42501 insufficient_privilege, 22004 p_tenant_id nulo, P0002 tenant inexistente.';

revoke all on function public.get_tenant_ai_config(uuid) from public;
grant execute on function public.get_tenant_ai_config(uuid) to authenticated;
