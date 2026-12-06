import { conflict, forbidden, notFound } from "../../exception/api-error";
import { createNotification } from "../../notification/service/notification.service";
import { offsetOf, toPage, type Page } from "../../util/pagination";
import { nowIso } from "../../util/time";
import { newId } from "../../util/uuid";
import type { CurrentUser } from "../../config/current-user";
import type { Env } from "../../config/env";
import type { BookingResponse } from "../dto/booking.dto";
import {
  toRescheduleRequestResponse,
  type ApproveRescheduleRequest,
  type CreateRescheduleRequest,
  type ListRescheduleRequestsQuery,
  type RejectRescheduleRequest,
  type RescheduleRequestResponse,
  type RescheduleRequestRow,
} from "../dto/reschedule-request.dto";
import * as bookingRepo from "../repository/booking.repository";
import * as repo from "../repository/reschedule-request.repository";
import { formatUtc, loadForParty, moveBooking, partyOf } from "./booking.service";

// the student of a pending or confirmed booking asks the mentor for another time
export async function createRequest(
  env: Env,
  user: CurrentUser,
  bookingId: string,
  req: CreateRescheduleRequest,
): Promise<RescheduleRequestResponse> {
  const booking = await loadForParty(env.DB, bookingId, user, ["STUDENT"]);
  if (booking.status !== "CONFIRMED" && booking.status !== "PENDING") throw conflict("Only a pending or confirmed booking can have a slot change request");
  if (Date.parse(booking.scheduled_start) <= Date.now()) throw conflict("The session has already started");

  const preferred = [...new Set(req.preferredSlotIds ?? [])];
  for (const slotId of preferred) {
    const slot = await bookingRepo.findSlot(env.DB, slotId);
    if (!slot || slot.mentor_id !== booking.mentor_id) throw conflict("A preferred slot does not belong to this mentor");
  }

  const now = nowIso();
  const row = {
    id: newId(),
    booking_id: booking.id,
    student_id: booking.student_id,
    mentor_id: booking.mentor_id,
    note: req.note || null,
    preferred_slot_ids: JSON.stringify(preferred),
    created_at: now,
    updated_at: now,
  };
  if (!(await repo.insert(env.DB, row))) throw conflict("This booking already has a pending slot change request");

  const mentor = await bookingRepo.findMentor(env.DB, booking.mentor_id);
  if (mentor) {
    await createNotification(env.DB, {
      userId: mentor.user_id,
      type: "RESCHEDULE_REQUESTED",
      title: "Slot change requested",
      message: `A student asked to move the session on ${formatUtc(booking.scheduled_start)}. Pick a new time or decline`,
    });
  }
  return toRescheduleRequestResponse((await repo.findById(env.DB, row.id))!);
}

export async function listRequests(env: Env, user: CurrentUser, q: ListRescheduleRequestsQuery & { bookingId?: string }): Promise<Page<RescheduleRequestResponse>> {
  let column: "student_id" | "mentor_id" = "student_id";
  let ownerId: string | null = user.id;
  if (user.role === "MENTOR") {
    column = "mentor_id";
    ownerId = await bookingRepo.findMentorIdByUser(env.DB, user.id);
  }
  if (!ownerId) return toPage([], q, 0);
  const { rows, total } = await repo.listBy(env.DB, column, ownerId, q.status ?? null, q.bookingId ?? null, q.size, offsetOf(q));
  return toPage(rows.map(toRescheduleRequestResponse), q, total);
}

// 404 when missing, 403 when the mentor does not own it, 409 once answered
async function openRequestOfMentor(env: Env, user: CurrentUser, id: string): Promise<RescheduleRequestRow> {
  const request = await repo.findById(env.DB, id);
  if (!request) throw notFound("Slot change request not found");
  const booking = await bookingRepo.findById(env.DB, request.booking_id);
  if (!booking || (await partyOf(env.DB, booking, user)) !== "MENTOR") throw forbidden("Not allowed for this request");
  if (request.status !== "PENDING") throw conflict("Slot change request is not PENDING");
  return request;
}

// the mentor picks a free slot; the same checks and atomic hold as any booking apply
export async function approveRequest(env: Env, user: CurrentUser, id: string, req: ApproveRescheduleRequest): Promise<BookingResponse> {
  const request = await openRequestOfMentor(env, user, id);
  const booking = (await bookingRepo.findById(env.DB, request.booking_id))!;
  return await moveBooking(env, booking, req.slotId, user.id);
}

export async function rejectRequest(env: Env, user: CurrentUser, id: string, req: RejectRescheduleRequest): Promise<RescheduleRequestResponse> {
  const request = await openRequestOfMentor(env, user, id);
  if (!(await repo.resolveOpen(env.DB, request.booking_id, "REJECTED", nowIso(), { responseNote: req.reason || null }))) {
    throw conflict("Slot change request is not PENDING");
  }
  const booking = (await bookingRepo.findById(env.DB, request.booking_id))!;
  await createNotification(env.DB, {
    userId: request.student_id,
    type: "RESCHEDULE_REJECTED",
    title: "Slot change declined",
    message: `The mentor kept the session on ${formatUtc(booking.scheduled_start)}${req.reason ? `: ${req.reason}` : ""}`,
  });
  return toRescheduleRequestResponse((await repo.findById(env.DB, id))!);
}

