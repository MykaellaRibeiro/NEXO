-- ============================================================================
-- Passo B4d — meta_access_token deixa de ser a fonte e vira OVERRIDE
-- ============================================================================
-- SÓ O COMMENT. Nenhum DDL: a coluna já existe desde 20260824150000:20, o tipo
-- não muda, nada é criado nem removido. O que muda é o SIGNIFICADO dela, e o
-- significado de uma coluna mora no COMMENT — sem isto, o próximo a abrir o
-- banco lê o texto antigo ("preenchido por SQL Editor") e volta a preencher.
--
-- POR QUÊ: o token da Meta é de AGÊNCIA — o mesmo token abre as contas de todos
-- os clientes. E a coluna viaja no `select('*')` de quatro telas do front
-- (a ressalva medida ao pé de 20260824150000), então ela chegava ao navegador
-- de qualquer owner/admin do tenant. Isso é vazamento cross-tenant real.
--
-- A CORREÇÃO É NO CÓDIGO, não aqui: `meta-ads-sync/index.ts:264-277` agora
-- resolve `settings.meta_access_token?.trim() || PLATFORM_META_ACCESS_TOKEN`.
-- Mesma forma da ElevenLabs no nina-orchestrator:291-299 (override do tenant se
-- houver, senão a chave da plataforma); lá o seletor é a flag
-- `elevenlabs_use_platform_account`, aqui é a presença da coluna — que não
-- exige coluna nova. Nenhum dos dois presente continua sendo 400
-- `meta_token_missing`, exatamente como antes.
--
-- `meta_ad_account_id` NÃO muda: continua por tenant sempre, porque cada cliente
-- aponta para a conta dele independentemente de qual token abre essa conta.
-- ============================================================================

COMMENT ON COLUMN public.nina_settings.meta_access_token IS
  'Override por tenant — preenchido SÓ quando o cliente tem Business Manager própria (fora do padrão de agência). Ausente = usa o secret PLATFORM_META_ACCESS_TOKEN. Nunca exposto ao front (fora de nina_settings_public).';