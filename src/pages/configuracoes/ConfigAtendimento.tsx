import { Navigate, useParams } from 'react-router-dom';
import { Clock, ListChecks, MessageSquare } from 'lucide-react';
import { toast } from 'sonner';
import { CartaoDoFollowup } from '@/components/configuracoes/CartaoDoFollowup';
import { AbasDaConfiguracao, BarraDeSalvar, CabecalhoInterno, CargaDaPagina, CartaoDaConfiguracao, LinhaDoCartao } from '@/components/configuracoes/PecasDaConfiguracao';
import { HorarioDaEquipe, diaInvalido } from '@/components/onboarding/HorarioDaEquipe';
import { MensagemComBotoes } from '@/components/onboarding/MensagemComBotoes';
import { PerguntasDeQualificacao } from '@/components/onboarding/PerguntasDeQualificacao';
import { useFormularioDoAtendimento } from '@/hooks/useFormularioDoAtendimento';
import { useModoEFollowup } from '@/hooks/useModoEFollowup';
import { useAlteracaoNaoSalva } from '@/hooks/useNaoSalvo';
import { ABAS_DO_ATENDIMENTO, abaValida } from '@/lib/abasDaConfiguracao';

// docs/03-FLUXO.md §14 · Configurações · Atendimento (/configuracoes/atendimento/<aba>).
// Mesmas peças e mesmas gravações do Passo 3 (D17.3), mais o follow-up (D18.2a), que
// entra na mesma barra de salvar.
// F143: uma aba por item do hub (Perguntas, Horário, Mensagens, Follow-up). Leitura e gravação
// como antes; cada aba mostra só os campos dela, e sair com alteração pede "Descartar
// alterações?" (useNaoSalvo).
export default function ConfigAtendimento() {
  const { aba } = useParams();
  const aberta = abaValida(ABAS_DO_ATENDIMENTO, aba);
  if (!aberta) return <Navigate to="/configuracoes/atendimento/perguntas" replace />;
  return <Atendimento aba={aberta.id} />;
}

function Atendimento({ aba }: { aba: string }) {
  const at = useFormularioDoAtendimento(true);
  const fu = useModoEFollowup('followup');
  const { carga, form, mudar } = at;
  const nomeDaIa = form?.nomeDaIa.trim() || 'IA';
  const horarioValido = !!form && !form.dias.some(diaInvalido);
  const alteracoes = at.alteracoes + fu.alteracoes;
  const aviso = !horarioValido ? 'Confira o horário: a equipe precisa fechar depois de abrir.' : fu.aviso;

  // As partes do Passo 3 só gravam se mudaram; o follow-up grava só o que mudou.
  const salvar = async () => {
    if (at.alteracoes > 0 && !(await at.salvar())) return;
    if (await fu.salvar()) toast.success('Alterações salvas.');
  };
  const descartar = () => {
    at.descartar();
    fu.descartar();
  };
  useAlteracaoNaoSalva(alteracoes > 0, descartar);

  return (
    <>
      <CabecalhoInterno tela="Atendimento" subtitulo="O combinado entre a IA e a equipe: o que ela pergunta, quando a equipe está e o que ela diz.">
        <AbasDaConfiguracao rotulo="Atendimento" abas={ABAS_DO_ATENDIMENTO} aberta={aba} />
      </CabecalhoInterno>
      {carga.estado !== 'pronto' || !form ? (
        <CargaDaPagina estado={carga.estado === 'erro' ? 'erro' : 'carregando'} textoDoErro="Não carregou." tentarDeNovo={at.tentarDeNovo} />
      ) : (
        <div className="flex flex-col gap-4">
          {aba === 'perguntas' && (
            <CartaoDaConfiguracao
              Icone={ListChecks}
              idTitulo="cfg-perguntas"
              titulo="Perguntas de qualificação"
              frase={`A ${nomeDaIa} só passa o lead para a equipe depois de ter essas respostas. Sem perguntas, ela passa direto.`}
            >
              <PerguntasDeQualificacao perguntas={form.perguntas} aoMudar={(perguntas) => mudar({ perguntas })} doPlaybook={false} />
            </CartaoDaConfiguracao>
          )}

          {aba === 'horario' && (
            <CartaoDaConfiguracao Icone={Clock} idTitulo="cfg-horario" titulo="Horário da equipe" frase="A IA responde 24 horas. Fora daqui, ela avisa quando a equipe volta.">
              <HorarioDaEquipe
                dias={form.dias}
                aoMudarDias={(dias) => mudar({ dias })}
                fuso={form.fuso}
                aoMudarFuso={(fuso) => mudar({ fuso })}
                porDia={form.porDia}
                aoMudarPorDia={(porDia) => mudar({ porDia })}
              />
            </CartaoDaConfiguracao>
          )}

          {aba === 'follow-up' && (
            <CartaoDoFollowup carga={fu.carga.estado} tentarDeNovo={fu.tentarDeNovo} followup={fu.followup} aoMudar={fu.mudarFollowup} nomeDaIa={form.nomeDaIa} />
          )}

          {aba === 'mensagens' && (
            <CartaoDaConfiguracao Icone={MessageSquare} idTitulo="cfg-mensagens" titulo="Mensagens automáticas" frase="Os trechos em roxo trocam sozinhos pelo dado de cada conversa.">
              <LinhaDoCartao idRotulo="cfg-fora" rotulo="Fora do horário" ajuda="Quando alguém escreve com a equipe fora.">
                <MensagemComBotoes
                  qual="foraDoHorario"
                  id="cfg-mensagem-fora"
                  idTitulo="cfg-fora"
                  texto={form.foraDoHorario}
                  aoMudar={(foraDoHorario) => mudar({ foraDoHorario })}
                />
              </LinhaDoCartao>
              <LinhaDoCartao idRotulo="cfg-passar" rotulo="Ao passar para a equipe" ajuda="Quando a conversa sai da IA para uma pessoa.">
                <MensagemComBotoes
                  qual="passarParaEquipe"
                  id="cfg-mensagem-passar"
                  idTitulo="cfg-passar"
                  texto={form.passarParaEquipe}
                  aoMudar={(passarParaEquipe) => mudar({ passarParaEquipe })}
                />
              </LinhaDoCartao>
            </CartaoDaConfiguracao>
          )}

          <BarraDeSalvar
            alteracoes={alteracoes}
            aviso={aviso}
            erro={at.erroAoSalvar ?? fu.erroAoSalvar}
            salvando={at.salvando || fu.salvando}
            podeSalvar={!aviso && alteracoes > 0}
            aoDescartar={descartar}
            aoSalvar={() => void salvar()}
          />
        </div>
      )}
    </>
  );
}
