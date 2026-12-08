// Uma leitura por dado e por empresa (lentidão no celular, causa 4,
// docs/provas/LENTIDAO-CELULAR.md): o boot lia `nina_settings_public` 2 a 3
// vezes, uma por componente. Módulo sem import de propósito: o teste roda no Deno.
//
// - Chave = empresa + nome do dado: resposta de uma empresa nunca serve a outra.
// - Pedidos ao mesmo tempo dividem a mesma ida ao banco.
// - Vale por VALIDADE_MS; erro não fica guardado (o próximo pedido lê de novo).
// - `esquecerLeituras()` limpa tudo: na troca de empresa (activeTenant.ts) e
//   depois de gravar algo que uma leitura guardada mostra.
export const VALIDADE_MS = 60_000;

type Entrada = { quando: number; valor: Promise<unknown> };
const entradas = new Map<string, Entrada>();

export function lerPorEmpresa<T>(chave: string, tenantId: string, ler: () => Promise<T>, agora: number = Date.now()): Promise<T> {
  const k = `${tenantId}:${chave}`;
  const guardada = entradas.get(k);
  if (guardada && agora - guardada.quando < VALIDADE_MS) return guardada.valor as Promise<T>;
  const valor = ler();
  entradas.set(k, { quando: agora, valor });
  valor.catch(() => { if (entradas.get(k)?.valor === valor) entradas.delete(k); });
  return valor;
}

export function esquecerLeituras(): void {
  entradas.clear();
}
