// docs/04-DESIGN.md §2 e §8 "QR code": quadro de 296 px (`--surface`, borda,
// `--radius-tile`, padding 8 px) com o QR de 280 px preto sobre branco nos dois temas
// (a imagem já vem com o fundo branco). Sem QR ainda: skeleton de 280 px +
// "Preparando a conexão…"; com o QR: "Esperando você ler o código…" (docs/03-FLUXO.md §4).
export function QrDoWhatsapp({ qr }: { qr: string | null }) {
  return (
    <div className="flex shrink-0 flex-col items-center gap-3">
      <div className="size-[296px] rounded-tile border border-border bg-surface p-2 shadow-card">
        {qr ? (
          // alt vazio: o código é para a câmera; as instruções ao lado dizem o que fazer.
          <img src={qr} alt="" width={280} height={280} className="size-[280px] rounded-sm" />
        ) : (
          <div className="size-[280px] animate-pulse rounded-sm bg-surface-hover" aria-hidden="true" />
        )}
      </div>
      <p role="status" className="flex items-center gap-2 text-body text-text-muted">
        {qr && <span className="size-2 rounded-full bg-primary motion-safe:animate-pulse" aria-hidden="true" />}
        {qr ? 'Esperando você ler o código…' : 'Preparando a conexão…'}
      </p>
    </div>
  );
}
