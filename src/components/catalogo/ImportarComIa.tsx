import { useEffect, useRef, useState } from 'react';
import { Download, FileText, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { lerComoBase64 } from '@/lib/arquivo';
import { nomeDoArquivoDoCatalogo } from '@/lib/catalogoPlanilha';
import { csvDoModelo, linhasDaIa, problemaDoPdf, type LinhaDaIa } from '@/lib/importarComIaTela';
import { cn } from '@/lib/utils';
import { importarPdfComIa } from '@/services/frente/catalogo';

// D31c · "Importar com IA", igual a settings/ImportarComIa.tsx da origin/main (Edge
// `catalog-ai-import`): o PDF do catálogo (até 30 páginas e 15 MB) → as linhas que a IA
// extraiu, as de conferir em destaque → "Baixar CSV" no modelo de 7 colunas, para colar na
// planilha. NADA é gravado no catálogo. Carregado só ao abrir (Catalogo.tsx) e montado uma vez
// por empresa. O PDF e o CSV nunca vão para log nem aviso.

type Resultado = { linhas: LinhaDaIa[]; itens: number; conferir: number; descartados: number; aviso: string | null };

export default function ImportarComIa({ empresa, fuso }: { empresa: string; fuso: string | null }) {
  const [arquivo, setArquivo] = useState<File | null>(null);
  const [lendo, setLendo] = useState(false);
  const [resultado, setResultado] = useState<Resultado | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  // Saiu da tela (ou trocou de empresa, o pai remonta): a resposta em voo é descartada.
  const vivo = useRef(true);
  useEffect(() => {
    vivo.current = true;
    return () => {
      vivo.current = false;
    };
  }, []);

  const ler = async () => {
    const problema = arquivo ? problemaDoPdf(arquivo) : 'Escolha o PDF do catálogo.';
    setResultado(null);
    if (problema) return setErro(problema);
    setErro(null);
    setLendo(true);
    let base64: string;
    try {
      base64 = await lerComoBase64(arquivo as File);
    } catch {
      if (!vivo.current) return;
      setLendo(false);
      return setErro('Não foi possível ler o arquivo escolhido.');
    }
    const r = await importarPdfComIa(empresa, base64);
    if (!vivo.current) return;
    setLendo(false);
    if ('mensagem' in r) setErro(r.mensagem);
    else setResultado({ linhas: linhasDaIa(r.csv), itens: r.itens, conferir: r.conferir, descartados: r.descartados, aviso: r.aviso });
  };

  const baixar = () => {
    if (!resultado) return;
    // BOM para o Excel abrir os acentos certos; o leitor da planilha aceita com ou sem.
    const url = URL.createObjectURL(new Blob(['﻿' + csvDoModelo(resultado.linhas)], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = nomeDoArquivoDoCatalogo(new Date(), fuso).replace(/^catalogo-/, 'catalogo-ia-');
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  };

  return (
    <div className="flex flex-col gap-4" data-testid="catalogo-ia">
      <p className="max-w-[72ch] text-body text-text-muted">
        Envie o catálogo em PDF (até 30 páginas e 15 MB). A IA monta a planilha modelo para você conferir e colar na planilha. Nada é gravado no catálogo.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {/* O campo nativo fica escondido (o rótulo dele sairia na língua do navegador): o
            "Escolher PDF" é o rótulo que abre o seletor, com foco visível pelo campo. */}
        <label className="inline-flex h-botao cursor-pointer items-center gap-2 rounded-control border border-border-strong bg-surface px-4 text-body font-semibold text-text transition-colors duration-150 ease-out hover:bg-surface-hover has-[:disabled]:pointer-events-none has-[:disabled]:opacity-50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary-text">
          <input
            type="file"
            accept="application/pdf,.pdf"
            aria-label="PDF do catálogo"
            disabled={lendo}
            onChange={(e) => {
              setArquivo(e.target.files?.[0] ?? null);
              setErro(null);
            }}
            className="sr-only"
          />
          Escolher PDF
        </label>
        <span className="min-w-0 max-w-full truncate text-body text-text-muted">{arquivo ? arquivo.name : 'Nenhum arquivo escolhido'}</span>
        <Button variant="secondary" disabled={!arquivo || lendo} onClick={() => void ler()}>
          {lendo ? <Loader2 className="animate-spin" aria-hidden="true" /> : <FileText aria-hidden="true" />}
          Ler PDF
        </Button>
      </div>

      <div aria-live="polite" className="flex flex-col gap-3 empty:hidden">
        {lendo && (
          <p role="status" className="text-body text-text-muted">
            Lendo com IA… pode levar até 2 minutos.
          </p>
        )}
        {erro && (
          <p role="alert" className="text-body text-danger">
            {erro}
          </p>
        )}
        {resultado && (
          <div className="flex flex-col gap-3" data-testid="catalogo-ia-resultado">
            <p role="status" className="text-body text-text">
              {resultado.itens} {resultado.itens === 1 ? 'produto' : 'produtos'} · {resultado.conferir} para conferir
              {resultado.descartados > 0 ? ` · ${resultado.descartados} descartados` : ''}
            </p>
            {resultado.aviso && <p className="text-body text-warning">{resultado.aviso}</p>}
            <p className="rounded-control bg-warning-soft px-3 py-2 text-body text-text" data-testid="catalogo-ia-aviso-foto">
              Atenção: a IA não traz foto. Colar estas linhas sobre produtos que já existem apaga a foto deles, porque a coluna foto vem vazia.
            </p>
            <div className="overflow-x-auto rounded-control border border-border">
              <table className="w-full border-collapse text-body" data-testid="catalogo-ia-tabela">
                <thead>
                  <tr className="bg-field text-left text-[11px] font-bold uppercase tracking-[0.06em] text-text-faint">
                    <th scope="col" className="px-3 py-2">Código</th>
                    <th scope="col" className="px-3 py-2">Nome</th>
                    <th scope="col" className="px-3 py-2 text-right">Preço</th>
                    <th scope="col" className="px-3 py-2">Categoria</th>
                    <th scope="col" className="px-3 py-2">Ativo</th>
                    <th scope="col" className="px-3 py-2">Conferir</th>
                  </tr>
                </thead>
                <tbody>
                  {resultado.linhas.map((l, i) => (
                    <tr key={`${l.codigo}-${i}`} data-conferir={l.conferir ? 'sim' : 'nao'} className={cn('border-t border-divisor', l.conferir && 'bg-warning-soft')}>
                      <td className="whitespace-nowrap px-3 py-2 font-mono text-small text-text-muted">{l.codigo}</td>
                      <td className="px-3 py-2 text-text">{l.nome}</td>
                      <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-text">{l.preco || '—'}</td>
                      <td className="px-3 py-2 text-text-muted">{l.categoria || '—'}</td>
                      <td className="px-3 py-2 text-text-muted">{l.ativo || '—'}</td>
                      <td className="px-3 py-2 text-small font-semibold text-warning">{l.conferir}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div>
              <Button variant="secondary" onClick={baixar} disabled={resultado.linhas.length === 0}>
                <Download aria-hidden="true" />
                Baixar CSV
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
