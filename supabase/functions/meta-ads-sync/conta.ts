// W06 · id de conta de anúncio do Meta na forma normalizada `act_<números>` (a mesma
// das RPCs `connect_meta_ad_account`/`disconnect_meta_ad_account` e da coluna
// `tenant_ad_accounts.ad_account_id`). Fora do formato -> null.
export function normalizarConta(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  if (!/^(act_)?[0-9]{5,20}$/.test(s)) return null;
  return s.startsWith('act_') ? s : `act_${s}`;
}
