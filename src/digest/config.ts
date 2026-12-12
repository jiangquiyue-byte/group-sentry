import { z } from 'zod';
import { endpoint, envName, nonempty } from '../config/fields.js';

const model = {
  baseURL: endpoint(['https:', 'http:']).refine(value => {
    const url = URL.parse(value);
    return url && (url.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
  }, '远程模型接口必须使用 HTTPS，HTTP 只允许本机回环地址'),
  model: nonempty,
  apiKeyEnv: envName,
  timeoutMs: z.int().min(100, '超时不能低于 100 毫秒').max(60000).default(15000),
  maxBatches: z.int().min(1, '至少允许一批').max(20).default(4)
};

export const digestSchema = z.strictObject({
  redact: z.boolean().default(true),
  llm: z.discriminatedUnion('enabled', [
    z.strictObject({ enabled: z.literal(false), ...model }).partial({ baseURL: true, model: true, apiKeyEnv: true }),
    z.strictObject({ enabled: z.literal(true), ...model })
  ])
});
