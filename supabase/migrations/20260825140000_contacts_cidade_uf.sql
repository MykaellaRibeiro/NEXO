-- ============================================================================
-- contacts ganha cidade e UF
-- ============================================================================
-- Nao existia nada de localizacao em `contacts` nem em `deals` — nenhuma coluna
-- de cidade, estado, endereco ou CEP em migration nenhuma da cadeia. O que havia
-- era `client_memory` (jsonb livre) e `notes` (texto), e nenhum dos dois e campo
-- estruturado: nao filtra, nao agrupa e nao aparece em relatorio.
--
-- As duas entram em `contacts` e nao em `deals` porque cidade e do LEAD, nao da
-- negociacao: o mesmo contato pode ter varios deals ao longo do tempo, e
-- duplicar a localizacao em cada um seria criar duas verdades sobre a mesma
-- pessoa. `deals` fica intocada.
--
-- NULL nas duas, e de proposito: a base de hoje foi toda criada por webhook de
-- WhatsApp (`zapi-webhook`/`whatsapp-webhook`), que nao tem essa informacao.
-- Exigir valor quebraria a criacao automatica de contato — e NULL aqui significa
-- "ninguem informou ainda", que e a verdade.
--
-- SEM CHECK DE UF VALIDA, por decisao. O custo fica registrado: nada impede
-- 'pe', 'Pernambuco' ou 'XX' de entrarem na mesma coluna, e no dia em que
-- alguem agrupar por estado essas variantes contam como estados diferentes.
-- Normalizar na escrita (front) ou uma constraint depois sao os dois caminhos;
-- nenhum dos dois e este passo.
-- ============================================================================

ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS city text;
ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS state text;

COMMENT ON COLUMN public.contacts.city IS
  'Cidade do lead, texto livre como informado por quem cadastrou. NULL = ninguem informou (contato criado por webhook de WhatsApp nasce assim). Fica em contacts e nao em deals porque a localizacao e da pessoa, nao da negociacao.';

COMMENT ON COLUMN public.contacts.state IS
  'UF do lead, sigla de duas letras (ex: PE). NULL = ninguem informou. SEM CHECK de UF valida por decisao: o banco aceita qualquer texto, entao pe/Pernambuco/XX convivem e contam como estados diferentes em qualquer agrupamento — normalizar e responsabilidade de quem escreve.';