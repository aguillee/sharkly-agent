import { defineConfig } from 'vite';

export default defineConfig({
  // The Hedera SDK and WalletConnect expect the Node name of the global object.
  define: { global: 'globalThis' },
  build: { target: 'es2022', chunkSizeWarningLimit: 6000 },
  server: { port: 5173, proxy: { '/api': 'http://localhost:3000' } },
});
