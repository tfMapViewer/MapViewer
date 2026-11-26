#!/usr/bin/env node
// Starts shared-module TS watcher, Node API server, and Vite dev server together.
// Usage: DATA_DIR=/tmp/tf3data API_PORT=8091 VITE_PORT=5173 npm run dev
import { spawn, spawnSync } from 'node:child_process';

const apiPort = process.env.API_PORT || process.env.PORT || '8091';
const tscBin = 'node_modules/typescript/bin/tsc';
const initial = spawnSync(process.execPath, [tscBin, '-p', 'tsconfig.node.json'], { stdio: 'inherit' });
if (initial.status !== 0) process.exit(initial.status ?? 1);

const children = [
  spawn(process.execPath, [tscBin, '-p', 'tsconfig.node.json', '--watch', '--preserveWatchOutput'], {
    stdio: 'inherit',
  }),
  spawn(process.execPath, ['--watch', 'server/server.js'], {
    stdio: 'inherit',
    env: { ...process.env, PORT: apiPort, HOST: process.env.HOST || '127.0.0.1' },
  }),
  spawn(process.execPath, ['node_modules/vite/bin/vite.js'], {
    stdio: 'inherit',
    env: { ...process.env, API_PORT: apiPort },
  }),
];

let stopping = false;
function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
  process.exitCode = code;
}

process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
for (const child of children) {
  child.on('exit', code => { if (!stopping) shutdown(code ?? 1); });
}
