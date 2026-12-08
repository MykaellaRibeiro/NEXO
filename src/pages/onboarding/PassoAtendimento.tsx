import { Link, useNavigate } from 'react-router-dom';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { HorarioDaEquipe, diaInvalido } from '@/components/onboarding/HorarioDaEquipe';
import { LayoutOnboarding } from '@/components/onboarding/LayoutOnboarding';
import { MensagemComBotoes } from '@/components/onboarding/MensagemComBotoes';
import { PerguntasDeQualificacao } from '@/components/onboarding/PerguntasDeQualificacao';
import { SecaoDoPasso } from '@/components/onboarding/SecaoDoPasso';
import { Button } from '@/components/ui/button';
import { useFormularioDoAtendimento } from '@/hooks/useFormularioDoAtendimento';
import { useOnboarding } from '@/hooks/useOnboarding';

// docs/03-FLUXO.md §4, Passo 2 · Atendimento (/onboarding/atendimento).
export default function PassoAtendimento() {
  const navigate = useNavigate();
  const { perguntasDoPlaybook } = useOnboarding();
  const { carga, form, mudar, tentarDeNovo, salvando, erroAoSalvar, salvar } = useFormularioDoAtendimento(true, perguntasDoPlaybook);

  const horarioValido = !!form && !form.dias.some(diaInvalido);
  const nomeDaIa = form?.nomeDaIa.trim() || 'IA';

  const continuar = async () => {
    if (!form || !horarioValido) return;
    if (await salvar()) navigate('/onboarding/testar');
  };

  return (
    <LayoutOnboarding
      passo={2}
      titulo={`Combine como a ${nomeDaIa} atende`}
      subtitulo="Já deixamos um ponto de partida. Se estiver bom, é só continuar."
      rodape={
        <>
          <Button asChild variant="ghost">
            <Link to="/onboarding/ia">
              <ArrowLeft aria-hidden="true" />
              Voltar
            </Link>
          </Button>
          <span className="flex-1" />
          <div aria-live="polite" className="empty:hidden">
            {erroAoSalvar && <p className="text-small text-danger">{erroAoSalvar}</p>}
          </div>
          <Button variant="primary" carregando={salvando} disabled={!horarioValido} onClick={() => void continuar()}>
            {salvando ? 'Salvando…' : 'Continuar'}
            {!salvando && <ArrowRight aria-hidden="true" />}
          </Button>
        </>
      }
    >
      {carga.estado === 'carregando' && (
        <div className="flex flex-col gap-4" aria-busy="true">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-tile bg-surface-hover" />
          ))}
        </div>
      )}
      {carga.estado === 'erro' && (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          <p className="text-body text-text-muted">Não carregou.</p>
          <Button variant="secondary" size="sm" onClick={tentarDeNovo}>
            Tentar de novo
          </Button>
        </div>
      )}
      {carga.estado === 'pronto' && form && (
        <div className="flex flex-col">
          <SecaoDoPasso
            numero={1}
            idTitulo="secao-perguntas"
            titulo="Perguntas de qualificação"
            ajuda={`A ${nomeDaIa} só passa o lead para a equipe depois de ter essas respostas. De 0 a 5.`}
          >
            <PerguntasDeQualificacao perguntas={form.perguntas} aoMudar={(perguntas) => mudar({ perguntas })} doPlaybook={form.doPlaybook} />
          </SecaoDoPasso>
          <SecaoDoPasso
            numero={2}
            idTitulo="secao-horario"
            titulo="Horário da equipe"
            ajuda={`A ${nomeDaIa} responde 24 horas. Fora deste horário, ela avisa quando a equipe volta.`}
          >
            <HorarioDaEquipe
              dias={form.dias}
              aoMudarDias={(dias) => mudar({ dias })}
              fuso={form.fuso}
              aoMudarFuso={(fuso) => mudar({ fuso })}
              porDia={form.porDia}
              aoMudarPorDia={(porDia) => mudar({ porDia })}
            />
          </SecaoDoPasso>
          <SecaoDoPasso numero={3} idTitulo="secao-fora" titulo="Mensagem fora do horário" ajuda="Enviada quando alguém escreve com a equipe fora.">
            <MensagemComBotoes
              qual="foraDoHorario"
              id="mensagem-fora-do-horario"
              idTitulo="secao-fora"
              texto={form.foraDoHorario}
              aoMudar={(foraDoHorario) => mudar({ foraDoHorario })}
            />
          </SecaoDoPasso>
          <SecaoDoPasso
            numero={4}
            idTitulo="secao-passar"
            titulo="Mensagem ao passar para a equipe"
            ajuda="Enviada quando a conversa sai da IA para uma pessoa."
          >
            <MensagemComBotoes
              qual="passarParaEquipe"
              id="mensagem-passar-para-equipe"
              idTitulo="secao-passar"
              texto={form.passarParaEquipe}
              aoMudar={(passarParaEquipe) => mudar({ passarParaEquipe })}
            />
          </SecaoDoPasso>
        </div>
      )}
    </LayoutOnboarding>
  );
}
