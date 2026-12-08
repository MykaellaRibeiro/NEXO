import type { PostgrestError } from '@supabase/supabase-js';
import { codigoDoErro } from '@/lib/codigoDoErro';

/**
 * Contrato único da escrita que FALHA ALTO quando não grava nada.
 *
 * Sem `.select()`, um UPDATE do supabase-js devolve `{ error: null }` mesmo
 * tendo casado ZERO linhas — RLS filtrou tudo, o `id` não existe, ou a linha
 * é de outro tenant. A tela mostra "salvo" sem ter salvo. Com
 * `.select(...).single()`, zero linhas vira erro PGRST116; este helper o
 * traduz para uma mensagem que diz o que não foi gravado, e devolve a linha
 * gravada para quem precisar dela.
 *
 * USE SÓ em escrita que mira UMA linha por `id` + `tenant_id`. Onde zero
 * linhas é resposta legítima — filtro em lote, reparent de conjunto vazio —
 * não use: seria falha falsa.
 *
 * MORA AQUI, e não em `services/api.ts`, porque as TELAS também escrevem
 * direto no supabase sem passar pelo `api.ts` — foi exatamente por isso que a
 * varredura de `.select()` do `api.ts` não viu as 7 mutações de
 * `ApiSettings`, `TeamSettings`, `AgentSettings` e `CreateDealModal`. Componente
 * importar `api.ts` inteiro para pegar um helper de quatro linhas seria arrastar
 * o módulo de dados todo para dentro da tela. `api.ts` importa daqui: a
 * implementação continua ÚNICA.
 */
/** Falha de escrita que o PRÓPRIO assertWrote descreve (frase nossa, sem dado do
 *  servidor): a tela pode mostrá-la (fraseParaUsuario). Qualquer outro erro sobe cru
 *  e a tela mostra frase fixa. */
export class NadaGravado extends Error {
  constructor(mensagem: string) {
    super(mensagem);
    this.name = 'NadaGravado';
  }
}

export function assertWrote<T>(
  data: T | null,
  error: PostgrestError | null,
  alvo: string,
  msgLog: string,
): T {
  if (error) {
    console.error(msgLog, codigoDoErro(error));
    if (error.code === 'PGRST116') {
      throw new NadaGravado(`Nenhuma linha foi atualizada: ${alvo} não existe neste workspace ou a permissão bloqueou a escrita.`);
    }
    throw error;
  }
  if (!data) {
    throw new NadaGravado(`Nada foi gravado: o banco não devolveu ${alvo}.`);
  }
  return data;
}
