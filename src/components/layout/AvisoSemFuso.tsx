import { Clock } from 'lucide-react';
import { Link } from 'react-router-dom';

// F54 (D23.2b), o mesmo aviso do Dashboard (D26.1, docs/03-FLUXO.md): sem o fuso da
// empresa (`nina_settings_public.timezone` vazio), nenhuma data ou hora é calculada com
// um fuso inventado. Sem fuso: "Defina o fuso da empresa para {o que fica escondido}." e,
// para quem configura (owner e admin), "Ir para Configurações". Leitura que falhou: "Não
// carregou o fuso da empresa." e "Tentar de novo".
export function AvisoSemFuso({
  falhou,
  oQue,
  podeConfigurar,
  tentarDeNovo,
}: {
  falhou: boolean;
  oQue: string;
  podeConfigurar: boolean;
  tentarDeNovo: () => void;
}) {
  const LINK = 'rounded-sm font-bold underline underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:py-2';
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-tile bg-warning-soft px-3.5 py-2.5 text-body font-bold text-warning">
      <Clock className="size-4 shrink-0" aria-hidden="true" />
      <span className="min-w-0 flex-1">{falhou ? 'Não carregou o fuso da empresa.' : `Defina o fuso da empresa para ${oQue}.`}</span>
      {falhou ? (
        <button type="button" onClick={tentarDeNovo} className={LINK}>
          Tentar de novo
        </button>
      ) : (
        podeConfigurar && (
          <Link to="/configuracoes" className={LINK}>
            Ir para Configurações
          </Link>
        )
      )}
    </div>
  );
}
