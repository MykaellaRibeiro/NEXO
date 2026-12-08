import { useEffect, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { TEXTO_DO_PAREAMENTO } from '@/lib/textoDoPareamento';

export type ResultadoDoCodigo = { code: string } | { falhou: 'numero' | 'outro' } | null;

// docs/03-FLUXO.md §4 (número recusado) e §16, "outro" (falha sem causa conhecida).
const TEXTO_DA_FALHA = {
  numero: 'Confira o número: DDD + celular, só números.',
  outro: 'Não deu certo. Tente de novo; se continuar, avise a Wolf.',
} as const;

// docs/03-FLUXO.md §4, "Conectar com código". `gerar` devolve o código, a falha
// local, ou null quando o Passo 1 já tratou (conectou, número em uso, servidor fora).
export function CodigoDePareamento({ gerar }: { gerar: (numero: string) => Promise<ResultadoDoCodigo> }) {
  const [numero, setNumero] = useState('');
  const [gerando, setGerando] = useState(false);
  const [codigo, setCodigo] = useState<string | null>(null);
  const [falhou, setFalhou] = useState<'numero' | 'outro' | null>(null);
  const [copiado, setCopiado] = useState(false);

  // "Copiado" por 2 s (docs/03-FLUXO.md §4).
  useEffect(() => {
    if (!copiado) return;
    const t = window.setTimeout(() => setCopiado(false), 2000);
    return () => window.clearTimeout(t);
  }, [copiado]);

  const copiar = async () => {
    if (!codigo) return;
    try {
      await navigator.clipboard.writeText(codigo);
      setCopiado(true);
    } catch {
      /* sem permissão de área de transferência: o código continua na tela */
    }
  };

  const aoEnviar = async (e: FormEvent) => {
    e.preventDefault();
    if (!numero.trim()) return;
    setGerando(true);
    setFalhou(null);
    setCopiado(false);
    const r = await gerar(numero.trim());
    setGerando(false);
    if (r && 'code' in r) setCodigo(r.code);
    else if (r && 'falhou' in r) setFalhou(r.falhou);
  };

  return (
    <div className="flex flex-col gap-4">
      <form noValidate onSubmit={aoEnviar} className="flex flex-wrap items-end gap-3">
        <div className="flex min-w-[220px] flex-1 flex-col gap-1.5">
          <Label htmlFor="numero-pareamento">Número do WhatsApp (com DDD)</Label>
          <Input
            id="numero-pareamento"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            value={numero}
            onChange={(e) => setNumero(e.target.value)}
          />
        </div>
        <Button type="submit" variant="secondary" carregando={gerando} disabled={!numero.trim()}>
          Gerar código
        </Button>
      </form>
      <div aria-live="polite" className="empty:hidden">
        {falhou && <p className="text-small text-danger">{TEXTO_DA_FALHA[falhou]}</p>}
        {codigo && !falhou && (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <p className="font-mono text-display tracking-[0.12em] text-text">{codigo}</p>
              <Button type="button" variant="secondary" size="sm" onClick={() => void copiar()}>
                {copiado ? 'Copiado' : 'Copiar'}
              </Button>
            </div>
            {/* F69: a frase da main, sem nenhum dígito do telefone. */}
            <p className="text-body text-text-muted">{TEXTO_DO_PAREAMENTO}</p>
          </div>
        )}
      </div>
    </div>
  );
}
