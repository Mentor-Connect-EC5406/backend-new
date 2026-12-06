import { z } from "zod";
import { pageQuerySchema } from "./pagination";

// admin filters use whole Asia/Colombo days (UTC+05:30, no daylight saving)
export const COLOMBO_OFFSET_MINUTES = 330;
const DAY_MS = 86400000;

const day = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "must be a date YYYY-MM-DD")
  .refine((s) => !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s), "must be a valid date");

export const dateRangeQuerySchema = z.object({ from: day.optional(), to: day.optional() });

export const rangeRefine = (v: { from?: string; to?: string }, ctx: z.RefinementCtx) => {
  if (v.from && v.to && v.from > v.to) ctx.addIssue({ code: "custom", path: ["to"], message: "must not be before from" });
};

// admin lists: page, size, from, to and userId
export const adminListQuerySchema = pageQuerySchema.extend({
  ...dateRangeQuerySchema.shape,
  userId: z.string().uuid("must be a valid UUID").optional(),
});

// start of a Colombo day as a UTC ISO string
export const colomboDayStart = (date: string) => new Date(Date.parse(`${date}T00:00:00.000Z`) - COLOMBO_OFFSET_MINUTES * 60000).toISOString();

// [fromIso, toIso) in UTC; a missing side stays null (any)
export function toUtcBounds(from?: string, to?: string): { fromIso: string | null; toIso: string | null } {
  return {
    fromIso: from ? colomboDayStart(from) : null,
    toIso: to ? new Date(Date.parse(colomboDayStart(to)) + DAY_MS).toISOString() : null,
  };
}

// today in Colombo as YYYY-MM-DD
export const colomboToday = (now = Date.now()) => new Date(now + COLOMBO_OFFSET_MINUTES * 60000).toISOString().slice(0, 10);

export const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
