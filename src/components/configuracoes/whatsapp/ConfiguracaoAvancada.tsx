import { useEffect, useId, useState } from 'react';
import { Check, ChevronDown, Copy, Save } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import {
  lerUrlDoWebhook,
  registrarWebhookDaEvolution,
  salvarConfiguracaoDoWhatsapp,
  type ConfiguracaoDoWhatsapp,
} from '@/services/frente/configuracoes';

const ROTULO = 'text-label text-text-muted';
const CAMPO = 'h-10 bg-field max-md:text-[16px]';

type Provedor = 'zapi' | 'evolution' | 'desconhecido';
const provedorDaTela = (p: string | null): Provedor => (p === 'zapi' || p == null ? 'zapi' : p === 'evolution' ? 'evolution' : 'desconhecido');

// D18.3b · "Configuração avançada" (fechada), igual a settings/ApiSettings.tsx:781-1086 da
// origin/main: provedor (Z-API ou Evolution), os campos de cada um e a URL do webhook. As
// credenciais NUNCA voltam: a leitura traz só a presença (`tem_*`), o campo abre vazio e
// vazio quer dizer "manter a gravada"; são campos de senha, sem autocompletar, e somem da
// tela depois de salvar. Provedor que a tela não edita (cloud_api, stub) abre sem escolha
// e o salvar não toca no canal. O atendente vê tudo travado (H06); quem tranca a escrita é
// a RLS de `nina_settings`.
export function ConfiguracaoAvancada({
  empresa,
  config,
  somenteLeitura,
  aoSalvar,
}: {
  empresa: string;
  config: ConfiguracaoDoWhatsapp;
  somenteLeitura: boolean;
  aoSalvar: () => void;
}) {
  const id = useId();
  const [aberta, setAberta] = useState(false);
  const [provedor, setProvedor] = useState<Provedor>(provedorDaTela(config.provedor));
  const [zapiInstancia, setZapiInstancia] = useState(config.zapiInstanceId ?? '');
  const [zapiToken, setZapiToken] = useState('');
  const [zapiClientToken, setZapiClientToken] = useState('');
  const [evoUrl, setEvoUrl] = useState(config.evolutionBaseUrl ?? '');
  const [evoInstancia, setEvoInstancia] = useState(config.evolutionInstanceName ?? '');
  const [evoChave, setEvoChave] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [webhook, setWebhook] = useState<{ carregando: boolean; url: string | null; motivo: string | null }>({ carregando: true, url: null, motivo: null });
  const [copiado, setCopiado] = useState(false);

  // A URL é por provedor e vem do servidor: na abertura e depois de cada salvar.
  const lerWebhook = async () => {
    setWebhook((w) => ({ ...w, carregando: true }));
    const r = await lerUrlDoWebhook(empresa);
    setWebhook({ carregando: false, ...r });
  };
  useEffect(() => {
    if (aberta && !somenteLeitura) void lerWebhook();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aberta, empresa, somenteLeitura]);

  const salvar = async () => {
    if (provedor === 'evolution') {
      const faltando = [!evoUrl && 'Base URL', !evoInstancia && 'Nome da Instância', !(config.presenca.evolutionApiKey || evoChave) && 'API Key'].filter(Boolean);
      if (faltando.length) return void toast.error(`Preencha antes de salvar: ${faltando.join(', ')}.`);
    }
    setSalvando(true);
    const r = await salvarConfiguracaoDoWhatsapp(
      empresa,
      provedor === 'evolution'
        ? { provedor, evolutionBaseUrl: evoUrl, evolutionInstanceName: evoInstancia, evolutionApiKey: evoChave }
        : provedor === 'zapi'
          ? { provedor, zapiInstanceId: zapiInstancia || null, zapiToken, zapiClientToken }
          : { provedor: null },
    );
    if ('error' in r) {
      setSalvando(false);
      return void toast.error(r.error === 'forbidden' ? 'Só o responsável pela conta ou um administrador muda o WhatsApp.' : 'Não deu para salvar. Tente de novo.');
    }
    // Segredo digitado não fica na tela.
    setZapiToken('');
    setZapiClientToken('');
    setEvoChave('');
    toast.success('Configurações do WhatsApp salvas.');
    if (provedor === 'evolution') {
      const w = await registrarWebhookDaEvolution(empresa);
      if ('mensagem' in w) toast.error(w.mensagem);
      else toast.success(w.segredoGerado ? 'Webhook registrado na instância Evolution, com um segredo novo.' : 'Webhook registrado de novo na instância Evolution.');
    }
    setSalvando(false);
    void lerWebhook();
    aoSalvar();
  };

  const copiar = async () => {
    if (!webhook.url) return;
    try {
      await navigator.clipboard.writeText(webhook.url);
      setCopiado(true);
      window.setTimeout(() => setCopiado(false), 2000);
    } catch {
      /* sem permissão: a URL está no campo */
    }
  };

  const configurado = (gravado: boolean) =>
    gravado ? <span className="ml-1.5 text-small font-normal text-text-faint">· gravado, preencha só para trocar</span> : null;

  return (
    <section aria-labelledby={`${id}-titulo`} className="vidro flex flex-col rounded-panel p-5">
      <h2 id={`${id}-titulo`}>
        <button
          type="button"
          aria-expanded={aberta}
          aria-controls={`${id}-conteudo`}
          onClick={() => setAberta((a) => !a)}
          className="flex w-full items-center justify-between gap-3 rounded-control text-left text-body-strong text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text [@media(pointer:coarse)]:min-h-touch"
        >
          Configuração avançada
          <ChevronDown className={cn('size-4 shrink-0 text-text-faint transition-transform duration-150 ease-out', aberta && 'rotate-180')} aria-hidden="true" />
        </button>
      </h2>
      {aberta && (
        <form
          id={`${id}-conteudo`}
          autoComplete="off"
          onSubmit={(e) => {
            e.preventDefault();
            if (!somenteLeitura) void salvar();
          }}
          className="mt-4 flex flex-col gap-4 border-t border-divisor pt-4"
        >
          <fieldset disabled={somenteLeitura || salvando} className="flex flex-col gap-4">
            {somenteLeitura && <p className="text-small text-text-muted">Só o responsável pela conta ou um administrador muda estes dados.</p>}
            <label className="flex flex-col gap-1.5">
              <span className={ROTULO}>Provedor</span>
              <select
                value={provedor === 'desconhecido' ? '' : provedor}
                onChange={(e) => setProvedor(e.target.value as Provedor)}
                className="h-10 rounded-control border border-border bg-field px-3 text-body text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text disabled:opacity-60 max-md:text-[16px]"
              >
                {provedor === 'desconhecido' && (
                  <option value="" disabled>
                    Selecione…
                  </option>
                )}
                <option value="zapi">Z-API</option>
                <option value="evolution">Evolution API (auto-hospedada)</option>
              </select>
              {provedor === 'desconhecido' && <span className="text-small text-text-faint">O provedor gravado ({config.provedor}) não se edita aqui; salvar não muda o canal.</span>}
            </label>

            {provedor === 'zapi' && (
              <>
                <details className="text-small text-text-muted">
                  <summary className="cursor-pointer font-bold text-primary-text">Como obter as credenciais da Z-API?</summary>
                  <ol className="mt-2 list-decimal pl-5">
                    <li>Acesse o painel da Z-API.</li>
                    <li>Crie uma instância e copie o ID da Instância.</li>
                    <li>Gere um Token para a instância.</li>
                    <li>Em "Webhook", configure a URL abaixo e o Client Token (opcional).</li>
                  </ol>
                </details>
                <label className="flex flex-col gap-1.5">
                  <span className={ROTULO}>ID da Instância</span>
                  <Input value={zapiInstancia} onChange={(e) => setZapiInstancia(e.target.value)} autoComplete="off" spellCheck={false} className={CAMPO} />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className={ROTULO}>
                    Token{configurado(config.presenca.zapiToken)}
                  </span>
                  <Input type="password" value={zapiToken} onChange={(e) => setZapiToken(e.target.value)} autoComplete="off" spellCheck={false} placeholder={config.presenca.zapiToken ? 'Mantém o token gravado' : ''} className={CAMPO} />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className={ROTULO}>
                    Client Token (webhook){configurado(config.presenca.zapiClientToken)}
                  </span>
                  <Input type="password" value={zapiClientToken} onChange={(e) => setZapiClientToken(e.target.value)} autoComplete="off" spellCheck={false} placeholder={config.presenca.zapiClientToken ? 'Mantém o token gravado' : 'Opcional'} className={CAMPO} />
                </label>
                {!somenteLeitura && !webhook.carregando && (
                  <div className="flex flex-col gap-1.5">
                    <span className={ROTULO}>URL do Webhook</span>
                    {webhook.url ? (
                      <div className="flex gap-2">
                        <Input readOnly value={webhook.url} aria-label="URL do Webhook" className={cn(CAMPO, 'font-mono text-small')} />
                        <Button type="button" variant="secondary" onClick={() => void copiar()}>
                          {copiado ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
                          {copiado ? 'Copiada' : 'Copiar'}
                        </Button>
                      </div>
                    ) : (
                      <p className="text-small text-text-muted">{webhook.motivo ?? 'Não foi possível carregar a URL do webhook agora.'}</p>
                    )}
                  </div>
                )}
              </>
            )}

            {provedor === 'evolution' && (
              <>
                <label className="flex flex-col gap-1.5">
                  <span className={ROTULO}>Base URL</span>
                  {/* Sem espaços e sem barra final: a Edge concatena com /webhook/set/… */}
                  <Input
                    value={evoUrl}
                    onChange={(e) => setEvoUrl(e.target.value.trim().replace(/\/+$/, ''))}
                    placeholder="https://evolution.seu-dominio.com"
                    autoComplete="off"
                    spellCheck={false}
                    inputMode="url"
                    className={CAMPO}
                  />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className={ROTULO}>Nome da Instância</span>
                  {/* Sem trim: a Evolution aceita nome com espaço. */}
                  <Input value={evoInstancia} onChange={(e) => setEvoInstancia(e.target.value)} placeholder="Minha Empresa" autoComplete="off" spellCheck={false} className={CAMPO} />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className={ROTULO}>
                    API Key{configurado(config.presenca.evolutionApiKey)}
                  </span>
                  <Input type="password" value={evoChave} onChange={(e) => setEvoChave(e.target.value)} autoComplete="off" spellCheck={false} placeholder={config.presenca.evolutionApiKey ? 'Mantém a chave gravada' : ''} className={CAMPO} />
                </label>
              </>
            )}
          </fieldset>
          {!somenteLeitura && (
            <div className="flex justify-end">
              <Button type="submit" variant="primary" carregando={salvando} disabled={salvando}>
                <Save aria-hidden="true" />
                {salvando ? 'Salvando…' : 'Salvar e reconfigurar webhook'}
              </Button>
            </div>
          )}
        </form>
      )}
    </section>
  );
}
