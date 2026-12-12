import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// 生成配置和本机自检使用完全相同的 stdio 启动参数。
export function launch(args: string[]) {
  const input = args[0] ?? 'config.yaml';
  if (!input.trim() || args.length > 1 || (input.startsWith('-') && input !== '--demo')) return;
  const main = fileURLToPath(new URL('./index.js', import.meta.url));
  const config = input === '--demo' ? input : resolve(input);
  return { command: process.execPath, args: [main, config] };
}
