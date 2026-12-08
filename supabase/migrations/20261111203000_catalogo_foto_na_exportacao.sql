-- ============================================================================
-- Catálogo: coluna `foto` na planilha modelo (decisão do tech lead, 11/11)
-- ============================================================================
-- A planilha modelo ganha a 7ª coluna, `foto` (obrigatória no cabeçalho), que a
-- catalog-sync grava em products.image_url (https, até 2.048 caracteres; foto
-- inválida → o produto entra sem foto e o `test` avisa). O apply_catalog_sync
-- grava image_url de todo item: uma planilha exportada SEM a foto apagaria as
-- 4.908 fotos dos migrados na primeira sincronização. Por isso a exportação
-- passa a levar a foto. products, apply_catalog_sync e o resto não mudam.
--
-- NÃO É ADITIVA: SUBSTITUI export_catalog_csv(uuid).
-- Definição anterior (backup) = 20261111120500_catalogo_csv_e_exportacao.sql:194-227,
-- conferida no banco antes desta: md5(prosrc) e9d51f5a33940b3e968b822f76f9e8e7
-- igual ao arquivo; STABLE, SECURITY DEFINER, grants authenticated, postgres,
-- service_role (anon sem). Voltar = reaplicar aquele bloco.
-- Mudança: o cabeçalho ganha "foto" no fim e cada linha ganha image_url (vazio
-- = sem foto), entre aspas como os outros campos. Mesma assinatura, papel,
-- mensagem de erro, ordem e grants.
-- ============================================================================

create or replace function public.export_catalog_csv(p_tenant_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_csv text;
begin
  if not public.has_tenant_role(p_tenant_id, array['owner', 'admin']::tenant_role[]) then
    raise exception using errcode = 'P0001', message = 'forbidden',
      detail = 'Só o dono ou um admin da conta exporta o catálogo.';
  end if;

  select '"codigo","nome","preco","categoria","descricao","ativo","foto"'
         || coalesce(E'\n' || string_agg(
              '"' || replace(p.external_id, '"', '""') || '",'
              || '"' || replace(p.name, '"', '""') || '",'
              || '"' || coalesce(replace(p.price::text, '.', ','), '') || '",'
              || '"' || replace(coalesce(p.category, ''), '"', '""') || '",'
              || '"' || replace(coalesce(p.description, ''), '"', '""') || '",'
              || case when p.active then '"sim"' else '"nao"' end || ','
              || '"' || replace(coalesce(p.image_url, ''), '"', '""') || '"',
              E'\n' order by p.name, p.external_id), '')
    into v_csv
    from public.products p
   where p.tenant_id = p_tenant_id;

  return v_csv;
end;
$$;

revoke all on function public.export_catalog_csv(uuid) from public, anon;
grant execute on function public.export_catalog_csv(uuid) to authenticated, service_role;
