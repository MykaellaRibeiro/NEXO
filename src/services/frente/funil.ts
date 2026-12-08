// F154 · Etapas do funil (Configurações › Vendas). Só a rota /configuracoes/funil importa
// este arquivo (F109: não pesa no `api.ts` que todas as rotas baixam). As mesmas exigências
// do bloco "Front novo" do api.ts: marcador literal, try no corpo inteiro, `{ ok }`, filtro
// de tenant, colunas explícitas e log só com o código. Criar, renomear, cor, ordem e apagar
// usam as funções que o `api.ts` já tem, iguais às da origin/main (api.ts:2100-2238).
import { supabase } from '@/integrations/supabase/client';

/** Código do erro do PostgREST, sem o objeto (o log nunca leva o erro cru). */
const codigoDoErro = (e: unknown): string | null =>
  e && typeof e === 'object' && 'code' in e ? String((e as { code?: unknown }).code) : null;

export interface EtapaDaConfiguracao {
  id: string;
  title: string;
  color: string;
  position: number;
  isSystem: boolean;
  /** 'open' | 'won' | 'lost' (D20); Ganho e Perdido pelo tipo, não pelo nome. */
  kind: string | null;
  /** "A IA pode mover para esta etapa". */
  isAiManaged: boolean;
  /** "A IA atende nesta etapa". */
  iaAtende: boolean;
  /** Quando a IA move um negócio para cá (a `analyze-conversation` lê este texto). */
  criterio: string | null;
}

/** As etapas ativas da empresa, em ordem, com o que a IA faz em cada uma. Nunca lança. */
// Front novo · igual a src/components/PipelineSettingsModal.tsx:117-133 (api.fetchPipelineStages + o `ia_atende`, numa leitura só)
export async function lerEtapasDoFunil(tenantId: string): Promise<{ ok: true; etapas: EtapaDaConfiguracao[] } | { ok: false; error: 'unknown' }> {
  try {
    if (!tenantId) return { ok: false, error: 'unknown' };
    const { data, error } = await supabase
      .from('pipeline_stages')
      .select('id, title, color, position, is_system, kind, is_ai_managed, ia_atende, ai_trigger_criteria, tenant_id')
      .eq('tenant_id', tenantId)
      .eq('is_active', true)
      .order('position', { ascending: true });
    if (error) {
      console.error('[API] lerEtapasDoFunil falhou:', { codigo: codigoDoErro(error) });
      return { ok: false, error: 'unknown' };
    }
    const etapas = (data ?? [])
      // Linha de outra empresa nunca entra (a policy já filtra; aqui é a segunda trava).
      .filter((e) => e.tenant_id === tenantId)
      .map((e) => ({
        id: e.id,
        title: e.title,
        color: e.color,
        position: e.position,
        isSystem: e.is_system ?? false,
        kind: e.kind ?? null,
        isAiManaged: e.is_ai_managed ?? false,
        iaAtende: e.ia_atende ?? true,
        criterio: e.ai_trigger_criteria ?? null,
      }));
    return { ok: true, etapas };
  } catch {
    console.error('[API] lerEtapasDoFunil falhou:', { codigo: 'excecao' });
    return { ok: false, error: 'unknown' };
  }
}

/** Quantos negócios estão na etapa (a confirmação de apagar diz o número). Nunca lança. */
// Front novo · envelope de src/components/PipelineSettingsModal.tsx:209-220 (a main lê todos os negócios e conta; aqui o banco conta)
export async function contarNegociosDaEtapa(tenantId: string, stageId: string): Promise<{ ok: true; total: number } | { ok: false; error: 'unknown' }> {
  try {
    if (!tenantId || !stageId) return { ok: false, error: 'unknown' };
    const { count, error } = await supabase.from('deals').select('id', { count: 'exact', head: true }).eq('tenant_id', tenantId).eq('stage_id', stageId);
    if (error) {
      console.error('[API] contarNegociosDaEtapa falhou:', { codigo: codigoDoErro(error) });
      return { ok: false, error: 'unknown' };
    }
    return { ok: true, total: count ?? 0 };
  } catch {
    console.error('[API] contarNegociosDaEtapa falhou:', { codigo: 'excecao' });
    return { ok: false, error: 'unknown' };
  }
}

/** O que a IA faz na etapa: só a equipe Wolf (a RPC confere `is_platform_admin()` e tira o
 *  tenant do próprio `p_stage_id`). Nunca lança; `permissao` quando o banco recusa o papel
 *  (42501), `criterio` quando a combinação não vale (22023 da RPC: IA move sem critério, ou
 *  move sem atender). */
// Front novo · envelope de src/components/PipelineSettingsModal.tsx:176-184
export async function gravarIaDaEtapa(
  stageId: string,
  ia: { isAiManaged: boolean; iaAtende: boolean; criterio: string },
): Promise<{ ok: true } | { ok: false; error: 'permissao' | 'criterio' | 'unknown' }> {
  try {
    if (!stageId) return { ok: false, error: 'unknown' };
    const { error } = await supabase.rpc('update_stage_ai_criteria', {
      p_stage_id: stageId,
      p_is_ai_managed: ia.isAiManaged,
      p_ia_atende: ia.isAiManaged ? true : ia.iaAtende,
      p_criteria: ia.criterio.trim(),
    });
    if (error) {
      const codigo = codigoDoErro(error);
      console.error('[API] gravarIaDaEtapa falhou:', { codigo });
      return { ok: false, error: codigo === '42501' ? 'permissao' : codigo === '22023' ? 'criterio' : 'unknown' };
    }
    return { ok: true };
  } catch {
    console.error('[API] gravarIaDaEtapa falhou:', { codigo: 'excecao' });
    return { ok: false, error: 'unknown' };
  }
}
