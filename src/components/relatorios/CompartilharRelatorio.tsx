import { useCallback, useEffect, useState } from 'react';
import { Copy, Loader2, Share2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { dataCurta } from '@/lib/relatoriosNaTela';
import type { RelatorioInsights } from '@/lib/insights';
import {
  api,
  compartilharRelatorio as compartilharRelatorioApi,
  desativarRelatorioCompartilhado as desativarRelatorioCompartilhadoApi,
  fetchRelatoriosCompartilhados,
  type BlocoDoRelatorio,
  type RelatorioCompartilhado,
} from '@/services/api';

// #36 (PORT-A2, e83, docs/contratos/e83-relatorio-compartilhado.md, origin/main c1b60a96 +
// 3068f231): o botão "Compartilhar com o cliente" da tela de Relatórios — gera, copia,
// lista e desativa links públicos (RPCs compartilhar_relatorio / desativar_relatorio_
// compartilhado / a leitura de relatorios_compartilhados, todas em services/api.ts).

/** Frases fixas do contrato e83. Nunca a mensagem crua do servidor. */
const FRASES: Record<string, string> = {
  papel_negado: 'Só o dono e os administradores compartilham o relatório.',
  sem_blocos: 'Escolha ao menos um bloco para compartilhar.',
  periodo_invalido: 'Informe as duas datas, com o início antes do fim.',
  validade_invalida: 'A validade vai de 1 a 90 dias.',
  recomendacoes_invalidas: 'Escolha de 1 a 10 recomendações.',
  recomendacao_invalida: 'Uma das recomendações escolhidas não pode ser compartilhada.',
  recomendacao_recusada: 'Uma recomendação cita um limite da plataforma ou o nome de um cliente. Tire-a da seleção.',
  limite_de_links: 'Você já tem 20 links ativos. Desative um para criar outro.',
  insight_indisponivel: 'Esse relatório de insights não está disponível.',
  link_nao_encontrado: 'Esse link não foi encontrado.',
};
const frase = (codigo: string) => FRASES[codigo] ?? 'Não foi possível concluir agora. Tente de novo.';

const BLOCOS: { valor: BlocoDoRelatorio; rotulo: string }[] = [
  { valor: 'resumo', rotulo: 'Resumo' },
  { valor: 'funil', rotulo: 'Funil' },
  { valor: 'trafego', rotulo: 'Tráfego' },
  { valor: 'anuncios', rotulo: 'Anúncios' },
  { valor: 'recomendacoes', rotulo: 'Recomendações' },
];

const ddmm = (d: string) => dataCurta(d).slice(0, 5);
const instante = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('pt-BR');
};

export function CompartilharRelatorio({ tenantId, periodo }: { tenantId: string; periodo: { de: string; ate: string } | null }) {
  const [aberto, setAberto] = useState(false);
  const [blocos, setBlocos] = useState<BlocoDoRelatorio[]>(['resumo', 'funil', 'trafego', 'anuncios']);
  const [insight, setInsight] = useState<RelatorioInsights | null>(null);
  const [cards, setCards] = useState<number[]>([]);
  const [validade, setValidade] = useState('30');
  const [gerando, setGerando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);
  const [links, setLinks] = useState<RelatorioCompartilhado[] | null>(null);
  const [erroLista, setErroLista] = useState<string | null>(null);
  const [desativando, setDesativando] = useState<string | null>(null);

  const lerLinks = useCallback(async () => {
    const r = await fetchRelatoriosCompartilhados();
    if ('codigo' in r) setErroLista(frase(r.codigo));
    else { setLinks(r.links); setErroLista(null); }
  }, []);

  useEffect(() => {
    if (!aberto) return;
    setLink(null);
    setErro(null);
    void lerLinks();
    // #36: as recomendações (bloco "recomendacoes") vêm do relatório de insights mais recente
    // (o mesmo lido em "O que a IA viu"); sem IA disponível, o bloco fica sem opções.
    void api.fetchInsights(tenantId, 1)
      .then((v) => { const a = v.relatorios[0]; setInsight(a && a.status === 'ok' ? a : null); })
      .catch(() => setInsight(null));
  }, [aberto, tenantId, lerLinks]);

  // Card de vendedores e card sem posição não vão (o servidor recusa).
  const opcoes = (insight?.cards ?? []).filter((c) => c.pergunta !== 'vendedores' && typeof c.posicao === 'number');
  const comRecomendacoes = blocos.includes('recomendacoes');

  const alternarBloco = (b: BlocoDoRelatorio) => setBlocos((atual) => (atual.includes(b) ? atual.filter((x) => x !== b) : [...atual, b]));
  const alternarCard = (p: number) => setCards((atual) => (atual.includes(p) ? atual.filter((x) => x !== p) : [...atual, p]));

  const gerar = async () => {
    setErro(null);
    const dias = Number(validade);
    if (blocos.length === 0) { setErro(FRASES.sem_blocos); return; }
    if (!Number.isInteger(dias) || dias < 1 || dias > 90) { setErro(FRASES.validade_invalida); return; }
    if (comRecomendacoes && (cards.length < 1 || cards.length > 10)) { setErro(FRASES.recomendacoes_invalidas); return; }
    setGerando(true);
    const r = await compartilharRelatorioApi({
      from: periodo?.de ?? null,
      to: periodo?.ate ?? null,
      blocos,
      insightId: comRecomendacoes ? insight?.id ?? null : null,
      cards: comRecomendacoes ? [...cards].sort((a, b) => a - b) : null,
      validadeDias: dias,
    });
    setGerando(false);
    if ('codigo' in r) { setErro(frase(r.codigo)); return; }
    setLink(`${window.location.origin}/r/${r.token}`);
    void lerLinks();
  };

  const copiar = async () => {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      toast.success('Link copiado.');
    } catch {
      toast.error('Não foi possível copiar. Selecione o link e copie.');
    }
  };

  const desativar = async (id: string) => {
    setDesativando(id);
    const r = await desativarRelatorioCompartilhadoApi(id);
    setDesativando(null);
    if ('codigo' in r) { toast.error(frase(r.codigo)); return; }
    void lerLinks();
  };

  const agora = Date.now();

  return (
    <>
      <Button type="button" variant="secondary" size="sm" className="gap-1.5" onClick={() => setAberto(true)} disabled={!periodo}>
        <Share2 className="size-4" aria-hidden="true" />
        Compartilhar com o cliente
      </Button>
      <Dialog open={aberto} onOpenChange={setAberto}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Compartilhar com o cliente</DialogTitle>
          </DialogHeader>
          {periodo && <p className="text-small text-text-muted">Período: {dataCurta(periodo.de)} a {dataCurta(periodo.ate)}</p>}

          {link ? (
            <div className="flex flex-col gap-2" data-testid="compartilhar-link">
              <div className="flex gap-2">
                <Input readOnly value={link} aria-label="Link do relatório" className="h-9 font-mono text-small" onFocus={(e) => e.target.select()} />
                <Button type="button" size="sm" className="gap-1.5" onClick={copiar}>
                  <Copy className="size-4" aria-hidden="true" />
                  Copiar
                </Button>
              </div>
              <p className="text-small font-bold text-warning">Guarde o link: ele não aparece de novo.</p>
              <Button type="button" variant="ghost" size="sm" onClick={() => setLink(null)}>
                Gerar outro
              </Button>
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 text-body-strong font-bold text-text">Blocos</legend>
                {BLOCOS.map((b) => (
                  <label key={b.valor} className="flex items-center gap-2 text-body text-text">
                    <Checkbox checked={blocos.includes(b.valor)} onCheckedChange={() => alternarBloco(b.valor)} />
                    {b.rotulo}
                  </label>
                ))}
              </fieldset>

              {comRecomendacoes && (
                <fieldset className="flex flex-col gap-2">
                  <legend className="mb-1 text-body-strong font-bold text-text">
                    {insight ? `Recomendações da análise de ${ddmm(insight.de)} a ${ddmm(insight.ate)}` : 'Recomendações'}
                  </legend>
                  {opcoes.length === 0 ? (
                    <p className="text-small text-text-muted">Nenhuma recomendação da IA disponível para compartilhar.</p>
                  ) : (
                    opcoes.map((c) => (
                      <label key={c.posicao} className="flex items-start gap-2 text-body text-text">
                        <Checkbox className="mt-0.5" checked={cards.includes(c.posicao as number)} onCheckedChange={() => alternarCard(c.posicao as number)} />
                        <span>{c.titulo}</span>
                      </label>
                    ))
                  )}
                </fieldset>
              )}

              <label className="flex flex-col gap-1 text-body-strong font-bold text-text">
                Validade (dias)
                <Input type="number" min={1} max={90} value={validade} onChange={(e) => setValidade(e.target.value)} className="h-9 w-28" />
              </label>

              {erro && <p role="alert" className="text-small text-danger">{erro}</p>}
              <Button type="button" className="gap-1.5" onClick={gerar} disabled={gerando || !periodo}>
                {gerando && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
                Gerar link
              </Button>
            </div>
          )}

          <div className="mt-2 flex flex-col gap-2 border-t border-divisor pt-3">
            <p className="text-body-strong font-bold text-text">Links da empresa</p>
            {erroLista && <p role="alert" className="text-small text-danger">{erroLista}</p>}
            {links && links.length === 0 && <p className="text-small text-text-muted">Nenhum link gerado ainda.</p>}
            <ul className="flex flex-col gap-2" data-testid="compartilhar-lista">
              {links?.map((l) => {
                const ativo = !l.desativadoEm && new Date(l.expiraEm).getTime() > agora;
                return (
                  <li key={l.id} className="flex items-center justify-between gap-2 rounded-tile border border-divisor p-2 text-small">
                    <div className="min-w-0 text-text-muted">
                      <p className="text-text">{l.de && l.ate ? `${dataCurta(l.de)} a ${dataCurta(l.ate)}` : 'Todo o período'}</p>
                      <p>Criado em {instante(l.criadoEm)} · vence em {instante(l.expiraEm)} · {ativo ? 'ativo' : l.desativadoEm ? 'desativado' : 'vencido'}</p>
                    </div>
                    {ativo && (
                      <Button type="button" variant="ghost" size="sm" disabled={desativando === l.id} onClick={() => desativar(l.id)}>
                        {desativando === l.id ? <Loader2 className="size-4 animate-spin" aria-hidden="true" /> : 'Desativar'}
                      </Button>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
