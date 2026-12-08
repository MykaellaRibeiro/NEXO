/**
 * TELEFONE BR — forma canonica de `contacts.phone_number`. FONTE UNICA.
 * ============================================================================
 * POR QUE ESTE ARQUIVO EXISTE
 * O telefone e METADE da identidade do contato: a unique e
 * `contacts_tenant_phone_number_unique (tenant_id, phone_number)`
 * (20260826140000), e todo caminho de entrada procura o contato por
 * `.eq('phone_number', ...)`. Havia TRES tratamentos diferentes do mesmo dado:
 *
 *   - `lead-capture` normalizava com `toE164BR` (10/11 digitos -> prefixa 55);
 *   - os dois webhooks NAO normalizavam nada — usavam a string do provedor;
 *   - `test-whatsapp-message:25` tirava tudo que nao e digito, sem prefixo.
 *
 * O resultado esta medido no banco de 29/08: `5500000000000` "Pessoa A R." e
 * `5500000000000` "Pessoa A" sao A MESMA PESSOA em dois contatos, duas
 * conversas e dois cards, porque uma origem gravou 12 digitos e a outra 13. Com
 * a abordagem de LP (a Nina falando primeiro) isso deixou de ser incomodo de
 * relatorio e virou defeito visivel: a pessoa preenche o formulario, clica no
 * botao de WhatsApp da pagina de obrigado, e recebe DUAS Ninas — uma em cada
 * contato — porque a mensagem dela nao casa com o contato que a LP criou.
 *
 * ---------------------------------------------------------------------------
 * A REGRA, E POR QUE NESTA ORDEM
 * ---------------------------------------------------------------------------
 * Celular brasileiro tem 9 digitos depois do DDD desde 2016, e o nono digito e
 * sempre `9`. Fixo tem 8 e comeca em 2, 3, 4 ou 5. Numero de 8 digitos que
 * comeca em 6, 7, 8 ou 9 e celular ANTIGO, de antes da mudanca, e e ele que
 * ganha o `9` na frente.
 *
 * >>> O COMPRIMENTO E TESTADO ANTES DO PRIMEIRO DIGITO, e isso nao e estilo. <<<
 * Um celular ja correto (`99993-1299`) tambem comeca com `9`. Olhando o primeiro
 * digito primeiro, ele ganharia um segundo `9` e viraria `999993-1299` — o
 * conserto criando exatamente o tipo de duplicata que vem consertar. Por isso o
 * `9` so e considerado dentro do ramo de OITO digitos locais.
 *
 * Nao ha excecao por DDD: a implantacao do nono digito foi faseada por faixa
 * entre 2010 e 2016, mas terminou nacional. Um numero de 8 digitos com inicio
 * 6-9 hoje e sempre celular sem o nono.
 *
 * ---------------------------------------------------------------------------
 * LIMITACAO CONHECIDA, MANTIDA DE PROPOSITO: SO BRASIL
 * ---------------------------------------------------------------------------
 * 10 e 11 digitos sao assumidos brasileiros e recebem `55`. Com 12 ou 13, exige
 * `55` no comeco — qualquer outro codigo de pais devolve `null`, e na LP isso
 * vira `400 phone_invalid` ([lead-capture:196-200]). E o comportamento de hoje,
 * preservado a pedido: mexer nisso e decisao de produto (a Wolf anuncia no
 * Brasil), nao efeito colateral de um conserto de duplicata. Se um cliente
 * anunciar fora do pais, e AQUI que aparece — e o sintoma sera lead recusado no
 * formulario, nao lead duplicado.
 *
 * NAO NORMALIZE `whatsapp_id` COM ISTO. Aquela coluna guarda o id do provedor
 * como ele mandou, e o envio usa `contact.whatsapp_id || contact.phone_number`
 * ([whatsapp-sender:271]). Reescrever o id do provedor para uma forma que nos
 * deduzimos trocaria um endereco que funciona por um que achamos que funciona.
 */

/**
 * Forma canonica: `55` + DDD + 9 digitos (celular) ou `55` + DDD + 8 (fixo).
 * Devolve `null` quando nao da para afirmar que e um telefone brasileiro.
 *
 * Aceita qualquer pontuacao: `(00) 00000-0000`, `+55 81 9993 1299`, `8199931299`.
 */
export function normalizarTelefoneBR(raw: unknown): string | null {
  const digitos = String(raw ?? '').replace(/\D/g, '');

  // COMPRIMENTO PRIMEIRO — ver o cabecalho.
  switch (digitos.length) {
    // DDD + 8: sem codigo de pais, forma antiga. O ramo que ganha o nono.
    case 10:
      return `55${aplicarNonoDigito(digitos.slice(0, 2), digitos.slice(2))}`;

    // DDD + 9: sem codigo de pais, ja na forma nova. So prefixa.
    case 11:
      return `55${digitos}`;

    // 55 + DDD + 8: e a forma que produziu as duplicatas do banco.
    case 12:
      return digitos.startsWith('55')
        ? `55${aplicarNonoDigito(digitos.slice(2, 4), digitos.slice(4))}`
        : null;

    // 55 + DDD + 9: ja canonico, devolve identico.
    case 13:
      return digitos.startsWith('55') ? digitos : null;

    default:
      return null;
  }
}

/**
 * e87 · As formas em que o MESMO telefone pode estar gravado em `contacts.phone_number`
 * (contato antigo ou importado antes da normalizacao): com e sem `55`, com e sem `+`, com e
 * sem o nono digito. So entra a forma que `normalizarTelefoneBR` leva a MESMA canonica —
 * `5581 9 3xxx-xxxx` sem o 9 seria um fixo, outro numero, e fica de fora. Canonica primeiro.
 * Telefone que nao e BR: so ele mesmo.
 */
export function formasDoTelefoneBR(raw: unknown): string[] {
  const canonica = normalizarTelefoneBR(raw);
  if (!canonica) return [String(raw ?? '')].filter((v) => v.length > 0);
  const ddd = canonica.slice(2, 4);
  const local = canonica.slice(4);
  const locais = local.length === 9 ? [local, local.slice(1)] : [local];
  const formas = [canonica];
  for (const l of locais) {
    for (const f of [`55${ddd}${l}`, `+55${ddd}${l}`, `${ddd}${l}`]) {
      if (!formas.includes(f) && normalizarTelefoneBR(f) === canonica) formas.push(f);
    }
  }
  return formas;
}

/**
 * Recebe DDD e a parte local de OITO digitos — a garantia de comprimento e de
 * quem chama, e e ela que impede o `99` duplicado.
 *
 * 6/7/8/9 -> celular antigo, ganha o `9`.
 * 2/3/4/5 -> fixo, fica como esta.
 * 0/1     -> nao e nem um nem outro. Passa COMO VEIO, sem `9` e sem recusar:
 *            recusar aqui transformaria um lead que hoje entra (a LP aceita
 *            qualquer 10 ou 11 digitos) num `400`, e isso e mudanca de contrato
 *            que ninguem pediu. O numero fica invalido do jeito que ja ficava.
 */
function aplicarNonoDigito(ddd: string, local: string): string {
  const primeiro = local.charCodeAt(0);
  const ehCelularAntigo = primeiro >= 54 /* '6' */ && primeiro <= 57 /* '9' */;
  return ehCelularAntigo ? `${ddd}9${local}` : `${ddd}${local}`;
}