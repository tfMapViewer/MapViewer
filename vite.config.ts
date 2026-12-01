import { renderSiteContact } from './src/i18n/site-contact.ts';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { siteLanguageResolver } from './src/i18n/request-language.ts';
import { renderKofiLink } from './src/i18n/kofi-shell.ts';
import { defineConfig } from 'vite';
import shellMessages from './src/i18n/shell-en.json' with { type: 'json' };

// Translate the static shell at build time, before map titles or other player text exist.
function englishShell(html: string): string {
  const messages: Record<string, string> = shellMessages;
  const result = html.replace('lang="zh-CN"', 'lang="en"')
    .replace('<option value="RAIL">铁路</option>', '<option value="RAIL">Rail</option>')
    .replace(/>([^<>]*?)<|="([^"]*?)"/g, (original, node, attribute) => {
      const value: string = node ?? attribute;
      const translated = messages[value.trim()];
      if (typeof translated !== 'string') return original;
      return original.replace(value.trim(), () => translated);
    });
  if (/\p{Script=Han}/u.test(result)) throw new Error('Missing English translation in the static page');
  return result;
}

const englishRequest = siteLanguageResolver(process.env.ENGLISH_HOSTS);
const apiPort = Number(process.env.API_PORT || process.env.PORT || 8091);

export default defineConfig({
  plugins: [{
    name: 'english-shell',
    enforce: 'post',
    configureServer(server) {
      return () => server.middlewares.use(async (req, res, next) => {
        if (req.url?.split('?')[0] !== '/index.html') return next();
        try {
          const template = await readFile(resolve(server.config.root, 'index.html'), 'utf8');
          const english = englishRequest(req);
          const shell = renderKofiLink(english ? englishShell(template) : template, process.env.KOFI_ENABLED === '1', english, process.env.KOFI_HANDLE);
          const html = await server.transformIndexHtml('/index.html', renderSiteContact(shell, process.env.SITE_OPERATOR, process.env.SITE_CONTACT_EMAIL), req.originalUrl);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(html);
        } catch (error) { next(error); }
      });
    },
    generateBundle: {
      order: 'post',
      handler(_, bundle) {
        const page = bundle['index.html'];
        if (page?.type !== 'asset') throw new Error('Missing application shell');
        this.emitFile({ type: 'asset', fileName: 'index.en.html', source: englishShell(String(page.source)) });
      },
    },
  }],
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
    rollupOptions: { output: { entryFileNames: 'bundle/save-parser-worker-[hash].js' } },
  },
  build: {
    rollupOptions: {
      input: {index:'index.html', 'routing-replay-worker':'src/routing/replay-worker.ts'},
    },
    outDir: 'dist/client',
    assetsDir: 'bundle',
    emptyOutDir: true,
    copyPublicDir: false,
    target: 'es2022',
  },
});
