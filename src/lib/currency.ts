/** Formatador único de moeda (BRL) usado por Pipeline, Dashboard e Marketing.
 *  Só formata — não arredonda de propósito nem muda cálculo algum. */
// F127 · Um formatador por número de casas, criado na primeira vez: criar um a cada card do
// Pipeline custava ~14 ms por carga na mesa (o Lighthouse põe a CPU 4× mais lenta).
const FORMATADORES = new Map<number, Intl.NumberFormat>();

export const formatBRL = (value: number, decimals = 2): string => {
  let f = FORMATADORES.get(decimals);
  if (!f)
    FORMATADORES.set(
      decimals,
      (f = new Intl.NumberFormat('pt-BR', {
        style: 'currency',
        currency: 'BRL',
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      })),
    );
  return f.format(value);
};
