import { useEffect, useState, type FormEvent } from 'react';
import { Download, FileSpreadsheet, Loader2 } from 'lucide-react';
import { CartaoDaConfiguracao } from '@/components/configuracoes/PecasDaConfiguracao';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { COLUNAS_DO_MODELO, nomeDoArquivoDoCatalogo } from '@/lib/catalogoPlanilha';
import { cn } from '@/lib/utils';
import type { CatalogSource, CatalogSyncResult } from '@/services/api';
import { baixarCatalogoEmCsv, lerFonteDoCatalogo, salvarLinkDaPlanilha, sincronizarCatalogo } from '@/services/frente/catalogo';

// D31b · a planilha do catálogo, igual à parte B de settings/CatalogSettings.tsx da
// origin/main (contrato em docs/provas/CATALOGO-CSV.md seção 5): salvar o link do Google
// Planilhas publicado como CSV, Testar (lê e mostra a amostra, sem gravar), Sincronizar agora
// e Baixar o catálogo atual no formato do modelo. Montado uma vez por empresa (o pai usa
// `key`). O link nunca vai para log nem para aviso; quem tranca a escrita é o banco e a Edge.

const FORMATO: Record<string, string> = { csv: 'planilha (CSV)', json: 'JSON (integração)' };
const precoBRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

type Fonte = { carga: 'carregando' } | { carga: 'erro' } | { carga: 'pronto'; fonte: CatalogSource | null };
type Retorno = { trigger: 'test' | 'manual'; resultado: CatalogSyncResult } | { trigger: 'test' | 'manual'; mensagem: string };
type Ocupado = 'salvar' | 'test' | 'manual' | 'baixar' | null;

export function PlanilhaDoCatalogo({ empresa, fuso, aoSincronizar }: { empresa: string; fuso: string | null; aoSincronizar: () => void }) {
  const [fonte, setFonte] = useState<Fonte>({ carga: 'carregando' });
  const [link, setLink] = useState('');
  const [ocupado, setOcupado] = useState<Ocupado>(null);
  const [aviso, setAviso] = useState<{ erro: boolean; texto: string } | null>(null);
  const [retorno, setRetorno] = useState<Retorno | null>(null);

  useEffect(() => {
    let vivo = true;
    lerFonteDoCatalogo(empresa).then((r) => {
      if (!vivo) return;
      if (!r.ok) return setFonte({ carga: 'erro' });
      setFonte({ carga: 'pronto', fonte: r.fonte });
      setLink(r.fonte?.sourceUrl ?? '');
    });
    return () => {
      vivo = false;
    };
  }, [empresa]);

  const salvo = fonte.carga === 'pronto' ? fonte.fonte : null;
  const linkAlterado = link.trim() !== (salvo?.sourceUrl ?? '');
  const podeRodar = !!salvo?.sourceUrl && !linkAlterado && !ocupado;

  const salvarLink = async (e: FormEvent) => {
    e.preventDefault();
    if (!link.trim() || !linkAlterado || ocupado) return;
    setOcupado('salvar');
    setAviso(null);
    const r = await salvarLinkDaPlanilha(empresa, link);
    if ('mensagem' in r) {
      setOcupado(null);
      return setAviso({ erro: true, texto: r.mensagem });
    }
    const f = await lerFonteDoCatalogo(empresa);
    setOcupado(null);
    setRetorno(null);
    if (f.ok) {
      setFonte({ carga: 'pronto', fonte: f.fonte });
      setLink(f.fonte?.sourceUrl ?? '');
    }
    setAviso({ erro: false, texto: 'Link salvo. Teste antes de sincronizar.' });
  };

  const sincronizar = async (trigger: 'test' | 'manual') => {
    setOcupado(trigger);
    setAviso(null);
    setRetorno(null);
    const r = await sincronizarCatalogo(empresa, trigger);
    setRetorno('resultado' in r ? { trigger, resultado: r.resultado } : { trigger, mensagem: r.mensagem });
    setOcupado(null);
    if (trigger === 'manual') aoSincronizar();
  };

  const baixar = async () => {
    setOcupado('baixar');
    setAviso(null);
    const r = await baixarCatalogoEmCsv(empresa);
    setOcupado(null);
    if ('mensagem' in r) return setAviso({ erro: true, texto: r.mensagem });
    // BOM para o Excel abrir os acentos certos; o leitor da planilha aceita com ou sem.
    const url = URL.createObjectURL(new Blob(['﻿' + r.csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = nomeDoArquivoDoCatalogo(new Date(), fuso);
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1_000);
  };

  const girando = (o: Ocupado) => ocupado === o && <Loader2 className="animate-spin" aria-hidden="true" />;

  return (
    <CartaoDaConfiguracao Icone={FileSpreadsheet} idTitulo="cat-planilha" titulo="Planilha" frase="A IA lê o catálogo de uma planilha do Google publicada como CSV.">
      <div className="flex flex-col gap-4 border-t border-divisor pt-4" data-testid="catalogo-planilha">
        <div className="flex max-w-[72ch] flex-col gap-2 text-body text-text-muted">
          <p>
            Primeira linha com as colunas, nesta ordem: <span className="font-mono text-small text-text">{COLUNAS_DO_MODELO.join(', ')}</span>. Uma linha por
            produto: preço como 59,90 (ou vazio), ativo como sim ou não, foto como o link https da imagem (ou vazio, sem foto).
          </p>
          <p>
            Para publicar: no Google Planilhas, Arquivo → Compartilhar → Publicar na web → escolha a aba e “Valores separados por vírgula (.csv)” → Publicar.
            Cole aqui o link gerado. “Baixar catálogo atual” já sai no formato do modelo.
          </p>
        </div>

        <form onSubmit={salvarLink} className="flex flex-wrap items-center gap-2">
          <Input
            type="url"
            inputMode="url"
            value={link}
            onChange={(e) => setLink(e.target.value)}
            placeholder="https://docs.google.com/spreadsheets/d/e/…/pub?output=csv"
            aria-label="Link da planilha (CSV)"
            autoComplete="off"
            spellCheck={false}
            disabled={fonte.carga === 'carregando'}
            className="h-10 min-w-0 flex-[1_1_320px] bg-field font-mono text-small max-md:text-[16px]"
          />
          <Button type="submit" variant="secondary" disabled={!link.trim() || !linkAlterado || !!ocupado}>
            {girando('salvar')}
            Salvar link
          </Button>
        </form>
        <p className="-mt-2 text-small text-text-muted" data-testid="catalogo-fonte">
          {fonte.carga === 'carregando' && 'Lendo o link salvo…'}
          {fonte.carga === 'erro' && 'Não foi possível ler o link salvo.'}
          {fonte.carga === 'pronto' && (salvo?.sourceUrl ? `Formato salvo: ${FORMATO[salvo.format ?? ''] ?? salvo.format ?? '—'}` : 'Nenhum link salvo.')}
          {salvo?.sourceUrl && linkAlterado ? ' · Salve o link antes de testar.' : ''}
        </p>

        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={!podeRodar} onClick={() => void sincronizar('test')}>
            {girando('test')}
            Testar
          </Button>
          <Button variant="secondary" disabled={!podeRodar} onClick={() => void sincronizar('manual')}>
            {girando('manual')}
            Sincronizar agora
          </Button>
          <Button variant="ghost" disabled={!!ocupado} onClick={() => void baixar()}>
            {ocupado === 'baixar' ? <Loader2 className="animate-spin" aria-hidden="true" /> : <Download aria-hidden="true" />}
            Baixar catálogo atual
          </Button>
        </div>

        <div aria-live="polite" className="flex flex-col gap-3 empty:hidden">
          {aviso && (
            <p role={aviso.erro ? 'alert' : 'status'} className={cn('text-body', aviso.erro ? 'text-danger' : 'text-text')}>
              {aviso.texto}
            </p>
          )}
          {retorno && <RetornoDaLeitura retorno={retorno} />}
        </div>
      </div>
    </CartaoDaConfiguracao>
  );
}

function RetornoDaLeitura({ retorno }: { retorno: Retorno }) {
  if ('mensagem' in retorno || retorno.resultado.status === 'error')
    return (
      <p role="alert" className="text-body text-danger" data-testid="catalogo-retorno">
        {'mensagem' in retorno ? retorno.mensagem : (retorno.resultado.errorMessage ?? 'A leitura falhou.')}
      </p>
    );
  const r = retorno.resultado;
  if (retorno.trigger === 'manual')
    return (
      <p role="status" className="text-body text-text" data-testid="catalogo-retorno">
        Sincronizado: {r.itemsReceived ?? 0} lidos · {r.itemsUpserted ?? 0} gravados · {r.itemsDeactivated ?? 0} desativados · {r.itemsIgnored ?? 0} ignorados
      </p>
    );
  const ignoradas = r.itemsIgnored ?? 0;
  return (
    <div className="flex flex-col gap-3" data-testid="catalogo-retorno">
      <p role="status" className="text-body text-text">
        Teste ok, nada foi gravado: {r.itemsReceived ?? 0} produtos lidos · {ignoradas} linhas ignoradas
      </p>
      {r.sample.length > 0 && (
        <div className="overflow-x-auto rounded-control border border-border">
          <table className="w-full border-collapse text-body" data-testid="catalogo-amostra">
            <thead>
              <tr className="bg-field text-left text-[11px] font-bold uppercase tracking-[0.06em] text-text-faint">
                <th scope="col" className="px-3 py-2">Código</th>
                <th scope="col" className="px-3 py-2">Nome</th>
                <th scope="col" className="px-3 py-2 text-right">Preço</th>
                <th scope="col" className="px-3 py-2">Categoria</th>
                <th scope="col" className="px-3 py-2">Ativo</th>
              </tr>
            </thead>
            <tbody>
              {r.sample.map((i) => (
                <tr key={i.externalId} className="border-t border-divisor">
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-small text-text-muted">{i.externalId}</td>
                  <td className="px-3 py-2 text-text">{i.name}</td>
                  <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums text-text">{i.price == null ? '—' : precoBRL.format(i.price)}</td>
                  <td className="px-3 py-2 text-text-muted">{i.category ?? '—'}</td>
                  <td className="px-3 py-2 text-text-muted">{i.active === false ? 'não' : 'sim'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {r.ignoredRows.length > 0 && (
        <div className="flex flex-col gap-1">
          <p className="text-label text-text-muted">Linhas ignoradas</p>
          <ul className="flex flex-col gap-0.5 text-small text-text-muted" data-testid="catalogo-ignoradas">
            {r.ignoredRows.map((l) => (
              <li key={l.linha}>
                Linha {l.linha}: {l.motivo}
              </li>
            ))}
          </ul>
          {ignoradas > r.ignoredRows.length && <p className="text-small text-text-faint">e mais {ignoradas - r.ignoredRows.length}</p>}
        </div>
      )}
    </div>
  );
}
