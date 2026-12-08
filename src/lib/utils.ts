import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

// Os tamanhos de texto do DESIGN §3 (tailwind.config.ts, fontSize) são nomes
// que o twMerge não conhece: sem isto ele os lê como cor e `text-body text-text`
// vira só `text-text`, perdendo o tamanho. O mesmo vale para as alturas do §4:
// sem o registro, `h-botao` e `h-campo` ficam os dois e a ordem do CSS decide.
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [{ text: ["hero", "display", "onboarding", "title", "h1", "h2", "body", "body-strong", "small", "label"] }],
      h: [{ h: ["row", "control", "control-sm", "botao", "campo", "touch", "toggle"] }],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Formata telefone para leitura. Trata o formato que vem do WhatsApp
 * (55 + DDD + número, docs/03-FLUXO.md §4: "+55 81 9XXXX-XXXX") e o mesmo número
 * sem o código do país.
 * Não casou com nenhum dos dois? Devolve como está — sem inventar dígito.
 */
export function formatPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  const withCountry = digits.match(/^55(\d{2})(\d{4,5})(\d{4})$/);
  if (withCountry) return `+55 ${withCountry[1]} ${withCountry[2]}-${withCountry[3]}`;
  const local = digits.match(/^(\d{2})(\d{4,5})(\d{4})$/);
  if (local) return `(${local[1]}) ${local[2]}-${local[3]}`;
  return raw;
}