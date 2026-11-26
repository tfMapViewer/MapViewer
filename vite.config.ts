import { defineConfig } from 'vite';

const apiPort = Number(process.env.API_PORT || process.env.PORT || 8091);

export default defineConfig({
  publicDir: 'public',
  server: {
    host: process.env.VITE_HOST || '127.0.0.1',
    port: Number(process.env.VITE_PORT || 5173),
    proxy: {
      '/api': `http://127.0.0.1:${apiPort}`,
      '/healthz': `http://127.0.0.1:${apiPort}`,
    },
  },
  worker: {
    format: 'es',
  },
  build: {
    outDir: 'dist/client',
    assetsDir: 'bundle',
    emptyOutDir: true,
    copyPublicDir: false,
    target: 'es2022',
  },
});
