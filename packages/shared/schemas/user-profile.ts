import { z } from 'zod';
import { dateKeySchema } from './plans';

export const userProfileTraitIdParamSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export const userProfilePatchSchema = z.object({
  title: z.string().trim().min(1).max(160).optional(),
  userSummary: z.string().trim().max(2000).nullable().optional(),
  impactRatio: z.number().min(0).max(1).optional(),
  enabled: z.boolean().optional(),
  resetOverrides: z.boolean().optional(),
});

export const userProfileAnalyzeSchema = z.object({
  fromDate: dateKeySchema.optional(),
  toDate: dateKeySchema.optional(),
  days: z.number().int().min(1).max(3650).optional(),
}).strict();

export type UserProfilePatchInput = z.infer<typeof userProfilePatchSchema>;
export type UserProfileAnalyzeInput = z.infer<typeof userProfileAnalyzeSchema>;
