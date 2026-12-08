// API oficial da Meta na tela (cloud_api): configurar pelas 5 informações e,
// no Atendimento, a janela de 24h e os modelos aprovados. Contratos das Edges
// da sessão B (`whatsapp-cloud-setup`, `whatsapp-templates`) — RASCUNHO de 13/11,
// pendente do OK do tech lead. Módulo sem import de propósito: o teste roda no Deno.

export const JANELA_MS = 24 * 60 * 60 * 1000;
export const AVISO_FORA_DA_JANELA = 'Fora da janela de 24h: só modelo de mensagem aprovado';

/** Fora da janela de 24h da Meta: a última mensagem DO LEAD RECEBIDA PELO
 *  WHATSAPP (fromType 'user' com `whatsappMessageId`) tem mais de 24h, ou não há
 *  nenhuma nas mensagens carregadas. Mensagem do lead que não veio pelo WhatsApp
 *  (formulário, landing) não abre a janela da Meta (Codex R7 item 4). */
export function foraDaJanela(mensagens: { fromType: string; sentAt?: string; whatsappMessageId?: string | null }[], agora: Date): boolean {
  let ultima = -Infinity;
  for (const m of mensagens) {
    if (m.fromType !== 'user' || !m.whatsappMessageId || !m.sentAt) continue;
    const t = Date.parse(m.sentAt);
    if (Number.isFinite(t) && t > ultima) ultima = t;
  }
  return !Number.isFinite(ultima) || agora.getTime() - ultima > JANELA_MS;
}

/** O texto do modelo com {{1}}..{{n}} trocados pelas variáveis (vazia fica como está). */
export function previaDoModelo(texto: string, variaveis: string[]): string {
  return texto.replace(/\{\{(\d+)\}\}/g, (marca, n) => {
    const v = variaveis[Number(n) - 1];
    return v && v.trim() ? v : marca;
  });
}

export type CredenciaisDaApiOficial = { appId: string; appSecret: string; phoneNumberId: string; wabaId: string; accessToken: string };

/** Conferência na tela antes de mandar (a Edge confere de novo, contra a Meta). `null` = pode mandar. */
export function problemaDasCredenciais(c: CredenciaisDaApiOficial): string | null {
  const campos: [keyof CredenciaisDaApiOficial, string][] = [
    ['appId', 'o ID do app'], ['appSecret', 'a chave secreta do app'], ['phoneNumberId', 'o ID do número de telefone'],
    ['wabaId', 'o ID da conta do WhatsApp Business'], ['accessToken', 'o token de acesso'],
  ];
  for (const [campo, nome] of campos) if (!c[campo].trim()) return `Preencha ${nome}.`;
  for (const [campo, nome] of [['appId', 'O ID do app'], ['phoneNumberId', 'O ID do número de telefone'], ['wabaId', 'O ID da conta do WhatsApp Business']] as const) {
    if (!/^\d{5,30}$/.test(c[campo].trim())) return `${nome} tem só números.`;
  }
  return null;
}

// Recusa das Edges da API oficial: a frase sai SÓ do código, por uma lista fixa (auditoria C 14/11,
// 3.1). O `message` do corpo nunca vai para a tela: a resposta do gateway (401/546) ou uma Edge
// futura com texto do servidor não chegam ao usuário. Frases = as das Edges hoje
// (whatsapp-cloud-setup/index.ts `MENSAGENS`, whatsapp-templates/index.ts `MENSAGENS`).
const FRASES_COMUNS: Record<string, string> = {
  forbidden: 'Só o dono ou um admin da conta configura a API oficial.',
  graph_indisponivel: 'A Meta não respondeu agora. Tente de novo em alguns minutos.',
};
const FRASES_CONFIGURAR: Record<string, string> = {
  campos_invalidos: 'Confira os campos: os ids têm só números e o app secret tem 32 caracteres.',
  segredo_errado: 'O App ID ou o App Secret não conferem. Copie os dois de novo do app da Meta (Configurações do app → Básico).',
  token_invalido: 'O token de acesso não é válido. Gere um token novo do usuário de sistema.',
  token_de_outro_app: 'O token de acesso é de outro app da Meta. Gere o token no mesmo app do App ID informado.',
  token_de_usuario: 'Este é um token de usuário: ele vence e cai quando a senha muda. Gere um token de usuário de sistema (Business Manager → Usuários do sistema).',
  token_desconhecido: 'O token não é de usuário de sistema. Gere um token de usuário de sistema (Business Manager → Usuários do sistema).',
  token_expira: 'O token de sistema tem validade. Gere um token de usuário de sistema com validade "Nunca".',
  waba_sem_acesso: 'O token não tem acesso a esta conta do WhatsApp Business (WABA). Dê a permissão ao usuário de sistema e gere o token de novo.',
  numero_nao_encontrado: 'O Phone Number ID não foi encontrado para este token. Confira o número no WhatsApp Manager.',
  numero_de_outra_empresa: 'Este número já está ligado a outra empresa no Nexo.',
  sem_configuracao: 'Esta empresa ainda não tem a configuração inicial. Fale com o suporte.',
  assinatura_recusada: 'A Meta não deixou ligar o Nexo para receber as mensagens desta conta do WhatsApp Business (WABA). Confira se o usuário de sistema pode gerenciar a conta e tente de novo.',
};
const FRASES_MODELOS: Record<string, string> = {
  nao_e_api_oficial: 'Esta empresa não está na API oficial do WhatsApp: modelos de mensagem só existem lá.',
  token_invalido: 'O token da API oficial desta empresa foi recusado pela Meta. Configure de novo em Configurações → WhatsApp.',
};

/** Frase da recusa pelo CÓDIGO (lista fixa); código fora da lista = frase genérica. */
export function mensagemDaApiOficial(codigo: string | null, onde: 'configurar' | 'modelos' = 'configurar'): string {
  const tabela = onde === 'modelos' ? FRASES_MODELOS : FRASES_CONFIGURAR;
  return (codigo && (tabela[codigo] ?? FRASES_COMUNS[codigo])) || 'Não foi possível falar com a API oficial agora. Tente de novo.';
}
