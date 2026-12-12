import { z } from 'zod';
import { endpoint, envName, ids } from '../config/fields.js';

export const adapterSchema = z.strictObject({
  mode: z.enum(['forward', 'reverse']),
  url: endpoint(['ws:', 'wss:']),
  tokenEnv: envName.optional(),
  groups: ids.min(1, '请至少配置一个白名单群')
});
