import { z } from 'zod';
import { dateKeySchema } from './plans';

export const chatgptActivityReconcileSchema = z.object({
  affectedDates: z.array(dateKeySchema),
  finalizeThrough: dateKeySchema.optional(),
  checked: z.number().int().nonnegative(),
  changed: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  processed: z.number().int().nonnegative().optional(),
  historicalBootstrap: z.boolean().optional(),
  bootstrapComplete: z.boolean().optional(),
  presentationOnly: z.boolean().optional(),
  dateFrom: dateKeySchema.optional().nullable(),
  dateTo: dateKeySchema.optional().nullable(),
}).strict();

const interruption = z.enum(['paused', 'disabled', 'unavailable', 'failed', 'partial']);
export const syncStateSchema = z.union([interruption, z.enum(['processing', 'complete'])]);
export type SyncState = z.infer<typeof syncStateSchema>;

export const chatgptActivityProgressSchema = z.object({
  syncState: z.enum(['processing', 'complete', 'partial']).optional(),
  checked: z.number().int().nonnegative(),
  changed: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  processed: z.number().int().nonnegative().optional(),
  historicalBootstrap: z.boolean().optional(),
  bootstrapComplete: z.boolean().optional(),
  dateFrom: dateKeySchema.optional().nullable(),
  dateTo: dateKeySchema.optional().nullable(),
}).strict().or(z.object({ syncState: interruption }).strict());

export type ChatgptActivityReconcileInput = z.infer<typeof chatgptActivityReconcileSchema>;
export type ChatgptActivityProgressInput = z.infer<typeof chatgptActivityProgressSchema>;
