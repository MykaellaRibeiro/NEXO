-- ============================================================================
-- Passo B17 (peça 1) — whitelist de conta de anúncio por tenant
-- ============================================================================
-- ACHADO QUE ORIGINA ESTA TABELA (teste real de 26/08)
-- `meta-list-adaccounts` chama `/me/adaccounts` com o token de PLATAFORMA
-- (meta-list-adaccounts/index.ts:154,167) e devolve ao front TODA conta que esse
-- token enxerga (:208-231). O gate de papel (:119-135) decide SE a function
-- responde, não O QUE ela responde — então owner/admin de qualquer tenant recebia
-- a carteira inteira de clientes da agência: id, nome, status e moeda de cada um.
-- Não havia estrutura nenhuma ligando conta de anúncio a tenant: o único vínculo
-- era `nina_settings.meta_ad_account_id`, a conta que o próprio admin escolheu, e
-- nada validava que ela fosse dele. Esta tabela é esse vínculo que faltava.
--
-- QUEM ESCREVE: a Wolf, via SQL Editor com service_role. NENHUMA policy de
-- INSERT/UPDATE/DELETE para `authenticated`, de propósito — mesmo desenho de
-- meta_campaigns/meta_ads (20260824180000:84-86). Se o cliente pudesse inserir a
-- própria linha, a whitelist não seria whitelist: bastaria ele se autorizar a
-- conta do vizinho. Vincular conta a cliente é ato comercial, não de produto.
--
-- CONVENÇÃO DO ID — COM o prefixo `act_`, e o CHECK garante isso
-- É a forma que já circula em todo o sistema: `meta_campaigns.ad_account_id` e
-- `meta_ads.ad_account_id` nasceram com ela (20260824200000:32,37), a Graph API
-- devolve `id` assim em `/me/adaccounts`, e a sync monta a URL assim
-- (meta-ads-sync/index.ts:287). Guardar igual é o que permite às peças 2 e 3
-- compararem direto, sem função de normalização no meio — camada a menos onde
-- um lado pode divergir do outro sem ninguém notar.
-- A exceção conhecida: `nina_settings.meta_ad_account_id` é preenchida à mão e
-- aceita os dois formatos; quem lê ELA (a sync, :287) já normaliza antes de usar,
-- e é o valor normalizado que deve ser confrontado com esta tabela.
-- O CHECK existe para o erro aparecer no INSERT do SQL Editor, alto e na hora,
-- em vez de virar linha que nunca casa com nada e uma tela vazia inexplicável.
--
-- Sem coluna `user_id`: é vestígio do modelo anterior de dono (11 tabelas o
-- carregam) e tabela nova não herda vestígio. O eixo é tenant_id, só.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.tenant_ad_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES public.tenants(id) ON DELETE CASCADE,
  ad_account_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, ad_account_id),
  CONSTRAINT tenant_ad_accounts_ad_account_id_format
    CHECK (ad_account_id ~ '^act_[0-9]+$')
);

-- A UNIQUE composta começa em tenant_id e já serve de índice para a leitura das
-- peças 2 e 3 (filtro por tenant) — não há índice extra a criar.

-- ----------------------------------------------------------------------------
-- RLS + privilégios
-- ----------------------------------------------------------------------------
-- SELECT para MEMBRO, não só para owner/admin: a peça 2 filtra a lista no
-- servidor com service_role, e esta policy é para o dia em que o front precisar
-- mostrar ao usuário quais contas são dele. Ler a própria whitelist não entrega
-- nada de terceiro — o que vazava era justamente a lista de FORA dela.
ALTER TABLE public.tenant_ad_accounts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Members read tenant ad accounts" ON public.tenant_ad_accounts;
CREATE POLICY "Members read tenant ad accounts" ON public.tenant_ad_accounts
  FOR SELECT TO authenticated
  USING (public.is_tenant_member(tenant_id));

-- O ALTER DEFAULT PRIVILEGES de 20260819170000 dá ALL a authenticated e
-- service_role em toda tabela nova. O par abaixo torna o estado intencional em
-- vez de herdado: o REVOKE tira as escritas que o default deu (já negadas pela
-- ausência de policy — camada dupla, não redundância inútil).
GRANT SELECT ON public.tenant_ad_accounts TO authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.tenant_ad_accounts FROM authenticated;
GRANT ALL ON public.tenant_ad_accounts TO service_role;

COMMENT ON TABLE public.tenant_ad_accounts IS
  'Contas de anúncio da Meta que ESTE tenant pode ver e sincronizar. Escrita só pela Wolf via SQL Editor (service_role); authenticated tem SELECT e nada mais. Recorta a lista de meta-list-adaccounts e valida a conta em meta-ads-sync quando o token em uso é o de plataforma.';
COMMENT ON COLUMN public.tenant_ad_accounts.ad_account_id IS
  'Id da conta no formato act_<numero> — COM prefixo, igual a meta_campaigns.ad_account_id e à resposta da Graph API. O CHECK recusa o formato sem prefixo para o erro aparecer no INSERT, não numa comparação que nunca casa.';
