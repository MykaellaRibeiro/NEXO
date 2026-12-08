import { useState } from 'react';
import { Send } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { testarEnvioDoWhatsapp } from '@/services/frente/configuracoes';

// D18.3b · "Teste de envio" (owner/admin), igual a settings/ApiSettings.tsx:1099-… e
// :649-718 da origin/main: manda uma mensagem de verdade pelo canal configurado
// (`test-whatsapp-message`). O número vai no formato internacional (+55…). A recusa vira
// frase fixa: o texto da Edge não vai para a tela.
export function TesteDeEnvio({ empresa, nomeDaEmpresa }: { empresa: string; nomeDaEmpresa: string }) {
  const [telefone, setTelefone] = useState('');
  const [mensagem, setMensagem] = useState(`Olá! Esta é uma mensagem de teste do sistema ${nomeDaEmpresa}. 🚀`);
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const enviar = async () => {
    const tel = telefone.trim();
    if (!tel) return setErro('Digite o número que vai receber o teste.');
    if (!tel.startsWith('+')) return setErro('O número vai no formato internacional, com +55 (ex.: 5500000000000).');
    if (!mensagem.trim()) return setErro('Escreva a mensagem.');
    setErro(null);
    setEnviando(true);
    const r = await testarEnvioDoWhatsapp(empresa, tel, mensagem);
    setEnviando(false);
    if (r.ok) toast.success('Mensagem de teste enviada.');
    else setErro('Não deu para enviar a mensagem de teste. Confira o número e a conexão e tente de novo.');
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void enviar();
      }}
      className="flex flex-col gap-3 border-t border-divisor pt-4"
    >
      <label className="flex flex-col gap-1.5">
        <span className="text-label text-text-muted">Telefone</span>
        <Input value={telefone} onChange={(e) => setTelefone(e.target.value)} placeholder="5500000000000" inputMode="tel" autoComplete="off" className="h-10 bg-field max-md:text-[16px]" />
      </label>
      <label className="flex flex-col gap-1.5">
        <span className="text-label text-text-muted">Mensagem</span>
        <textarea
          value={mensagem}
          onChange={(e) => setMensagem(e.target.value)}
          rows={3}
          className="w-full rounded-control border border-border bg-field px-3 py-2 text-body text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-text max-md:text-[16px]"
        />
      </label>
      {erro && (
        <p role="alert" className="text-small text-danger">
          {erro}
        </p>
      )}
      <div className="flex justify-end">
        <Button type="submit" variant="secondary" carregando={enviando} disabled={enviando}>
          <Send aria-hidden="true" />
          {enviando ? 'Enviando…' : 'Enviar teste'}
        </Button>
      </div>
    </form>
  );
}
