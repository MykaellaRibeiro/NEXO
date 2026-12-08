import { useState } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { FileText, IdCard, MessageSquareText, Sparkles } from 'lucide-react';
import { toast } from 'sonner';
import { CartaoDoPrompt } from '@/components/configuracoes/CartaoDoPrompt';
import { AbasDaConfiguracao, BarraDeSalvar, CabecalhoInterno, CargaDaPagina, CartaoDaConfiguracao, LinhaDoCartao } from '@/components/configuracoes/PecasDaConfiguracao';
import { CartoesDeTom } from '@/components/onboarding/CartoesDeTom';
import { DoPlaybook, PlaybookDeVendas } from '@/components/onboarding/PlaybookDeVendas';
import { AlertDialog, AlertDialogContent, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useFormularioDaIa } from '@/hooks/useFormularioDaIa';
import { useModoEFollowup } from '@/hooks/useModoEFollowup';
import { useAlteracaoNaoSalva } from '@/hooks/useNaoSalvo';
import { ABAS_DA_IA, abaValida } from '@/lib/abasDaConfiguracao';
import { ACOES, passo2Completo, type Acao, type Campo } from '@/lib/casarPlaybook';

// docs/03-FLUXO.md §14 · Configurações · Sua IA (/configuracoes/ia/<aba>). O playbook
// sobrescreve os campos que trouxe (só no formulário); salvar gera instruções novas.
// D18.2a: cartão "Prompt da IA" com "Gerar de novo" e o modo da IA. Se só o modo mudou,
// salvar grava o modo sem a confirmação de gerar instruções.
// F143: uma aba por item do hub (Identidade; Como ela vende, com o playbook; Como ela fala; a
// a base da IA é o prompt e o catálogo, sem aba de conhecimento). O formulário, a leitura e a
// gravação são os de antes (o perfil inteiro); cada aba mostra só os campos dela, e sair com
// alteração pede "Descartar alterações?" (useNaoSalvo). O cartão do prompt fica abaixo das abas.

/** Os obrigatórios do perfil (`passo2Completo`), com a aba de cada um. */
const OBRIGATORIOS: [string, ('companyName' | 'aiName' | 'products' | 'differentials')[]][] = [
  ['Identidade', ['companyName', 'aiName']],
  ['Como ela vende', ['products', 'differentials']],
];

export default function ConfigSuaIa() {
  const { aba } = useParams();
  const aberta = abaValida(ABAS_DA_IA, aba);
  if (!aberta) return <Navigate to="/configuracoes/ia/identidade" replace />;
  return <SuaIa aba={aberta.id} />;
}

function SuaIa({ aba }: { aba: string }) {
  const ia = useFormularioDaIa(true, true);
  const modo = useModoEFollowup('modo');
  const { carga, form, mudar, doPlaybook, naoVieram } = ia;
  const [confirmando, setConfirmando] = useState(false);

  const nomeDaIa = form?.aiName.trim() || 'IA';
  const completo = !!form && passo2Completo(form);
  const marca = (c: Campo) => <DoPlaybook visivel={doPlaybook.has(c)} naoVeio={naoVieram.has(c)} />;
  const alteracoes = ia.alteracoes + modo.alteracoes;
  // O perfil grava inteiro: o obrigatório que falta pode estar noutra aba; o aviso diz qual.
  const faltam = form ? OBRIGATORIOS.filter(([, campos]) => campos.some((c) => form[c].trim() === '')).map(([rotulo]) => rotulo) : [];

  const salvar = async () => {
    const perfilOk = ia.alteracoes === 0 || (await ia.salvar());
    setConfirmando(false);
    if (perfilOk && (await modo.salvar())) toast.success('Alterações salvas.');
  };
  // Só o modo mudou: grava direto, sem gerar instruções novas.
  const aoSalvar = () => (ia.alteracoes > 0 ? setConfirmando(true) : void salvar());
  const descartar = () => {
    ia.descartar();
    modo.descartar();
  };
  useAlteracaoNaoSalva(alteracoes > 0, descartar);

  return (
    <>
      <CabecalhoInterno tela="Sua IA" subtitulo="Quem ela é, o que vende e como fala. É daqui que sai o prompt dela.">
        <AbasDaConfiguracao rotulo="Sua IA" abas={ABAS_DA_IA} aberta={aba} />
      </CabecalhoInterno>
      {carga.estado !== 'pronto' || !form ? (
        <CargaDaPagina
          estado={carga.estado === 'erro' ? 'erro' : 'carregando'}
          textoDoErro="Não conseguimos carregar suas respostas."
          tentarDeNovo={ia.tentarDeNovo}
        />
      ) : (
        <div className="flex flex-col gap-4">
          {/* Enquanto o playbook é lido, os campos ficam travados (D17d): a leitura não apaga edição. */}
          <fieldset disabled={ia.lendo} aria-busy={ia.lendo} className="flex min-w-0 flex-col gap-4">
            {aba === 'identidade' && (
              <CartaoDaConfiguracao Icone={IdCard} idTitulo="cfg-identidade" titulo="Identidade" frase="Aparece nas conversas e nas mensagens automáticas.">
                <LinhaDoCartao idRotulo="cfg-empresa" rotulo="Nome da empresa" obrigatorio ajuda="Como seus clientes conhecem vocês.">
                  <Input aria-labelledby="cfg-empresa" maxLength={120} value={form.companyName} onChange={(e) => mudar('companyName', e.target.value)} className="h-10 max-w-[420px] bg-field" />
                  {marca('companyName')}
                </LinhaDoCartao>
                <LinhaDoCartao idRotulo="cfg-nome" rotulo="Nome da IA" obrigatorio ajuda="É como ela se apresenta no WhatsApp.">
                  <Input aria-labelledby="cfg-nome" maxLength={60} value={form.aiName} onChange={(e) => mudar('aiName', e.target.value)} className="h-10 max-w-[260px] bg-field" />
                  {marca('aiName')}
                </LinhaDoCartao>
                <LinhaDoCartao idRotulo="cfg-cargo" rotulo="Cargo" ajuda="Opcional.">
                  <Input aria-labelledby="cfg-cargo" maxLength={80} value={form.role} onChange={(e) => mudar('role', e.target.value)} className="h-10 max-w-[320px] bg-field" />
                  {marca('role')}
                </LinhaDoCartao>
              </CartaoDaConfiguracao>
            )}

            {aba === 'como-vende' && (
              <>
                <CartaoDaConfiguracao Icone={Sparkles} idTitulo="cfg-playbook" titulo="Playbook de vendas" frase="Cole aqui o seu roteiro. A IA lê e preenche os campos de Sua IA.">
                  <PlaybookDeVendas
                    texto={ia.playbook}
                    aoMudar={ia.setPlaybook}
                    lendo={ia.lendo}
                    resultado={ia.resultado}
                    aoLer={() => void ia.ler()}
                    idTitulo="cfg-playbook"
                    onde="nas abas de Sua IA"
                  />
                </CartaoDaConfiguracao>

                <CartaoDaConfiguracao Icone={FileText} idTitulo="cfg-vende" titulo="Como ela vende" frase="O que vocês vendem e por que escolher vocês.">
                  <LinhaDoCartao idRotulo="cfg-produtos" rotulo="O que vende" obrigatorio ajuda="Um por linha.">
                    <Textarea aria-labelledby="cfg-produtos" maxLength={2000} value={form.products} onChange={(e) => mudar('products', e.target.value)} className="min-h-[84px] bg-field" />
                    {marca('products')}
                  </LinhaDoCartao>
                  <LinhaDoCartao idRotulo="cfg-diferencial" rotulo="Por que escolher vocês" obrigatorio ajuda="O que vocês têm que o concorrente não tem.">
                    <Textarea
                      aria-labelledby="cfg-diferencial"
                      maxLength={2000}
                      value={form.differentials}
                      onChange={(e) => mudar('differentials', e.target.value)}
                      className="min-h-[64px] bg-field"
                    />
                    {marca('differentials')}
                  </LinhaDoCartao>
                  <LinhaDoCartao idRotulo="cfg-compra" rotulo="Quando o cliente quiser comprar">
                    <Select value={form.conversionAction} onValueChange={(v) => ia.escolherAcao(v as Acao)}>
                      <SelectTrigger aria-labelledby="cfg-compra" className="h-10 max-w-[420px] bg-field">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {ACOES.map((a) => (
                          <SelectItem key={a.valor} value={a.valor}>
                            {a.rotulo}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {marca('conversionAction')}
                  </LinhaDoCartao>
                </CartaoDaConfiguracao>
              </>
            )}

            {aba === 'como-fala' && (
              <CartaoDaConfiguracao Icone={MessageSquareText} idTitulo="cfg-fala" titulo="Como ela fala" frase="O jeito dela nas conversas.">
                <LinhaDoCartao idRotulo="cfg-tom" rotulo="Tom de voz" obrigatorio>
                  <CartoesDeTom idTitulo="cfg-tom" valor={form.tone} aoEscolher={ia.escolherTom} />
                  {marca('tone')}
                </LinhaDoCartao>
                <LinhaDoCartao idRotulo="cfg-personalidade" rotulo="Personalidade" ajuda="Opcional.">
                  <Input aria-labelledby="cfg-personalidade" maxLength={500} value={form.personality} onChange={(e) => mudar('personality', e.target.value)} className="h-10 bg-field" />
                  {marca('personality')}
                </LinhaDoCartao>
                <LinhaDoCartao idRotulo="cfg-nunca" rotulo="Palavras que ela nunca usa" ajuda="Opcional. Uma por linha.">
                  <Textarea aria-labelledby="cfg-nunca" maxLength={500} value={form.neverSay} onChange={(e) => mudar('neverSay', e.target.value)} className="min-h-[56px] bg-field" />
                  {marca('neverSay')}
                </LinhaDoCartao>
              </CartaoDaConfiguracao>
            )}
          </fieldset>

          <CartaoDoPrompt
            salvo={ia.salvo}
            nomeDaIa={ia.salvo?.aiName ?? ''}
            temAlteracoesNoPerfil={ia.alteracoes > 0}
            modo={modo.modo}
            aoMudarModo={modo.setModo}
            modoCarregado={modo.carga.estado}
          />

          <BarraDeSalvar
            alteracoes={alteracoes}
            aviso={completo ? null : `Preencha os campos obrigatórios (*) em ${faltam.join(' e ')}.`}
            erro={ia.erroAoSalvar ?? modo.erroAoSalvar}
            salvando={ia.salvando || modo.salvando}
            podeSalvar={completo && alteracoes > 0 && !ia.lendo}
            aoDescartar={descartar}
            aoSalvar={aoSalvar}
          />
        </div>
      )}

      <AlertDialog open={confirmando} onOpenChange={(aberto) => !ia.salvando && setConfirmando(aberto)}>
        <AlertDialogContent aria-describedby={undefined}>
          <AlertDialogTitle className="text-body-strong">Salvar gera instruções novas para a {nomeDaIa} a partir destas respostas e substitui as atuais.</AlertDialogTitle>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="secondary" disabled={ia.salvando} onClick={() => setConfirmando(false)}>
              Cancelar
            </Button>
            <Button variant="primary" carregando={ia.salvando} disabled={ia.salvando} onClick={() => void salvar()}>
              {ia.salvando ? 'Salvando…' : 'Salvar e substituir'}
            </Button>
          </div>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
