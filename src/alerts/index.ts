import { resolve } from 'node:path';
import { loadConfig } from '../config/index.js';
import { Store } from '../store/index.js';
import { runMonitor, type Health } from './monitor.js';

async function main() {
  const args = process.argv.slice(2);
  const index = args.indexOf('--qr-file');
  const qr = index < 0 ? undefined : args.splice(index, 2)[1];
  if (args.length > 1 || (index >= 0 && !qr) || args[0]?.startsWith('-') || (qr && !/\.png$/i.test(qr))) {
    throw Error('参数无效');
  }
  const config = await loadConfig(args[0]);
  const controller = new AbortController();
  process.once('SIGTERM', () => controller.abort());
  process.once('SIGINT', () => controller.abort());
  console.error('本地巡检已启动，每 30 秒检查一次。按 Ctrl+C 停止。');
  await runMonitor({
    title: 'GroupSentry · 采集提醒', stateFile: config.store.path + '.alerts.json',
    ...(qr ? { qrFile: resolve(qr) } : {}),
    log: text => console.error(new Date().toISOString(), text),
    async probe(): Promise<Health> {
      const db = new Store(config.store.path, true);
      try { return db.alertHealth(); }
      finally { db.close(); }
    }
  }, controller.signal);
}

main().catch(() => {
  console.error('请检查配置。用法  npm run alerts -- [配置路径] [--qr-file 本机登录码.png]');
  process.exitCode = 1;
});
