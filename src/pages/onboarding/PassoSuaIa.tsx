import type { ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { CartoesDeTom } from '@/components/onboarding/CartoesDeTom';
import { LayoutOnboarding } from '@/components/onboarding/LayoutOnboarding';
import { DoPlaybook, PlaybookDeVendas } from '@/components/onboarding/PlaybookDeVendas';
import { SecaoDoPasso } from '@/components/onboarding/SecaoDoPasso';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { useFormularioDaIa } from '@/hooks/useFormularioDaIa';
import { useOnboarding } from '@/hooks/useOnboarding';
import { ACOES, passo2Completo, perguntasDaLeitura, type Acao, type Campo } from '@/lib/casarPlaybook';

function Bloco({ children }: { children: ReactNode }) {
  return <p className="pt-[22px] text-label font-bold text-primary-text">{children}</p>;
}

// docs/03-FLUXO.md §4, Passo 1 · Sua IA (/onboarding/ia). F156: é o primeiro passo, sem "Voltar".
export default function PassoSuaIa() {
  const navigate = useNavigate();
  const { guardarPerguntasDoPlaybook } = useOnboarding();
  const ia = useFormularioDaIa(true);
  const { carga, form, mudar, doPlaybook, naoVieram, salvando, erroAoSalvar } = ia;

  const ler = async () => {
    const perguntas = await ia.ler();
    // Leitura que falhou (null) não mexe; leitura nova substitui, mesmo sem perguntas.
    if (perguntas) guardarPerguntasDoPlaybook(perguntasDaLeitura(perguntas));
  };

  const continuar = async () => {
    if (!form || !passo2Completo(form)) return;
    if (await ia.salvar()) navigate('/onboarding/atendimento');
  };

  const marca = (c: Campo) => <DoPlaybook visivel={doPlaybook.has(c)} naoVeio={naoVieram.has(c)} />;

  return (
    <LayoutOnboarding
      passo={1}
      titulo="Apresente sua empresa e dê um nome para sua IA"
      subtitulo="Com isso a gente monta as instruções dela. Tudo aqui dá para mudar depois em Configurações."
      rodape={
        <>
          <span className="flex-1" />
          <div aria-live="polite" className="empty:hidden">
            {erroAoSalvar && <p className="text-small text-danger">{erroAoSalvar}</p>}
          </div>
          <Button variant="primary" carregando={salvando} disabled={!form || !passo2Completo(form) || salvando || ia.lendo} onClick={() => void continuar()}>
            {salvando ? 'Salvando…' : 'Continuar'}
            {!salvando && <ArrowRight aria-hidden="true" />}
          </Button>
        </>
      }
    >
      {carga.estado === 'carregando' && (
        <div className="flex flex-col gap-4" aria-busy="true">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-20 animate-pulse rounded-tile bg-surface-hover" />
          ))}
        </div>
      )}
      {carga.estado === 'erro' && (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          <p className="text-body text-text-muted">Não conseguimos carregar suas respostas.</p>
          <Button variant="secondary" size="sm" onClick={ia.tentarDeNovo}>
            Tentar de novo
          </Button>
        </div>
      )}
      {carga.estado === 'pronto' && form && (
        // Enquanto o playbook é lido, os campos ficam travados (D17d): a leitura não apaga edição.
        <fieldset disabled={ia.lendo} aria-busy={ia.lendo} className="flex min-w-0 flex-col">
          <SecaoDoPasso numero={1} idTitulo="ia-empresa" titulo="Nome da empresa" obrigatorio ajuda="Como seus clientes conhecem vocês.">
            <Input aria-labelledby="ia-empresa" maxLength={120} value={form.companyName} onChange={(e) => mudar('companyName', e.target.value)} className="h-10 max-w-[420px] bg-field" />
            {marca('companyName')}
          </SecaoDoPasso>
          <SecaoDoPasso numero={2} idTitulo="ia-nome" titulo="Nome da IA" obrigatorio ajuda="É como ela se apresenta no WhatsApp.">
            <div className="flex flex-wrap gap-3">
              <Input aria-labelledby="ia-nome" maxLength={60} value={form.aiName} onChange={(e) => mudar('aiName', e.target.value)} className="h-10 w-[220px] bg-field" />
              <Input
                aria-label="Cargo"
                placeholder="Cargo (opcional). Ex.: consultora"
                maxLength={80}
                value={form.role}
                onChange={(e) => mudar('role', e.target.value)}
                className="h-10 w-[260px] bg-field"
              />
            </div>
            <DoPlaybook visivel={doPlaybook.has('aiName') || doPlaybook.has('role')} naoVeio={naoVieram.has('aiName')} />
          </SecaoDoPasso>

          <Bloco>Como você vende</Bloco>
          <SecaoDoPasso
            numero={3}
            idTitulo="ia-playbook"
            titulo="Playbook de vendas"
            ajuda="Opcional. Cole seu roteiro e a IA preenche este passo e as perguntas do próximo."
          >
            <PlaybookDeVendas texto={ia.playbook} aoMudar={ia.setPlaybook} lendo={ia.lendo} resultado={ia.resultado} aoLer={() => void ler()} idTitulo="ia-playbook" />
          </SecaoDoPasso>
          <SecaoDoPasso numero={4} idTitulo="ia-vende" titulo="O que você vende" obrigatorio ajuda="Um por linha.">
            <Textarea aria-labelledby="ia-vende" maxLength={2000} value={form.products} onChange={(e) => mudar('products', e.target.value)} className="min-h-[84px] bg-field" />
            {marca('products')}
          </SecaoDoPasso>
          <SecaoDoPasso numero={5} idTitulo="ia-diferencial" titulo="Por que escolher vocês" obrigatorio ajuda="O que vocês têm que o concorrente não tem.">
            <Textarea
              aria-labelledby="ia-diferencial"
              maxLength={2000}
              value={form.differentials}
              onChange={(e) => mudar('differentials', e.target.value)}
              className="min-h-[64px] bg-field"
            />
            {marca('differentials')}
          </SecaoDoPasso>
          <SecaoDoPasso numero={6} idTitulo="ia-compra" titulo="Quando o cliente quiser comprar, a IA…">
            <Select
              value={form.conversionAction}
              onValueChange={(v) => ia.escolherAcao(v as Acao)}
            >
              <SelectTrigger aria-labelledby="ia-compra" className="h-10 max-w-[420px] bg-field">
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
          </SecaoDoPasso>

          <Bloco>Como ela fala</Bloco>
          <SecaoDoPasso numero={7} idTitulo="ia-tom" titulo="Tom de voz" obrigatorio>
            <CartoesDeTom
              idTitulo="ia-tom"
              valor={form.tone}
              aoEscolher={ia.escolherTom}
            />
            {marca('tone')}
          </SecaoDoPasso>
          <SecaoDoPasso numero={8} idTitulo="ia-personalidade" titulo="Personalidade" ajuda="Opcional.">
            <Input aria-labelledby="ia-personalidade" maxLength={500} value={form.personality} onChange={(e) => mudar('personality', e.target.value)} className="h-10 bg-field" />
            {marca('personality')}
          </SecaoDoPasso>
          <SecaoDoPasso numero={9} idTitulo="ia-nunca" titulo="Palavras que ela nunca usa" ajuda="Opcional. Uma por linha.">
            <Textarea aria-labelledby="ia-nunca" maxLength={500} value={form.neverSay} onChange={(e) => mudar('neverSay', e.target.value)} className="min-h-[56px] bg-field" />
            {marca('neverSay')}
          </SecaoDoPasso>
        </fieldset>
      )}
    </LayoutOnboarding>
  );
}
