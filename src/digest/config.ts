import { z } from 'zod';
import { endpoint, envName, nonempty } from '../config/fields.js';

const model = {
  baseURL: endpoint(['https:', 'http:']),
  model: nonempty,
  apiKeyEnv: envName
};

export const digestSchema = z.strictObject({
  redact: z.boolean().default(true),
  llm: z.discriminatedUnion('enabled', [
    z.strictObject({ enabled: z.literal(false), ...model }).partial({ baseURL: true, model: true, apiKeyEnv: true }),
    z.strictObject({ enabled: z.literal(true), ...model })
  ])
});
