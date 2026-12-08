import { createContext, useContext } from 'react';

// Configurações monta todas as seções e esconde as fechadas (`hidden`, para o
// salvar de cada uma continuar valendo). Bloco que consulta algo caro ao abrir
// (o estado do WhatsApp na Evolution) usa isto para só consultar com a seção
// ABERTA. Fora de Configurações (assistente de onboarding) vale sempre visível.
export const SecaoVisivelContext = createContext(true);
export const useSecaoVisivel = () => useContext(SecaoVisivelContext);
