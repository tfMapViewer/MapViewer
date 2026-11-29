import { copyFile, cp, mkdir, rm, writeFile } from 'node:fs/promises';
import { build } from 'vite';

await rm('dist/cloudflare', { recursive: true, force: true });

await build({
  configFile: false,
  publicDir: false,
  build: {
    outDir: 'dist/cloudflare',
    lib: { entry: 'deploy/cloudflare/worker.js', formats: ['es'], fileName: () => 'worker.mjs' },
    rolldownOptions: { external: id => id.startsWith('node:') || id.startsWith('cloudflare:') },
    target: 'es2022',
    minify: true,
  },
});

const assets = 'dist/cloudflare/assets';
await mkdir(assets, { recursive: true });
await cp('dist/client/bundle', assets + '/bundle', { recursive: true });
await cp('public', assets, { recursive: true });
await copyFile('dist/client/index.en.html', assets + '/app-shell.en.html');
await copyFile('dist/client/index.en.html', assets + '/app-shell.html');
await copyFile('dist/client/index.html', assets + '/app-shell.zh.html');
await writeFile(assets + '/_headers', `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
/bundle/*
  Cache-Control: public, max-age=31536000, immutable
/assets/*
  Cache-Control: public, max-age=3600
/assets/catalog.json
  ! Cache-Control
  Cache-Control: no-cache
`);
