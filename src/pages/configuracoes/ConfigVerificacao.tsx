import { ShieldCheck } from 'lucide-react';
import { CabecalhoInterno, CartaoDaConfiguracao } from '@/components/configuracoes/PecasDaConfiguracao';
import { ListaDaVerificacao } from '@/components/verificacao/ListaDaVerificacao';

// F182 · docs/03-FLUXO.md §14 · Configurações → Verificação (/configuracoes/verificacao): a mesma
// lista do passo Testar do onboarding (Edge `health-check`, como o passo Verificação da main), com
// o link de onde resolver cada item. Owner e admin (o atendente vai ao WhatsApp, o visualizador não
// abre Configurações); a Edge confere se quem chama é membro da empresa.
export default function ConfigVerificacao() {
  return (
    <>
      <CabecalhoInterno tela="Verificação" subtitulo="O que o sistema confere para a IA funcionar." />
      <CartaoDaConfiguracao Icone={ShieldCheck} idTitulo="cfg-verificacao" titulo="Verificação" frase="Cada item com o que falta e onde resolver.">
        <div className="border-t border-divisor pt-4">
          <ListaDaVerificacao onde="configuracoes" />
        </div>
      </CartaoDaConfiguracao>
    </>
  );
}
