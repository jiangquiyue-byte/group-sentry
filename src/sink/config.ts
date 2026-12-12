import { z } from 'zod';
import { envName, nonempty } from '../config/fields.js';

function channel<T extends z.ZodRawShape>(settings: T) {
  const fields = z.strictObject(settings);
  return z.discriminatedUnion('enabled', [
    fields.partial().extend({ enabled: z.literal(false) }),
    fields.extend({ enabled: z.literal(true) })
  ]);
}

export function validDirectory(path: string) {
  return path.replace(/\/+$/, '').split('/').every(part =>
    part.length > 0 && part !== '.' && part !== '..' && !part.includes('\\'));
}

export const sinkSchema = z.strictObject({
  notion: channel({ tokenEnv: envName, pageId: nonempty }),
  github: channel({
    tokenEnv: envName,
    repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/, '格式应为 owner/repo'),
    path: nonempty
  }),
  webhook: channel({ urlEnv: envName })
}).superRefine(({ notion, github }, ctx) => {
  if (notion.enabled && !/^[a-f0-9]{32}$/i.test(notion.pageId.replaceAll('-', ''))) {
    ctx.addIssue({code:'custom', path:['notion','pageId'], message:'请填写页面 ID，去除连字符后应为 32 位十六进制字符'});
  }
  if (github.enabled && !validDirectory(github.path)) {
    ctx.addIssue({code:'custom', path:['github','path'], message:'请使用仓库内的相对目录，例如 digests/'});
  }
  if (github.enabled && !validDirectory(github.repository)) {
    ctx.addIssue({code:'custom', path:['github','repository'], message:'请填写有效的 owner/repo'});
  }
});
