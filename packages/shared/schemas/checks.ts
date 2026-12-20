import { z } from 'zod';
import { dateKeySchema } from './plans';

export const checksQuerySchema = z.object({
  from: dateKeySchema.optional(),
  to: dateKeySchema.optional(),
}).refine(({ from, to }) => !from || !to || from <= to, 'Invalid check range');

export const checkUpsertSchema = z.object({
  planId: z.coerce.number().int().positive(),
  date: dateKeySchema,
  done: z.boolean(),
  actualMinutes: z.number().int().positive().max(24 * 60).nullable().optional(),
});

export const batchChecksSchema = z.object({
  checks: z.array(checkUpsertSchema).min(1),
});
