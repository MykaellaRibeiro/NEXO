import { useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { previaDoModelo } from '@/lib/apiOficialNaTela';
import { cn } from '@/lib/utils';
import { api, type ModeloAprovado, type ModeloParaEnviar } from '@/services/api';

const CAMPO =
  'h-10 w-full rounded-control border border-border bg-field px-3 text-body text-text placeholder:text-text-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:text-[16px]';

// F103 · "Enviar modelo de mensagem" (API oficial, fora da janela de 24h), igual a
// inbox/EnviarModeloDialog.tsx da origin/main (b421d47): os modelos APROVADOS da empresa
// (`api.listarModelosAprovados`, Edge `whatsapp-templates`), as variáveis {{1}}..{{n}}, a
// prévia e o envio pelo "Enviar" de sempre com o modelo (o sender monta o texto final no
// servidor). Modelo com variável fora do corpo (`suportado: false`) aparece, mas não se
// escolhe. Carregado só quando abre (a rota do Atendimento está perto de 150 KB).
export default function ModalDoModelo({
  aberto,
  aoFechar,
  aoEnviar,
}: {
  aberto: boolean;
  aoFechar: () => void;
  aoEnviar: (previa: string, modelo: ModeloParaEnviar) => Promise<void> | void;
}) {
  const [lista, setLista] = useState<{ carga: 'carregando' } | { carga: 'erro'; mensagem: string } | { carga: 'pronto'; modelos: ModeloAprovado[] }>({ carga: 'carregando' });
  const [tentativa, setTentativa] = useState(0);
  const [escolhido, setEscolhido] = useState<ModeloAprovado | null>(null);
  const [variaveis, setVariaveis] = useState<string[]>([]);
  const [enviando, setEnviando] = useState(false);

  useEffect(() => {
    if (!aberto) return;
    let vivo = true;
    setLista({ carga: 'carregando' });
    setEscolhido(null);
    setVariaveis([]);
    api.listarModelosAprovados().then((r) => {
      if (!vivo) return;
      setLista('mensagem' in r ? { carga: 'erro', mensagem: r.mensagem } : { carga: 'pronto', modelos: r.modelos });
    });
    return () => {
      vivo = false;
    };
  }, [aberto, tentativa]);

  const escolher = (m: ModeloAprovado) => {
    setEscolhido(m);
    setVariaveis(Array.from({ length: m.variaveis }, () => ''));
  };
  const faltaVariavel = variaveis.some((v) => !v.trim());
  const previa = escolhido ? previaDoModelo(escolhido.texto, variaveis) : '';

  const enviar = async () => {
    if (!escolhido || faltaVariavel || enviando) return;
    setEnviando(true);
    try {
      await aoEnviar(previa, { nome: escolhido.nome, idioma: escolhido.idioma, variaveis: variaveis.map((v) => v.trim()) });
      aoFechar();
    } finally {
      setEnviando(false);
    }
  };

  return (
    <Dialog open={aberto} onOpenChange={(a) => !a && !enviando && aoFechar()}>
      <DialogContent className="sm:max-w-modal-md">
        <DialogTitle>Enviar modelo de mensagem</DialogTitle>
        <DialogDescription>Fora da janela de 24h, o WhatsApp só aceita modelo aprovado pela Meta.</DialogDescription>

        {lista.carga === 'carregando' && (
          <ul aria-busy="true" aria-label="Carregando os modelos" className="flex flex-col gap-2">
            {[0, 1, 2].map((i) => (
              <li key={i} className="h-16 animate-pulse rounded-tile bg-surface-hover" />
            ))}
          </ul>
        )}
        {lista.carga === 'erro' && (
          <div role="alert" className="flex flex-wrap items-center gap-3">
            <p className="text-body text-text-muted">{lista.mensagem}</p>
            <Button variant="secondary" size="sm" onClick={() => setTentativa((n) => n + 1)}>
              Tentar de novo
            </Button>
          </div>
        )}
        {lista.carga === 'pronto' && lista.modelos.length === 0 && <p className="text-body text-text-muted">Nenhum modelo aprovado nesta conta.</p>}

        {lista.carga === 'pronto' && !escolhido && lista.modelos.length > 0 && (
          <ul aria-label="Modelos aprovados" className="flex max-h-[min(22rem,50vh)] flex-col gap-2 overflow-y-auto">
            {lista.modelos.map((m) => (
              <li key={`${m.nome}-${m.idioma}`}>
                <button
                  type="button"
                  disabled={!m.suportado}
                  onClick={() => escolher(m)}
                  className={cn(
                    'flex w-full flex-col gap-1 rounded-tile border border-divisor bg-field p-3 text-left transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text',
                    m.suportado ? 'hover:border-border-strong hover:bg-surface-hover' : 'cursor-not-allowed opacity-60',
                  )}
                >
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <span className="break-all text-body-strong text-text">{m.nome}</span>
                    <span className="text-small text-text-faint">
                      {m.idioma} · {m.categoria}
                    </span>
                  </span>
                  <span className="whitespace-pre-wrap break-words text-small text-text-muted">{m.texto}</span>
                  {!m.suportado && <span className="text-small text-warning">Tem variável fora do texto (cabeçalho ou botão): ainda não dá para enviar daqui.</span>}
                </button>
              </li>
            ))}
          </ul>
        )}

        {escolhido && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void enviar();
            }}
            className="flex flex-col gap-3"
          >
            <p className="break-all text-body-strong text-text">{escolhido.nome}</p>
            {variaveis.map((v, i) => (
              <label key={i} className="flex flex-col gap-1.5">
                <span className="text-label text-text-muted">{`Variável {{${i + 1}}}`}</span>
                <input
                  autoFocus={i === 0}
                  value={v}
                  onChange={(e) => setVariaveis((atual) => atual.map((x, j) => (j === i ? e.target.value : x)))}
                  className={CAMPO}
                />
              </label>
            ))}
            <div className="flex flex-col gap-1.5">
              <span className="text-label text-text-muted">Prévia</span>
              <p aria-label="Prévia do modelo" className="whitespace-pre-wrap break-words rounded-tile border border-divisor bg-field p-3 text-body text-text">
                {previa}
              </p>
            </div>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-between">
              <Button type="button" variant="ghost" disabled={enviando} onClick={() => setEscolhido(null)}>
                <ArrowLeft aria-hidden="true" />
                Outro modelo
              </Button>
              <Button type="submit" variant="primary" carregando={enviando} disabled={faltaVariavel || enviando}>
                {enviando ? 'Enviando…' : 'Enviar'}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
