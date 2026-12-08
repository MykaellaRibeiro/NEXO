import { useEffect, useState } from 'react';
import { Megaphone } from 'lucide-react';
import { fetchAnunciosOpcoes, type OpcoesDeAnuncio } from '@/services/api';
import { SelectGroup, SelectItem, SelectLabel } from '@/components/ui/select';
import { SelectSobDemanda } from '@/components/ui/select-sob-demanda';

const TODOS = '__todos__';

/**
 * #35 (PORT-A2, e89): filtro por campanha/anúncio, igual ao `FiltroDeAnuncio.tsx` da
 * origin/main — compartilhado entre Pipeline e Contatos. As opções vêm só de
 * `fetchAnunciosOpcoes` para o período da tela; o `filtro` escolhido é opaco (devolvido
 * exatamente como veio, nunca montado nem mostrado). Se o período mudar e o escolhido não
 * estiver nas opções novas, volta a "Todos os anúncios".
 */
export function FiltroDeAnuncio({
  from,
  to,
  value,
  onChange,
  mostrarLeads = false,
  pronto = true,
  className,
}: {
  from: string | null;
  to: string | null;
  value: string | null;
  onChange: (filtro: string | null) => void;
  mostrarLeads?: boolean;
  pronto?: boolean;
  className?: string;
}) {
  const [opcoes, setOpcoes] = useState<OpcoesDeAnuncio | null>(null);

  useEffect(() => {
    if (!pronto) return;
    let cancelado = false;
    void fetchAnunciosOpcoes(from, to).then((r) => {
      if (!cancelado) setOpcoes(r.ok ? r.opcoes : null);
    });
    return () => {
      cancelado = true;
    };
  }, [from, to, pronto]);

  // Escolhido fora das opções do período atual → "Todos os anúncios".
  useEffect(() => {
    if (!opcoes || !value) return;
    const existe = opcoes.sem_anuncio.filtro === value || opcoes.campanhas.some((c) => c.filtro === value || c.anuncios.some((a) => a.filtro === value));
    if (!existe) onChange(null);
  }, [opcoes, value, onChange]);

  const rotulo = (nome: string, leads: number) => (mostrarLeads ? `${nome} (${leads})` : nome);
  const rotuloEscolhido =
    (value && [opcoes?.sem_anuncio, ...(opcoes?.campanhas ?? []), ...((opcoes?.campanhas ?? []).flatMap((c) => c.anuncios))].find((o) => o?.filtro === value)?.nome) ||
    'Todos os anúncios';

  return (
    <SelectSobDemanda value={value ?? TODOS} onValueChange={(v) => onChange(v === TODOS ? null : v)} rotulo={rotuloEscolhido} aria-label="Filtrar por anúncio" className={className} icone={<Megaphone className="size-[15px] text-primary-text" aria-hidden="true" />}>
      <SelectItem value={TODOS}>Todos os anúncios</SelectItem>
      {opcoes?.campanhas.map((c, i) => (
        <SelectGroup key={`c-${i}`}>
          {c.filtro ? <SelectItem value={c.filtro}>{rotulo(c.nome, c.leads)}</SelectItem> : <SelectLabel className="text-xs text-text-muted">{rotulo(c.nome, c.leads)}</SelectLabel>}
          {c.anuncios.filter((a) => a.filtro).map((a, j) => (
            <SelectItem key={`a-${i}-${j}`} value={a.filtro as string} className="pl-10">
              {rotulo(a.nome, a.leads)}
            </SelectItem>
          ))}
        </SelectGroup>
      ))}
      {opcoes?.sem_anuncio.filtro && <SelectItem value={opcoes.sem_anuncio.filtro}>{rotulo(opcoes.sem_anuncio.nome, opcoes.sem_anuncio.leads)}</SelectItem>}
    </SelectSobDemanda>
  );
}
