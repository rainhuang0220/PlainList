import { z } from 'zod';

export const planTypeSchema = z.enum(['habit', 'todo']);
export const timeSchema = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
export const dateKeySchema = z.iso.date().refine(day => day >= '1000-01-01', 'Invalid calendar day');

const durationMinutesSchema = z.number().int().positive().max(24 * 60).nullable().optional();

const operationIdSchema = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);
const planItemSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().max(1000).optional(),
  type: planTypeSchema,
  time: timeSchema,
  durationMinutes: durationMinutesSchema,
});

export const createPlanSchema = planItemSchema.extend({
  scheduledDate: dateKeySchema.optional(),
  operationId: operationIdSchema.optional(),
});

// Compare every editable field, not just the IDs. Reading a list never needs to
// write a version marker, and edits from old clients are detected as well.
const planSnapshotSchema = z.object({
  id: z.number().int().positive().safe(),
  name: z.string(),
  time: z.string(),
  description: z.string().nullable(),
  durationMinutes: z.number().int().nullable(),
});

export const planBatchPreviewSchema = z.object({
  userId: z.number().int().positive(),
  day: dateKeySchema,
  mode: z.enum(['append', 'replace', 'clear']),
  expected: z.array(planSnapshotSchema),
  items: z.array(planItemSchema.strict()).max(100),
}).strict().refine(
  ({ mode, items, expected }) =>
    (mode === 'clear' ? items.length === 0 : items.length > 0)
    && (mode === 'append' ? expected.length === 0 : expected.length > 0),
  'Invalid plan batch',
);

export const planBatchSchema = planBatchPreviewSchema.safeExtend({ operationId: operationIdSchema });
export type PlanBatch = z.infer<typeof planBatchSchema>;
export type PlanSnapshot = PlanBatch['expected'][number];

export const updatePlanSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(1000).nullable().optional(),
  type: planTypeSchema.optional(),
  time: timeSchema.optional(),
  durationMinutes: durationMinutesSchema,
});

export const planIdParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});
