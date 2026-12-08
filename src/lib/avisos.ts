// F110: os avisos (toast) sem o sonner no download da rota. O sonner só baixa no primeiro
// aviso; o <Toaster /> (`Avisos`, montado pela área logada) já o carrega à parte, e o
// módulo é o mesmo, então o aviso aparece nele igual a antes. Mesma chamada do sonner
// (`toast.success(texto, opções)`), para trocar só o import.
import type { toast as ToastDoSonner } from 'sonner';

type Tipo = 'success' | 'error' | 'info' | 'warning';
type Args = Parameters<typeof ToastDoSonner.success>;

let sonner: Promise<typeof import('sonner')> | null = null;
const avisar = (tipo: Tipo) => (...args: Args) => {
  sonner ??= import('sonner');
  void sonner.then((m) => m.toast[tipo](...args));
};

export const toast = { success: avisar('success'), error: avisar('error'), info: avisar('info'), warning: avisar('warning') };
