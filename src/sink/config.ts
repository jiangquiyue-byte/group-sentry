import { z } from 'zod';
import { envName, nonempty } from '../config/fields.js';

function channel<T extends z.ZodRawShape>(settings: T) {
  const fields = z.strictObject(settings);
  return z.discriminatedUnion('enabled', [
    fields.partial().extend({ enabled: z.literal(false) }),
    fields.extend({ enabled: z.literal(true) })
  ]);
}

export const sinkSchema = z.strictObject({
  notion: channel({ tokenEnv: envName, pageId: nonempty }),
  github: channel({
    tokenEnv: envName,
    repository: z.string().regex(/^[\w.-]+\/[\w.-]+$/, '格式应为 owner/repo'),
    path: nonempty
  }),
  webhook: channel({ urlEnv: envName })
});
