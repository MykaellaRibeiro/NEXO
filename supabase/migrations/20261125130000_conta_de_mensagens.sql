set lock_timeout = '3s';

-- e105 (25/11): conta de mensagens da Meta que FATURA o envio pela API oficial.
--
-- A Cliente B (id-16) tinha uma só conta de mensagens no número, paga pela linha de
-- crédito do ManyChat, e a Meta recusava todo envio nosso com (#10) "Application does not have
-- permission". Foi criada uma segunda conta de mensagens, paga pela loja, no mesmo número; o
-- envio passa quando o corpo do POST /{phone_number_id}/messages leva `messaging_account_id`
-- (provado no Graph Explorer). O ManyChat segue no mesmo número, na conta dele.
--
-- Coluna NOVA e nula, separada de `whatsapp_business_account_id`: aquela é a WABA e continua
-- sendo lida como WABA (modelos aprovados em whatsapp-sender/modelo.ts e whatsapp-templates; a
-- configuração da API oficial em whatsapp-cloud-setup grava e confere por ela). Nula = o corpo do
-- envio fica igual ao de antes (o provider só manda o campo quando ela está preenchida).
--
-- nina_settings usa grants por coluna: esta recebe os mesmos da `whatsapp_business_account_id`
-- (não é segredo): SELECT e UPDATE para authenticated (a RLS da tabela segue valendo); service_role
-- já tem tudo na tabela; anon nada novo.

alter table public.nina_settings
  add column whatsapp_messaging_account_id text;

comment on column public.nina_settings.whatsapp_messaging_account_id is
  'e105: conta de mensagens da Meta que fatura o envio pela API oficial (messaging_account_id no corpo do POST /messages). Nula = o envio nao manda o campo. Nao e a WABA (whatsapp_business_account_id).';

grant select (whatsapp_messaging_account_id), update (whatsapp_messaging_account_id) on public.nina_settings to authenticated;
