import { createContext, useContext } from 'react';

// Abaixo de 768 px a lateral vira gaveta (docs/04-DESIGN.md §4): o AppLayout
// fornece o "abrir", o botão fica na barra superior de cada tela.
export const GavetaContext = createContext<(() => void) | null>(null);
export const useAbrirGaveta = () => useContext(GavetaContext);
