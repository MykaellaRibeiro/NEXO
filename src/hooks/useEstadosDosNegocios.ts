import { useCallback, useEffect, useRef, useState } from 'react';
import type { EstadoDoNegocio } from '@/lib/estadoDoNegocio';
import { lerEstadosDosNegocios } from '@/services/frente/atendimento';

const VAZIO: ReadonlyMap<string, EstadoDoNegocio | null> = new Map();

/**
 * #47 (e75): estado do negócio MAIS RECENTE dos contatos da lista do Atendimento (etiqueta
 * Ganho/Perdido). Pede uma vez por conjunto de contatos (a `chave`, ids ordenados). No mapa: o
 * estado; `null` = o servidor respondeu sem estado (sem negócio, ou o agent não vê); ausente =
 * ainda não respondido. Falha na leitura: fica o que estava (sem etiqueta = sem negócio).
 * Igual a src/hooks/useEstadoDosNegocios.ts da origin/main, sem o canal `postgres_changes` de
 * `deals`/`conversations`: este front relê a lista pelo mesmo caminho único de sempre
 * (`assinarAtendimento`/`relerLista`, D23.1), não por um canal próprio; `marcar` cobre a tela
 * atualizar na hora quando ELA MESMA fecha o negócio (painel do lead, F155): `recarregar` pede
 * de novo SÓ aquele contato (com o motivo certo, da RPC — não um texto otimista) mesmo sem o
 * conjunto de ids ter mudado.
 */
export function useEstadosDosNegocios(
  tenantId: string | null,
  contactIds: readonly (string | null | undefined)[],
): { estados: ReadonlyMap<string, EstadoDoNegocio | null>; recarregar: (contactId: string) => void } {
  const [lido, setLido] = useState<{ tenantId: string; estados: Map<string, EstadoDoNegocio | null> } | null>(null);
  const pedidos = useRef<{ tenantId: string | null; chave: string }>({ tenantId: null, chave: '' });
  const empresaAtual = useRef(tenantId);
  empresaAtual.current = tenantId;
  const chave = [...new Set(contactIds.filter((id): id is string => !!id))].sort().join(',');

  const gravar = useCallback((t: string, novos: Iterable<[string, EstadoDoNegocio | null]>) => {
    if (t !== empresaAtual.current) return;
    setLido((ant) => {
      const prox = new Map(ant && ant.tenantId === t ? ant.estados : undefined);
      for (const [id, e] of novos) prox.set(id, e);
      return { tenantId: t, estados: prox };
    });
  }, []);

  useEffect(() => {
    if (!tenantId || !chave) return;
    if (pedidos.current.tenantId === tenantId && pedidos.current.chave === chave) return;
    pedidos.current = { tenantId, chave };
    const ids = chave.split(',');
    void lerEstadosDosNegocios(tenantId, ids).then((r) => {
      if (r.ok) gravar(tenantId, ids.map((id) => [id, r.estados[id] ?? null] as [string, EstadoDoNegocio | null]));
    });
  }, [tenantId, chave, gravar]);

  const recarregar = useCallback((contactId: string) => {
    if (!tenantId) return;
    void lerEstadosDosNegocios(tenantId, [contactId]).then((r) => {
      if (r.ok) gravar(tenantId, [[contactId, r.estados[contactId] ?? null]]);
    });
  }, [tenantId, gravar]);

  return { estados: lido && lido.tenantId === tenantId ? lido.estados : VAZIO, recarregar };
}
