import { loadConfig } from '../config/index.js';
import { Store } from '../store/index.js';
import type { Health } from './monitor.js';

// 状态文件和扫码地址都属于启动时的数据源。换库后不能沿用旧的心跳或登录码。
export async function probeDatabase(file: string | undefined, expectedPath: string): Promise<Health> {
  try {
    if ((await loadConfig(file)).store.path !== expectedPath) return 'config';
  } catch { return 'config'; }
  const db = new Store(expectedPath, true);
  try { return db.alertHealth(); }
  finally { db.close(); }
}
