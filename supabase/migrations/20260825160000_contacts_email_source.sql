-- ============================================================================
-- contacts: `source` entra; `email` JA EXISTIA e so ganha COMMENT
-- ============================================================================
-- ATENCAO, PORQUE O PEDIDO E A REALIDADE DIVERGEM EM UM PONTO:
-- `contacts.email text` **existe desde o schema original** (20251126124558:51) e
-- esta no banco vivo hoje. Nao ha o que criar. `ADD COLUMN IF NOT EXISTS email`
-- seria no-op silencioso — passaria, e deixaria esta migration parecendo que a
-- coluna nasceu aqui, o que faria o proximo a ler o historico procurar no lugar
-- errado. Entao o `ADD COLUMN` de `email` NAO esta neste arquivo, de proposito;
-- o que ele ganha e o `COMMENT` pedido.
--
-- Quem cria coluna aqui e so `source`.
--
-- O CHECK: `IN (...) OR source IS NULL` e o que foi pedido, e fica escrito
-- assim. Vale registrar que o `OR source IS NULL` e redundante — em CHECK,
-- `NULL IN (...)` avalia UNKNOWN e UNKNOWN nao viola constraint, entao NULL
-- passaria mesmo sem essa metade. Mantido porque torna a intencao explicita para
-- quem le a definicao da tabela: NULL e valor legitimo, nao esquecimento.
--
-- 'indicacao' sem cedilha, exatamente como pedido: e valor de dominio, nao texto
-- de tela, e valor de dominio com acento sempre volta como bug de comparacao
-- ('indicação' <> 'indicacao'). Quem exibe traduz.
--
-- Constraint com nome proprio e guarda de existencia: `ADD CONSTRAINT` nao aceita
-- `IF NOT EXISTS`, e sem a guarda um replay da cadeia aborta com 42710.
-- ============================================================================

ALTER TABLE public.contacts
  ADD COLUMN IF NOT EXISTS source text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'contacts_source_check'
       AND conrelid = 'public.contacts'::regclass
  ) THEN
    ALTER TABLE public.contacts
      ADD CONSTRAINT contacts_source_check
      CHECK (source IN ('instagram', 'facebook', 'google', 'indicacao', 'csv') OR source IS NULL);
  END IF;
END $$;

COMMENT ON COLUMN public.contacts.email IS
  'E-mail do lead. Coluna do schema original (20251126124558:51), NAO criada nesta migration. NULL = ninguem informou: contato criado por webhook de WhatsApp nasce sem e-mail, porque o canal nao carrega esse dado. Sem UNIQUE e sem validacao de formato — dois contatos podem ter o mesmo e-mail.';

COMMENT ON COLUMN public.contacts.source IS
  'Canal de origem do lead, restrito por contacts_source_check a: instagram, facebook, google, indicacao, csv. NULL = origem desconhecida, e e o estado de toda a base de hoje (nenhum caminho de criacao preenche este campo ainda). Valores sem acento de proposito — sao dominio, nao texto de tela. Ampliar a lista exige nova migration, e isso e intencional: origem nova e decisao, nao digitacao livre.';