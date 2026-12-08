// Tentativa IMEDIATA quando o envio falha por DNS/rede ate o provedor.
//
// POR QUE (27/10/2026): as Edge Functions as vezes nao resolvem o DNS de
// `evolution.example.com` ("dns error: failed to lookup address
// information"), embora o dominio resolva e responda 200 de fora. Sem isto o
// item voltava para a fila e so era retentado quando algo invocasse o sender
// de novo — em 7 dias, 10 de 50 envios do id-22 falharam assim e 3 viraram
// failed definitivo. Duas novas tentativas, com 2 s e 5 s de espera, antes de
// devolver o item a fila.
//
// SO para falha de rede. Erro que o provedor RESPONDEU (401, "instancia nao
// existe", 4xx/5xx com corpo) nao muda em segundos: repetir so atrasaria a
// fila e gastaria a chamada.

export const ESPERAS_REDE_MS = [2000, 5000];

export function ehFalhaDeRede(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /error sending request|dns error|failed to lookup address|connection (refused|reset)|client error \(Connect\)/i.test(msg);
}

export async function comRetentativaDeRede<T>(
  enviar: () => Promise<T>,
  esperar: (ms: number) => Promise<void> = (ms) => new Promise((ok) => setTimeout(ok, ms)),
): Promise<T> {
  for (let tentativa = 0; ; tentativa++) {
    try {
      return await enviar();
    } catch (e) {
      if (tentativa >= ESPERAS_REDE_MS.length || !ehFalhaDeRede(e)) throw e;
      console.warn(`[Sender] falha de rede no provedor; nova tentativa em ${ESPERAS_REDE_MS[tentativa]}ms`);
      await esperar(ESPERAS_REDE_MS[tentativa]);
    }
  }
}
