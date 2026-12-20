import { z } from 'zod';
import { decodeJson } from '../../db/json';

const strings = z.array(z.string());
const ids = z.array(z.number().int().positive());

export function dailyContent(dateKey: string) {
  return z.object({
    dateKey: z.literal(dateKey).default(dateKey), mainProgress: z.string(), outputs: strings,
    learnings: strings, unresolved: strings, evidenceFactIds: ids.default([]),
  });
}

export function weeklyContent(weekStart: string) {
  return z.object({
    weekStart: z.literal(weekStart).optional(), summary: z.string(),
    progress: z.string().optional(), alignment: z.string().optional(), output: z.string().optional(),
    exploration: z.string().optional(), opportunityCost: z.string().optional(),
    outputs: strings.optional(), openLoops: strings.optional(), suggestedNextFocus: strings.optional(),
    evidenceFactIds: ids.optional(), unknowns: strings.optional(),
  });
}

export function stringArray(value: unknown) {
  return decodeJson(strings, value) ?? [];
}

export type CacheRow = { status: string; input_hash: string; content: unknown };
