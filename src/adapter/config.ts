import { z } from 'zod';
import { endpoint, envName, ids } from '../config/fields.js';

export function addressIssue(mode: 'forward' | 'reverse', url: URL) {
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (mode === 'reverse' && (!local || url.protocol !== 'ws:' || !Number(url.port))) {
    return '反向监听请使用带有效端口的本机地址，例如 ws://127.0.0.1:3001/events';
  }
  if (url.port === '0') return '连接端口不能为 0';
  if (!local && url.protocol !== 'wss:') return '远程连接请使用 wss 地址';
}

export const adapterSchema = z.strictObject({
  mode: z.enum(['forward', 'reverse']),
  url: endpoint(['ws:', 'wss:']),
  tokenEnv: envName.optional(),
  groups: ids.min(1, '请至少配置一个白名单群')
}).superRefine(({ mode, url }, ctx) => {
  const parsed = URL.parse(url);
  if (!parsed) return;
  const message = addressIssue(mode, parsed);
  if (message) ctx.addIssue({ code: 'custom', path: ['url'], message });
});
