// F95 (13/11, decisão da tech lead): funções da tela Dashboard (/) que o front escreve ficam aqui,
// importadas só pela rota dela. Mesmas regras do bloco "Front novo": marcador literal acima de
// cada export, corpo inteiro no try, { ok }, filtro de tenant, log só com o código. Os ajudantes
// comuns (codigoDoErro, erroSimples) ficam no api.ts.
import { getActiveTenantId } from '@/lib/activeTenant';
import { api, codigoDoErro, erroSimples, type ErroSimples, type MaisVendido } from '@/services/api';

// --- Front novo · DASHBOARD ---

/** Até quantos produtos o quadro lê: os 5 primeiros e "Ver mais" até 20
 *  (MaisVendidosCard.tsx:23-24 da origin/main). */
export const LIMITE_DOS_MAIS_VENDIDOS = 20;

/** Front novo · envelope de fetchMaisVendidos (api.ts:3416) da origin/main (aqui, api.ts:3416),
 *  que lança. `report_mais_vendidos` da empresa aberta: produtos de negócio ganho com `won_at`
 *  entre `de` e `ate`, datas locais da empresa, inclusivas; nulas = todo o período. A janela é
 *  calculada no banco, no fuso da empresa. Nunca lança. */
export async function lerMaisVendidos(
  de: string | null,
  ate: string | null,
): Promise<{ ok: true; lista: MaisVendido[] } | { ok: false; error: ErroSimples }> {
  try {
    const tenantId = getActiveTenantId();
    if (!tenantId) return { ok: false, error: 'unknown' };
    const lista = await api.fetchMaisVendidos(tenantId, de && ate ? { first: de, last: ate } : null, LIMITE_DOS_MAIS_VENDIDOS);
    return { ok: true, lista };
  } catch (e) {
    console.error('[API] lerMaisVendidos falhou:', { code: codigoDoErro(e) });
    return { ok: false, error: erroSimples(e) };
  }
}
