-- ============================================================================
-- meta_lead_pages deixa de guardar credencial — o token da Página é DERIVADO
-- ============================================================================
-- A peça 1 (20260828190000:58) guardou `page_access_token` porque era o desenho
-- conhecido. A sonda de 29/08 (scripts/sondar-page-token.mjs) mediu a
-- alternativa contra a Graph real e ela se sustenta:
--
--   Q1  O PLATFORM_META_ACCESS_TOKEN é type=SYSTEM_USER e NÃO EXPIRA, no app
--       000000000000000, com `leads_retrieval`, `pages_manage_metadata` e
--       `pages_show_list` já no token.
--   Q3  O token DERIVADO de uma Página (`GET /{page-id}?fields=access_token`)
--       também volta NÃO EXPIRA, com os mesmos scopes.
--
-- É a Q3 que autoriza esta migration, e ela precisava ser MEDIDA. Token de
-- Página herda a validade de quem o derivou: derivado de token de usuário
-- (~60 dias), venceria junto — e aí guardar ou derivar teriam o MESMO
-- vencimento, a rotação só mudaria de lugar e esta coluna continuaria valendo.
-- Com base de System User, não há vencimento a rotacionar em nenhum dos dois
-- lados, e aí a pergunta vira só "guardar credencial ou não guardar" — que tem
-- uma resposta só.
--
-- O QUE ISTO NÃO ELIMINA: derivar não é infalível, é apenas não-vencível. O
-- acesso ainda some quando o cliente tira a Página da BM, quando o papel do
-- System User muda ou quando a Meta revoga. O que muda é a NATUREZA da falha —
-- de "o token que guardamos venceu" para "não temos acesso a esta Página" — e é
-- por isso que o `outcome` do log é renomeado no fim deste arquivo em vez de
-- simplesmente removido.
--
-- CUSTO ACEITO: uma chamada Graph a mais por evento de leadgen, dentro do
-- caminho do lead. Guardar com TTL para economizá-la seria voltar a guardar
-- credencial e perder o ganho inteiro. Se deriva, deriva sempre.
--
-- DADO PERDIDO: nenhum. `SELECT count(*) FROM meta_lead_pages` no banco de
-- construção em 29/08 = 0 linhas, e nenhuma Edge Function lê a coluna (a peça 2
-- ainda não existe). O DROP não destrói token de ninguém — o que não seria
-- verdade se rodasse depois do primeiro vínculo real, porque token apagado não
-- volta do banco.
--
-- MIGRATION NOVA, não edição da 20260828190000: aquela já foi aplicada.
-- ============================================================================

ALTER TABLE public.meta_lead_pages
  DROP COLUMN IF EXISTS page_access_token;

-- ----------------------------------------------------------------------------
-- RLS SEM POLICY E O REVOKE FICAM — o motivo é que muda
-- ----------------------------------------------------------------------------
-- Não há nada a reexecutar aqui: `ENABLE ROW LEVEL SECURITY` e o
-- `REVOKE ALL ... FROM authenticated` de 20260828190000:77-81 continuam
-- valendo. O que este bloco registra é que a proteção NÃO foi afrouxada junto
-- com a saída do token, e por quê.
--
-- Sem `page_access_token` esta tabela deixa de ser cofre. Ela continua sendo o
-- mapa "Página -> cliente", que também não é dado de front: uma policy de
-- leitura por `authenticated` entregaria a um cliente o `page_id` do outro, e é
-- ESTA coluna que resolve de quem é o lead. A justificativa passa de segredo
-- para isolamento; a regra é a mesma. Afrouxar é uma linha de escrever e uma
-- investigação de descobrir.

COMMENT ON TABLE public.meta_lead_pages IS
  'Vínculo Página do Meta -> tenant para Lead Ads (B10b). NÃO guarda credencial: o token da Página é derivado em tempo de execução a partir do token de plataforma (System User), medido em 29/08 — ver 20260829140000. RLS ligada e NENHUMA policy, com REVOKE de authenticated: o motivo agora é isolamento entre clientes, não segredo. Escrita só por service_role.';

COMMENT ON COLUMN public.meta_lead_pages.page_id IS
  'Id numérico da Página no Meta. UNIQUE GLOBAL, não por tenant: é esta coluna que resolve de qual cliente é o lead, e a mesma Página em dois tenants faria o lead cair no funil errado sem erro nenhum. Vincular passa a ser só (tenant_id, page_id) — sem token em mãos no INSERT, o vínculo pode ser feito antes de o acesso à Página existir. Quem confirma o acesso é a peça 3: `subscribed_at` NULL = vinculada e não inscrita.';

-- ----------------------------------------------------------------------------
-- O vocabulário do log acompanha: `page_token_invalid` vira `page_token_indisponivel`
-- ----------------------------------------------------------------------------
-- O nome antigo descreve um mundo que não existe mais: não há token guardado
-- para vencer. O desfecho que sobra é "não consegui obter token para esta
-- Página" — Página não compartilhada com a BM, papel do System User removido,
-- revogação. `indisponivel` diz isso; `invalid` mandaria o suporte procurar um
-- token vencido que não existe.
--
-- Continua SEM CHECK, pelo mesmo motivo de 20260828190000:119-122: a peça 2
-- ainda vai medir o payload real da Meta, e fechar vocabulário antes de medir é
-- adivinhar. Por isso esta mudança é de COMMENT, não de constraint — e nenhuma
-- linha precisa ser reescrita, porque a tabela está vazia.

COMMENT ON COLUMN public.meta_leadgen_webhook_log.outcome IS
  'received | processed | duplicate | orphan_page | invalid_signature | no_phone | lead_fetch_failed | page_token_indisponivel. Sem CHECK até a peça 2 medir o payload real da Meta — fechar o vocabulário antes de medir é adivinhar. `page_token_indisponivel` substituiu `page_token_invalid` em 29/08, quando o token deixou de ser guardado: a falha possível passou a ser falta de acesso à Página, não token vencido.';