// O conteúdo de um arquivo escolhido na tela em base64 (sem o prefixo `data:...,`), para mandar no
// corpo de uma Edge (Importar com IA). O conteúdo nunca vai para o log.
export const lerComoBase64 = (arquivo: File) =>
  new Promise<string>((ok, falha) => {
    const leitor = new FileReader();
    leitor.onload = () => ok(String(leitor.result).replace(/^data:[^,]*,/, ''));
    leitor.onerror = () => falha(new Error('leitura'));
    leitor.readAsDataURL(arquivo);
  });
