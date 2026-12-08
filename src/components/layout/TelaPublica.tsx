import { useState, type ReactNode } from 'react';
import { MessageCircle, Sparkles, TrendingUp, Zap, type LucideIcon } from 'lucide-react';
import { LogoPrincipal } from '@/components/marca/LogoPrincipal';
import { type InputProps } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useTitulo } from '@/hooks/useTitulo';

// docs/03-FLUXO.md §2, "Painel": textos literais.
const BENEFICIOS: { Icone: LucideIcon; titulo: string; linha: string }[] = [
  { Icone: MessageCircle, titulo: 'Atendimento que nunca dorme', linha: 'IA conversa e qualifica 24/7 no WhatsApp, com a voz da sua marca.' },
  { Icone: TrendingUp, titulo: 'Pipeline que se move sozinho', linha: 'Cada conversa vira um negócio, acompanhado até o fechamento.' },
  { Icone: Zap, titulo: 'Operação em minutos', linha: 'Conecte o WhatsApp, ensine a sua IA e comece a vender no mesmo dia.' },
];

// Única caixa alta do produto (docs/04-DESIGN.md §3): a pílula do painel.
const PILULA =
  'inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1 text-label font-bold uppercase tracking-[0.14em] text-primary-text';

// docs/04-DESIGN.md §8, "Telas públicas": sem vidro, sobre --bg, uma mancha parada no canto.
function Painel() {
  return (
    <aside className="mancha-painel hidden flex-col border-r border-border px-16 py-12 lg:flex">
      <div className="flex items-center gap-3">
        <LogoPrincipal className="h-7" />
        <span className={PILULA}>Wolf Nexo · vendas autônomas</span>
      </div>
      <div className="my-auto flex max-w-[560px] flex-col gap-7 py-12">
        <span className={`${PILULA} self-start`}>
          <Sparkles className="size-3.5" aria-hidden="true" />
          Sistema operacional de receita
        </span>
        <h2 className="text-hero text-text">
          Sua operação de vendas, <em className="font-semibold text-primary-text">rodando sozinha.</em>
        </h2>
        <p className="text-h1 font-normal text-text-muted">
          Wolf Nexo é a plataforma que transforma cada conversa no WhatsApp em pipeline e fechamento, com IA que atende como o seu melhor vendedor, 24 horas por dia.
        </p>
        <ul className="flex flex-col gap-5">
          {BENEFICIOS.map(({ Icone, titulo, linha }) => (
            <li key={titulo} className="flex items-start gap-3.5">
              <span className="flex h-botao w-botao shrink-0 items-center justify-center rounded-control border border-border bg-field text-primary-text">
                <Icone className="size-[18px]" aria-hidden="true" />
              </span>
              <div className="flex flex-col gap-0.5">
                <p className="text-body-strong text-text">{titulo}</p>
                <p className="text-body text-text-muted">{linha}</p>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </aside>
  );
}

interface TelaPublicaProps {
  // Sem título só onde o FLUXO §2 não tem (conta sem empresa).
  titulo?: string;
  tituloDaAba: string | null;
  // Texto pequeno acima do título (só onde o FLUXO §2 pede).
  rotulo?: string;
  subtitulo?: string;
  rodape?: ReactNode;
  // Texto dos Termos de Uso e da Política de Privacidade (Entrar e Criar conta).
  termos?: boolean;
  children: ReactNode;
}

// Telas do docs/03-FLUXO.md §2: sem lateral. A partir de 1024 px, painel à esquerda e
// formulário à direita, separados por uma linha; abaixo, só o formulário, com a logo no topo.
export function TelaPublica({ titulo, tituloDaAba, rotulo, subtitulo, rodape, termos, children }: TelaPublicaProps) {
  useTitulo(tituloDaAba);
  return (
    <div className="min-h-[100dvh] bg-bg lg:grid lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)]">
      <Painel />
      <main className="flex min-h-[100dvh] items-center justify-center px-6 py-12 max-md:px-4">
        <div className="flex w-full max-w-[440px] flex-col gap-6">
          <LogoPrincipal className="h-7 self-start lg:hidden" />
          {titulo && (
            <div className="flex flex-col gap-2">
              {rotulo && <p className="text-label font-bold text-primary-text">{rotulo}</p>}
              <h1 className="text-display text-text">{titulo}</h1>
              {subtitulo && <p className="text-body text-text-muted">{subtitulo}</p>}
            </div>
          )}
          {children}
          {rodape && <p className="text-center text-body text-text-muted">{rodape}</p>}
          {termos && (
            <p className="mx-auto max-w-[360px] text-center text-small text-text-faint">
              Ao continuar, você concorda com os Termos de Uso e a Política de Privacidade do Wolf Nexo.
            </p>
          )}
        </div>
      </main>
    </div>
  );
}

type CampoProps = InputProps & {
  id: string;
  rotulo: string;
  icone?: LucideIcon;
  erro?: string;
  // Link à direita do rótulo (Entrar: "Esqueci a senha").
  acaoDoRotulo?: ReactNode;
  // Botão "Mostrar" / "Ocultar" dentro do campo (Entrar: Senha).
  alternarVisibilidade?: boolean;
};

// Campo das telas públicas (docs/04-DESIGN.md §8): fundo --field, ícone à esquerda, foco
// --primary-text na caixa toda. Erro em text-small --danger abaixo, ligado por aria-describedby.
export function Campo({ id, rotulo, icone: Icone, erro, acaoDoRotulo, alternarVisibilidade, type, ...input }: CampoProps) {
  const idErro = `${id}-erro`;
  const [visivel, setVisivel] = useState(false);
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-baseline justify-between gap-3">
        <Label htmlFor={id}>{rotulo}</Label>
        {acaoDoRotulo}
      </div>
      <div className="flex h-campo items-center gap-2.5 rounded-control border border-border-strong bg-field px-3.5 transition-colors duration-150 ease-out focus-within:border-primary-text focus-within:ring-1 focus-within:ring-primary-text has-[[aria-invalid=true]]:border-danger">
        {Icone && <Icone className="size-4 shrink-0 text-text-faint" aria-hidden="true" />}
        <input
          id={id}
          type={alternarVisibilidade && visivel ? 'text' : type}
          aria-invalid={erro ? true : undefined}
          aria-describedby={erro ? idErro : undefined}
          className="h-full min-w-0 flex-1 bg-transparent text-body text-text outline-none placeholder:text-text-faint"
          {...input}
        />
        {alternarVisibilidade && (
          <button
            type="button"
            onClick={() => setVisivel((v) => !v)}
            aria-controls={id}
            aria-pressed={visivel}
            className="-mr-1.5 flex h-control-sm items-center justify-center rounded-sm px-2 text-small [@media(pointer:coarse)]:h-touch [@media(pointer:coarse)]:min-w-touch text-text-muted transition-colors duration-150 ease-out hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text"
          >
            {visivel ? 'Ocultar' : 'Mostrar'}
          </button>
        )}
      </div>
      {/* A região existe antes do erro para o leitor de tela anunciar quando ele chega. */}
      <div aria-live="polite" className="empty:-mt-1.5">
        {erro && (
          <p id={idErro} className="text-small text-danger">
            {erro}
          </p>
        )}
      </div>
    </div>
  );
}

// Botão principal das telas públicas: largo, da altura do campo.
export const BOTAO_LARGO = 'mt-2 h-campo w-full';

// Sublinhado sempre: link dentro de texto não pode depender só da cor. Com toque, 40 × 40.
export const LINK =
  'rounded-sm text-primary-text underline underline-offset-4 hover:decoration-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:inline-flex [@media(pointer:coarse)]:min-h-touch [@media(pointer:coarse)]:min-w-touch [@media(pointer:coarse)]:items-center [@media(pointer:coarse)]:justify-center';

// `?next=` só vale para caminho interno: "//host" ou URL absoluta viram "/".
export function destinoSeguro(next: string | null): string {
  return next && next.startsWith('/') && !next.startsWith('//') ? next : '/';
}
