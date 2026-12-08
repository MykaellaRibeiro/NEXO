/**
 * QUANDO O VENDEDOR VOLTA — calculo puro, sem banco e sem rede.
 *
 * A Nina qualifica a qualquer hora e passa o lead para o vendedor a qualquer
 * hora: `business_hours_*` e `business_days` existem em `nina_settings` desde o
 * onboarding, mas NENHUMA function do fluxo de mensagem os le hoje (so o
 * health-check e o validate-setup, para dizer se estao preenchidos). Resultado: o
 * lead que qualifica sexta as 22h e avisado de que "um consultor assume" e fica
 * sem resposta ate segunda, sem nunca ter ouvido isso.
 *
 * Esta funcao responde uma pergunta so: JA ESTAMOS ATENDENDO? Se sim, devolve
 * `null` e quem chamou nao acrescenta nada. Se nao, devolve o proximo inicio de
 * expediente, ja formatado no fuso do tenant.
 *
 * POR QUE PURA. Recebe `now` em vez de chamar `new Date()` — e o que torna
 * "sexta 19h" testavel sem esperar sexta. Nao toca em Supabase, nao le env: quem
 * chama passa o que leu de `nina_settings`.
 *
 * FUSO VEM DO TENANT, NUNCA DO SERVIDOR. A Edge Function roda em UTC; usar a
 * hora do servidor faria o expediente de um cliente de Recife comecar as 6h da
 * manha dele. `timezone` e NOT NULL em `nina_settings` (default
 * 'America/Sao_Paulo') e o orchestrator ja o le em index.ts:347 — esta funcao usa
 * o MESMO valor, para nao existir uma segunda ideia de fuso no projeto.
 */

/**
 * UM DIA ABERTO, com o horario DELE.
 *
 * O par unico `start`/`end` mais a lista `days` nao cobria o caso real: a empresa
 * abre 9h-18h na semana, 9h-13h no sabado e fecha no domingo. Com um par so, o
 * sabado herdava o horario da semana e o lead lia uma hora que nao existe.
 */
export interface DayHours {
  /** 0=domingo ... 6=sabado. Mesmo indice de `getDay()` e de `nina_business_hours.weekday`. */
  weekday: number;
  /** Abertura DESTE dia. Aceita '09:00' ou '09:00:00'. */
  opens: string;
  /** Fechamento DESTE dia. Aceita '18:00' ou '18:00:00'. */
  closes: string;
}

export interface BusinessHoursConfig {
  /** IANA, vindo de `nina_settings.timezone`. Ex.: 'America/Sao_Paulo'. */
  timezone: string;
  /**
   * SO OS DIAS ABERTOS, vindos de `nina_business_hours` (uma linha por dia por
   * tenant). Dia AUSENTE desta lista esta fechado — nao ha flag a interpretar
   * aqui, quem filtra `is_closed` e quem le do banco.
   *
   * Lista vazia LANCA. Nao ha default: "sem configuracao" costumava cair em
   * seg-sex 09-18 escrito no codigo, e esse literal e uma segunda verdade sobre
   * expediente — exatamente o que este modulo existe para nao ter. Tenant sem
   * linha e defeito de cadastro, e defeito tem que aparecer.
   */
  days: DayHours[];
}

export interface NextBusinessSlot {
  /** O instante exato da proxima abertura. */
  at: Date;
  /** Dia por extenso em pt-BR no fuso do tenant. Ex.: 'segunda-feira'. */
  weekday: string;
  /** Hora da abertura DAQUELE dia, 'HH:MM'. Ex.: '09:00'. */
  time: string;
  /**
   * Hora de fechamento DAQUELE dia, 'HH:MM'. Ex.: '13:00' num sabado que fecha
   * mais cedo. E o que permite ao aviso de handoff citar o horario do dia em que
   * o lead sera atendido, em vez de um par fixo que mente no sabado.
   */
  closesAt: string;
}

/** Partes de um instante, lidas NO FUSO pedido. */
interface ZonedParts {
  year: number; month: number; day: number;
  hour: number; minute: number; weekday: number;
}

const WEEKDAY_INDEX: Record<string, number> = {
  Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6,
};

function zonedParts(instant: Date, timeZone: string): ZonedParts {
  // `en-US` com `weekday: 'short'` da 'Mon', 'Tue'... — chaves estaveis,
  // independentes do locale do runtime. O nome que o lead le e formatado
  // separado, em pt-BR.
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit',
    weekday: 'short',
    hour12: false,
  }).formatToParts(instant);

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';

  return {
    year:   Number(get('year')),
    month:  Number(get('month')),
    day:    Number(get('day')),
    // `hour12: false` devolve '24' a meia-noite em alguns runtimes; 24 e 0 sao o
    // mesmo instante, e deixar 24 passar quebraria a comparacao com a abertura.
    hour:   Number(get('hour')) % 24,
    minute: Number(get('minute')),
    weekday: WEEKDAY_INDEX[get('weekday')] ?? 0,
  };
}

/**
 * Data/hora de PAREDE num fuso -> instante UTC.
 *
 * Nao existe API direta para isso. O caminho e: chutar que a hora de parede e
 * UTC, perguntar que hora de parede esse chute representa NO FUSO, e corrigir
 * pela diferenca. Uma passada basta onde o offset e constante — o Brasil nao tem
 * horario de verao desde 2019 — e o erro possivel numa transicao de DST e de uma
 * hora no aviso, nunca uma data errada.
 */
function wallClockToInstant(
  year: number, month: number, day: number,
  hour: number, minute: number, timeZone: string,
): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute);
  const seen = zonedParts(new Date(guess), timeZone);
  const seenAsUtc = Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute);
  return new Date(guess - (seenAsUtc - guess));
}

/** '09:00' e '09:00:00' -> minutos desde a meia-noite. */
function toMinutes(hhmm: string): number {
  const [h, m] = String(hhmm).split(':');
  return Number(h) * 60 + Number(m || 0);
}

function pad(n: number): string {
  return String(n).padStart(2, '0');
}

/**
 * O DEFAULT SUMIU, E ISSO E A MUDANCA.
 *
 * Havia um `DIAS_PADRAO = [1,2,3,4,5]` aqui: lista ausente ou vazia caia em
 * seg-sex. Com uma linha por dia por tenant, garantida pela semeadura e pelo
 * backfill, "sem dia aberto" deixa de ser ausencia de configuracao e passa a ser
 * uma configuracao que diz "nunca atendemos" — ou um cadastro quebrado. Nos dois
 * casos, inventar seg-sex 09-18 escreveria no aviso do lead um horario que nao
 * existe em lugar nenhum do banco.
 *
 * Por isso `nextBusinessSlot` LANCA quando nao ha dia aberto. Os dois chamadores
 * ja tratam excecao: o orquestrador segue sem o aviso (index.ts:1360) e a
 * varredura pula a conversa com log nominal (followup-sweeper:388) — os dois
 * comportamentos certos para "configuracao impossivel", e os dois visiveis.
 */

/** Indexa os dias abertos por `weekday`, ja em minutos. Ultimo vence em duplicata. */
function indexarDias(days: DayHours[]): Map<number, { abre: number; fecha: number }> {
  const mapa = new Map<number, { abre: number; fecha: number }>();
  for (const d of days || []) {
    if (!Number.isInteger(d?.weekday) || d.weekday < 0 || d.weekday > 6) continue;
    const abre = toMinutes(d.opens);
    const fecha = toMinutes(d.closes);
    // Intervalo invalido e o mesmo caso de dia fechado: nao da para atender das
    // 18h as 9h. O CHECK da tabela ja barra isso; aqui e a segunda linha, para o
    // caso de alguem escrever por outro caminho.
    if (!Number.isFinite(abre) || !Number.isFinite(fecha) || fecha <= abre) continue;
    mapa.set(d.weekday, { abre, fecha });
  }
  return mapa;
}

/** Domingo=0, igual a `getDay()` e ao que o OnboardingWizard grava. */
const NOME_DO_DIA = [
  'domingo', 'segunda', 'terça', 'quarta', 'quinta', 'sexta', 'sábado',
];

/**
 * OS DIAS DE ATENDIMENTO, EM TEXTO, PARA O LEAD LER.
 *
 * O aviso de retorno dizia "de segunda a sexta" fixo no codigo, mesmo para quem
 * atende todos os dias — o lead lia um dia de atendimento que a config do tenant
 * nao diz, e no tenant que atende todos os dias isso e simplesmente falso.
 *
 * Tres formas, e nada de intervalo generico: "de segunda a sexta" e um caso
 * nomeado, nao o resultado de detectar sequencia. Um conjunto como {2,3,4} sai
 * listado ("terça, quarta e quinta") de proposito — inventar "de terça a quinta"
 * seria uma segunda gramatica para manter, com mais chance de errar do que de
 * acertar.
 *
 * So formatacao: ordena, tira repetido e ignora valor fora de 0..6 para nao
 * escrever `undefined` na mensagem do lead. Nada disso volta para o calculo.
 */
export function formatBusinessDays(days?: number[]): string {
  const validos = [...new Set(days || [])]
    .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
    .sort((a, b) => a - b);

  // Lista vazia ou so com lixo ({9}): o calculo ja LANCA nesse caso e este texto
  // nem chega a ser usado. Se um dia chegar, frase generica e melhor que vazia —
  // e como nao ha mais default no calculo, esta string nao cria segunda verdade
  // sobre expediente: ela nunca acompanha um horario.
  if (validos.length === 0) return 'em dias combinados';

  if (validos.length === 7) return 'todos os dias';

  if (validos.length === 5 && validos.every((d, i) => d === i + 1)) {
    return 'de segunda a sexta';
  }

  const nomes = validos.map((d) => NOME_DO_DIA[d]);
  if (nomes.length === 1) return nomes[0];
  return `${nomes.slice(0, -1).join(', ')} e ${nomes[nomes.length - 1]}`;
}

/**
 * `null` = estamos dentro do expediente, nada a avisar.
 * Caso contrario, o proximo inicio de expediente no fuso do tenant.
 */
export function nextBusinessSlot(
  now: Date,
  config: BusinessHoursConfig,
): NextBusinessSlot | null {
  const { timezone } = config;
  const porDia = indexarDias(config.days);

  if (porDia.size === 0) {
    throw new Error(
      '[next-business-slot] nenhum dia de atendimento aberto na configuracao — ' +
      'sem isso nao ha horario a informar ao lead, e inventar um seria pior que nao avisar.',
    );
  }

  const agora = zonedParts(now, timezone);
  const agoraMin = agora.hour * 60 + agora.minute;
  const hoje = porDia.get(agora.weekday);

  // DENTRO: hoje abre E estamos na janela DE HOJE. O fim e exclusivo — as 18:00
  // em ponto, com fechamento as 18:00, ja e fora: quem escreve nesse minuto nao
  // vai ser atendido hoje.
  if (hoje && agoraMin >= hoje.abre && agoraMin < hoje.fecha) {
    return null;
  }

  // Hoje ainda abre? So se hoje for dia aberto E ainda nao deu a hora DELE.
  // (Madrugada de dia util cai aqui: o proximo slot e hoje mesmo, na abertura.)
  let offsetDias = 0;
  let escolhido = hoje;
  if (!(hoje && agoraMin < hoje.abre)) {
    // Ja passou do expediente de hoje, ou hoje esta fechado: procura o proximo
    // dia ABERTO. Ate 7 voltas — com o mapa nao-vazio, sempre termina.
    offsetDias = 1;
    while (offsetDias <= 7) {
      const candidato = porDia.get((agora.weekday + offsetDias) % 7);
      if (candidato) {
        escolhido = candidato;
        break;
      }
      offsetDias++;
    }
  }

  // Inalcancavel: o mapa nao esta vazio, entao alguma volta casa. A guarda existe
  // para o tipo, e porque um `escolhido` indefinido viraria 'NaN:NaN' no aviso.
  if (!escolhido) {
    throw new Error('[next-business-slot] nenhum dia aberto encontrado em 7 voltas');
  }

  // Soma os dias sobre a DATA de parede, nao sobre o timestamp: somar 24h em
  // milissegundos erra por uma hora quando ha mudanca de offset no meio.
  const alvo = new Date(Date.UTC(agora.year, agora.month - 1, agora.day + offsetDias));
  const at = wallClockToInstant(
    alvo.getUTCFullYear(), alvo.getUTCMonth() + 1, alvo.getUTCDate(),
    Math.floor(escolhido.abre / 60), escolhido.abre % 60,
    timezone,
  );

  const weekday = new Intl.DateTimeFormat('pt-BR', { timeZone: timezone, weekday: 'long' })
    .format(at);

  return {
    at,
    weekday,
    time: `${pad(Math.floor(escolhido.abre / 60))}:${pad(escolhido.abre % 60)}`,
    // O fechamento DAQUELE dia, nao o de hoje nem um par fixo.
    closesAt: `${pad(Math.floor(escolhido.fecha / 60))}:${pad(escolhido.fecha % 60)}`,
  };
}
