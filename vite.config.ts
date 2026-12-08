import path from 'path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react-swc';

// NOTA: aqui existia um bloco `define` que injetava GEMINI_API_KEY no bundle do
// cliente como process.env.API_KEY / process.env.GEMINI_API_KEY. `define` faz
// substituicao literal no codigo: qualquer valor ali vira texto dentro do JS que
// o navegador baixa. Nada em src/ lia essas variaveis, entao nao houve
// vazamento — mas era o caminho pronto para alguem colocar a chave da Anthropic
// no front. Chave de IA vive como secret de Edge Function, lida por
// Deno.env.get('ANTHROPIC_API_KEY'), e nunca com prefixo VITE_ (o unico que o
// Vite expoe ao cliente).
export default defineConfig(() => {
  return {
    server: {
      host: "::",
      // Porta própria por frente nos e2e (PLAYWRIGHT_PORT, ver playwright.config.ts).
      port: Number(process.env.PLAYWRIGHT_PORT) || 8080,
    },
    plugins: [
      react(),
    ],
    // Bibliotecas em arquivos próprios (lentidão no celular, causa 3): mudam
    // pouco entre publicações, então o celular as reaproveita do cache.
    build: {
      rollupOptions: {
        output: {
          manualChunks(id: string) {
            if (!id.includes('node_modules')) return undefined;
            if (/[\/]node_modules[\/](react|react-dom|react-router|react-router-dom|@remix-run|scheduler)[\/]/.test(id)) return 'vendor-react';
            if (id.includes('@supabase')) return 'vendor-supabase';
            // R1 (front novo): o radix fica por tela, só onde é usado; num chunk só ele entrava
            // inteiro no download inicial (JS inicial de 69 para ~103 KB gzip).
            if (id.includes('framer-motion') || id.includes('motion-dom') || id.includes('motion-utils')) return 'vendor-motion';
            return undefined;
          },
        },
      },
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, './src'),
      }
    }
  };
});
