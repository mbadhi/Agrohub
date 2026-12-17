import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const env = { ...process.env, NODE_ENV: 'development', API_PORT: '3001' };
const children = [
  spawn(process.execPath, ['server.mjs'], { cwd: root, env, stdio: 'inherit' }),
  spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--host', '0.0.0.0'], { cwd: root, env, stdio: 'inherit' }),
];
let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM');
  setTimeout(() => process.exit(code), 100).unref();
}
for (const child of children) {
  child.on('error', (error) => { console.error('Unable to start development process:', error.message); stop(1); });
  child.on('exit', (code, signal) => {
    if (!stopping) stop(code && code !== 0 ? code : signal ? 1 : 0);
  });
}
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
