// Comparacao de assinatura em TEMPO CONSTANTE (e67). `a !== b` para no primeiro caractere
// diferente: o tempo de resposta diz quantos caracteres do HMAC ja estao certos e, com
// tentativas suficientes, permite montar a assinatura de um corpo forjado. Aqui o laco
// percorre sempre o maior comprimento e junta as diferencas com OU; o resultado so e
// lido no fim. Comprimento diferente da false (a assinatura hex do SHA-256 tem 64).
export function iguaisEmTempoConstante(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diferenca = ea.length ^ eb.length;
  const n = Math.max(ea.length, eb.length);
  for (let i = 0; i < n; i++) diferenca |= (ea[i] ?? 0) ^ (eb[i] ?? 0);
  return diferenca === 0;
}
