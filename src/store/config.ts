import { z } from 'zod';
import { nonempty } from '../config/fields.js';

export const storeSchema = z.strictObject({
  path: nonempty,
  retentionDays: z.int().positive('保留天数必须大于 0').default(30)
});
