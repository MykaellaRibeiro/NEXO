-- Mídia recebida no Storage (parte a, sessão B; decisão do tech lead em 10/11, ponto 2 = a).
--
-- Os 3 webhooks passam a subir a mídia que o lead manda para o bucket PRIVADO
-- `chat-media` (`_shared/midia-recebida.ts`). A lista fechada de tipos do bucket
-- (20261022120000) só tinha o que a tela do atendente envia; o WhatsApp manda mais.
-- Acrescenta: image/webp, audio/aac, audio/amr, .doc, .xls, .txt, .csv e .zip.
-- NADA executável (exe, apk, msi, sh, bat): fica fora da lista e o upload é recusado.
--
-- A lista vai INTEIRA (não "acrescenta"), para um banco montado das migrations ficar
-- igual. O teto de 100 MB não muda. O tipo sobe sem parâmetros: o helper tira o
-- "; codecs=..." (`audio/ogg; codecs=opus` → `audio/ogg`) antes do upload.
--
-- Efeito na tela: o anexo do atendente continua limitado pela própria tela
-- (`src/lib/chatMedia.ts`) e pelos tetos por tipo do `whatsapp-sender/midia.ts`.
update storage.buckets
   set allowed_mime_types = array[
     'image/jpeg', 'image/png', 'image/webp',
     'application/pdf',
     'application/msword',
     'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
     'application/vnd.ms-excel',
     'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
     'text/plain', 'text/csv',
     'application/zip', 'application/x-zip-compressed',
     'audio/ogg', 'audio/mpeg', 'audio/mp4', 'audio/webm', 'audio/aac', 'audio/amr',
     'video/mp4'
   ]
 where id = 'chat-media';
