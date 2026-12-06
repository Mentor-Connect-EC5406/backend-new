import { z } from "zod";
import { pageQuerySchema } from "../../util/pagination";

export const createRescheduleRequestSchema = z.object({
  note: z.string().trim().max(500).optional(),
  preferredSlotIds: z.array(z.string().uuid("must be a valid UUID")).max(5).optional(),
});

export const approveRescheduleRequestSchema = z.object({
  slotId: z.string().uuid("must be a valid UUID"),
});

export const rejectRescheduleRequestSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

export const listRescheduleRequestsQuerySchema = pageQuerySchema.extend({
  status: z.enum(["PENDING", "APPROVED", "REJECTED", "CANCELLED"], { error: "must be a request status" }).optional(),
});

export type CreateRescheduleRequest = z.infer<typeof createRescheduleRequestSchema>;
export type ApproveRescheduleRequest = z.infer<typeof approveRescheduleRequestSchema>;
export type RejectRescheduleRequest = z.infer<typeof rejectRescheduleRequestSchema>;
export type ListRescheduleRequestsQuery = z.infer<typeof listRescheduleRequestsQuerySchema>;

export type RescheduleRequestRow = {
  id: string;
  booking_id: string;
  student_id: string;
  mentor_id: string;
  note: string | null;
  preferred_slot_ids: string;
  status: "PENDING" | "APPROVED" | "REJECTED" | "CANCELLED";
  response_note: string | null;
  new_booking_id: string | null;
  created_at: string;
  updated_at: string;
};

export type RescheduleRequestResponse = {
  id: string;
  bookingId: string;
  studentId: string;
  mentorId: string;
  note: string | null;
  preferredSlotIds: string[];
  status: string;
  responseNote: string | null;
  newBookingId: string | null;
  createdAt: string;
  updatedAt: string;
};

export const toRescheduleRequestResponse = (r: RescheduleRequestRow): RescheduleRequestResponse => ({
  id: r.id,
  bookingId: r.booking_id,
  studentId: r.student_id,
  mentorId: r.mentor_id,
  note: r.note,
  preferredSlotIds: JSON.parse(r.preferred_slot_ids) as string[],
  status: r.status,
  responseNote: r.response_note,
  newBookingId: r.new_booking_id,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});
