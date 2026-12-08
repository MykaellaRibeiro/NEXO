// F143 · o estado de cada item do hub de Configurações e o que é pendência ("Falta configurar").
// Arquivo puro: o teste em tests/unit importa direto.

export interface EstadoDoItem {
  texto: string;
  /** Falta configurar: o item aparece com o token de aviso e entra na faixa do topo. */
  pendente: boolean;
}

const ok = (texto: string): EstadoDoItem => ({ texto, pendente: false });
const falta = (texto: string): EstadoDoItem => ({ texto, pendente: true });
const contar = (n: number, um: string, varios: string, nenhum: string) => (n === 0 ? nenhum : n === 1 ? `1 ${um}` : `${n} ${varios}`);
const linhas = (t: string) => t.split('\n').filter((l) => l.trim() !== '').length;

/** Identidade: o nome da IA e o da empresa; faltando um dos dois (obrigatórios), pendência. */
export const estadoDaIdentidade = (aiName: string, companyName: string): EstadoDoItem =>
  aiName.trim() === '' || companyName.trim() === '' ? falta('Falta preencher') : ok(`${aiName.trim()} · ${companyName.trim()}`);

/** Como ela vende: o que vende e por que escolher (obrigatórios); senão, pendência. */
export const estadoDoComoVende = (products: string, differentials: string): EstadoDoItem =>
  products.trim() === '' || differentials.trim() === '' ? falta('Falta preencher') : ok(contar(linhas(products), 'produto', 'produtos', ''));

export const estadoDasPerguntas = (n: number): EstadoDoItem => (n === 0 ? falta('Nenhuma pergunta') : ok(contar(n, 'pergunta', 'perguntas', '')));

/** Mensagens automáticas: nenhuma das duas definida é pendência. */
export const estadoDasMensagens = (definidas: number, total = 2): EstadoDoItem => (definidas === 0 ? falta(`0 de ${total} definidas`) : ok(`${definidas} de ${total} definidas`));

/** O WhatsApp pelo `whatsapp_connection_status` (a leitura do onboarding, como a main). F156: o
 *  onboarding conclui sem ele, então desconectado é a pendência "WhatsApp não conectado"; conectado
 *  com a IA desligada (`is_active` false; nunca ligada ou pausada) é a pendência "IA desligada", até
 *  ligar (em Configurações → WhatsApp). Estado da IA desconhecido (null/undefined): só a conexão. */
export const estadoDoWhatsapp = (status: 'connected' | 'connecting' | 'disconnected', iaAtiva?: boolean | null): EstadoDoItem =>
  status === 'connected'
    ? iaAtiva === false
      ? falta('IA desligada')
      : ok('Conectado')
    : status === 'connecting'
      ? ok('Conectando')
      : falta('WhatsApp não conectado');

/** "Falta configurar 1 coisa" / "Falta configurar N coisas". */
export const textoDaFaixa = (n: number): string => `Falta configurar ${n} ${n === 1 ? 'coisa' : 'coisas'}`;
