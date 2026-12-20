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

export const archiveIssueSchema = z.enum([
  'invalid_archive', 'missing_conversation_id', 'missing_update_time', 'directory_unavailable',
  'file_unavailable', 'file_changed_during_read', 'partial_json', 'oversize_json', 'symlink_skipped', 'facts_truncated',
]);
export type ArchiveIssue = z.infer<typeof archiveIssueSchema>;
const issues = z.array(archiveIssueSchema).max(10).optional();
const positive = z.number().int().min(1).max(4_294_967_295);
const reportOrder = { generation: positive.optional(), sequence: positive.optional(), issues };
const interruption = z.enum(['paused', 'disabled', 'unavailable', 'failed', 'partial']);
export const syncStateSchema = z.union([interruption, z.enum(['processing', 'complete'])]);
export type SyncState = z.infer<typeof syncStateSchema>;

const progress = z.object({
  ...reportOrder,
  syncState: z.enum(['processing', 'complete', 'partial']).optional(),
  checked: z.number().int().nonnegative(),
  changed: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  processed: z.number().int().nonnegative().optional(),
  historicalBootstrap: z.boolean().optional(),
  bootstrapComplete: z.boolean().optional(),
  dateFrom: dateKeySchema.optional().nullable(),
  dateTo: dateKeySchema.optional().nullable(),
}).strict().or(z.object({ ...reportOrder, syncState: interruption }).strict())
  .refine(report => (report.generation === undefined) === (report.sequence === undefined));

export const chatgptActivityProgressSchema = progress.or(z.object({
  syncState: z.enum(['enabled', 'paused', 'disabled']),
  generation: positive,
}).strict());

export type ChatgptActivityReconcileInput = z.infer<typeof chatgptActivityReconcileSchema>;
export type ChatgptActivityProgressInput = z.infer<typeof chatgptActivityProgressSchema>;
