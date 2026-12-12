import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const input = process.argv[2] ?? 'config.yaml';
const main = fileURLToPath(new URL('./index.js', import.meta.url));
const config = input === '--demo' ? input : resolve(input);
console.log(JSON.stringify({
  mcpServers: {
    'group-sentry': { command: process.execPath, args: [main, config] }
  }
}, null, 2));
