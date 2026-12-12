import { z } from 'zod';

// 兼容已发布的旧配置。丢弃旧字段，不读取环境变量、不调用模型。
export const digestSchema = z.strictObject({
  redact: z.boolean().default(true),
  llm: z.unknown().optional()
}).transform(({ redact }) => ({ redact }));
