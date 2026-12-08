// O supabase-js fica fora do pacote inicial: as telas públicas pintam sem esperar por
// ele, e quem precisa do cliente (sessão, envio de formulário) o carrega aqui.
// Falha ao baixar o chunk chega como TypeError, que `ehErroDeRede` já trata.
export function carregarSupabase() {
  return import('@/integrations/supabase/client').then((m) => m.supabase);
}
