import { recordAudit } from "../../analytic/service/audit.service";
import { ApiError, conflict, forbidden, notFound } from "../../exception/api-error";
import {
  ADD_YOUR_LINK,
  bookingEmail,
  LINK_TO_FOLLOW,
} from "../../notification/service/booking-email.service";
import { createNotification } from "../../notification/service/notification.service";
import { offsetOf, toPage, type Page } from "../../util/pagination";
import { toUtcBounds } from "../../util/date-range";
import { nowIso } from "../../util/time";
import { newId } from "../../util/uuid";
import type { CurrentUser } from "../../config/current-user";
import type { Env } from "../../config/env";
import {
  toAdminBookingResponse,
  toBookingResponse,
  type AdminBookingResponse,
  type AdminListBookingsQuery,
  type BookingResponse,
  type CancelBookingRequest,
  type CreateBookingRequest,
  type ListBookingsQuery,
  type RescheduleBookingRequest,
} from "../dto/booking.dto";
import type { BookingDetailRow, BookingRow } from "../entity/booking.entity";
import * as repo from "../repository/booking.repository";
import * as requests from "../repository/reschedule-request.repository";
import * as paymentRepo from "../../payment/repository/payment.repository";

const RESPONSE_HOURS = 24;
const CHANGE_LIMIT_HOURS = 12;

// the mentor answers within 24 hours, and never later than the slot start
const responseDeadline = (now: string, slotStart: string) =>
  new Date(Math.min(Date.parse(now) + RESPONSE_HOURS * 3600000, Date.parse(slotStart))).toISOString();

export type ConfirmedBy = "MENTOR" | "PAYMENT";

// the one place a booking becomes CONFIRMED: slot BOOKED, session created, both sides notified; false if it was not PENDING
export async function confirmBooking(env: Env, booking: BookingRow, by: ConfirmedBy): Promise<boolean> {
  const changed = await repo.confirm(env.DB, booking, newId(), nowIso());
  if (!changed) return false;
  const when = formatUtc(booking.scheduled_start);
  const paid = by === "PAYMENT";
  const message = paid ? `Payment verified. Your session on ${when} is confirmed.` : `Your session on ${when} is confirmed.`;
  const detail = await findDetail(env.DB, booking.id);
  const studentUrl = meetingUrlFor(detail, "STUDENT");
  await createNotification(env.DB, {
    userId: booking.student_id,
    bookingId: booking.id,
    type: "BOOKING_CONFIRMED",
    title: paid ? "Payment & booking confirmed" : "Booking confirmed",
    message: `${message}\n\n${studentUrl ? `Meeting link: ${studentUrl}` : LINK_TO_FOLLOW}`,
  });
  const mentorUser = await mentorUserId(env.DB, booking.mentor_id);
  if (mentorUser) {
    await createNotification(env.DB, {
      userId: mentorUser,
      bookingId: booking.id,
      type: "BOOKING_CONFIRMED",
      title: paid ? "Paid session confirmed" : "New session booked",
      message: `${message}\n\n${detail.mentor_meeting_url ? `Meeting link: ${detail.mentor_meeting_url}` : ADD_YOUR_LINK}`,
    });
  }
  await bookingEmail(env.DB, "CONFIRMED", booking.id, { confirmedBy: by });
  return true;
}

// cancel and reschedule close 12 hours before the start
function requireChangeWindow(b: BookingRow, action: string) {
  if (Date.parse(b.scheduled_start) - Date.now() < CHANGE_LIMIT_HOURS * 3600000) {
    throw conflict(`A booking cannot be ${action} within ${CHANGE_LIMIT_HOURS} hours of its start`);
  }
}

// "2026-11-05 09:00 UTC"
export const formatUtc = (iso: string) => `${new Date(iso).toISOString().slice(0, 16).replace("T", " ")} UTC`;

export type Party = "STUDENT" | "MENTOR" | "ADMIN" | null;

// how the caller relates to the booking
export async function partyOf(db: D1Database, b: BookingRow, user: CurrentUser): Promise<Party> {
  if (user.role === "STUDENT") return b.student_id === user.id ? "STUDENT" : null;
  if (user.role === "MENTOR") return (await repo.findMentorIdByUser(db, user.id)) === b.mentor_id ? "MENTOR" : null;
  return "ADMIN";
}

// 404 when missing, 403 when the caller's party is not allowed
export async function loadWithParty(db: D1Database, id: string, user: CurrentUser, allowed: Party[]) {
  const booking = await repo.findById(db, id);
  if (!booking) throw notFound("Booking not found");
  const party = await partyOf(db, booking, user);
  if (!allowed.includes(party)) throw forbidden("Not allowed for this booking");
  return { booking, party };
}

export const loadForParty = async (db: D1Database, id: string, user: CurrentUser, allowed: Party[]) =>
  (await loadWithParty(db, id, user, allowed)).booking;

const isParticipant = (viewer: Party) => viewer === "STUDENT" || viewer === "MENTOR";

// the mentor's current link, for the booking's student and mentor only: CONFIRMED, payment (if any) PAID, session not over
export function meetingUrlFor(r: BookingDetailRow, viewer: Party, now = Date.now()): string | null {
  if (!isParticipant(viewer) || !r.mentor_meeting_url || r.status !== "CONFIRMED") return null;
  if (r.payment_status !== null && r.payment_status !== "PAID") return null;
  if (r.session_status !== "SCHEDULED" && r.session_status !== "IN_PROGRESS") return null;
  if (now >= Date.parse(r.scheduled_end)) return null;
  return r.mentor_meeting_url;
}

export const findDetail = async (db: D1Database, id: string) => (await repo.findDetail(db, id))!;

export const responseFor = (row: BookingDetailRow, viewer: Party) =>
  toBookingResponse(row, meetingUrlFor(row, viewer), isParticipant(viewer));

export const detailOf = async (db: D1Database, id: string, viewer: Party) => responseFor(await findDetail(db, id), viewer);

async function mentorUserId(db: D1Database, mentorId: string) {
  return (await repo.findMentor(db, mentorId))?.user_id ?? null;
}

// a booking made through checkout waits for the payment, which confirms it, so the mentor is not asked to answer
export async function createBooking(
  env: Env,
  user: CurrentUser,
  req: CreateBookingRequest,
  { awaitingPayment = false } = {},
): Promise<BookingResponse> {
  const slot = await repo.findSlot(env.DB, req.slotId);
  if (!slot) throw notFound("Slot not found");
  const mentor = await repo.findMentor(env.DB, slot.mentor_id);
  if (!mentor || mentor.verification_status !== "APPROVED") throw conflict("Mentor is not approved");
  if (mentor.account_status !== "ACTIVE") throw conflict("Mentor is not available");
  if (slot.status !== "AVAILABLE" || Date.parse(slot.start_time) <= Date.now()) {
    throw conflict("This time slot has already been booked.");
  }

  const now = nowIso();
  const minutes = (Date.parse(slot.end_time) - Date.parse(slot.start_time)) / 60000;
  const row: BookingRow = {
    id: newId(),
    student_id: user.id,
    mentor_id: mentor.id,
    slot_id: slot.id,
    scheduled_start: slot.start_time,
    scheduled_end: slot.end_time,
    topic: req.topic || null,
    price_cents: Math.round((mentor.hourly_rate_cents * minutes) / 60),
    currency: mentor.currency,
    status: "PENDING",
    cancellation_reason: null,
    rescheduled_from_id: null,
    expires_at: responseDeadline(now, slot.start_time),
    created_at: now,
    updated_at: now,
  };

  try {
    if (!(await repo.insertWithHold(env.DB, row, slot.version))) throw conflict("This time slot has already been booked.");
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (String(e).includes("UNIQUE")) throw conflict("This time slot has already been booked.");
    throw e;
  }
  await recordAudit(env.DB, {
    userId: user.id,
    service: "booking",
    action: "BOOKING_CREATED",
    entityType: "BOOKING",
    entityId: row.id,
    metadata: { awaitingPayment },
  });

  if (awaitingPayment) {
    await createNotification(env.DB, {
      userId: user.id,
      bookingId: row.id,
      type: "BOOKING_CREATED",
      title: "Booking created",
      message: `Complete the payment to confirm your session on ${formatUtc(row.scheduled_start)}`,
    });
    return detailOf(env.DB, row.id, "STUDENT");
  }

  await createNotification(env.DB, {
    userId: user.id,
    bookingId: row.id,
    type: "BOOKING_CREATED",
    title: "Booking created",
    message: `Your request for the session on ${formatUtc(row.scheduled_start)} was sent to the mentor`,
  });
  await createNotification(env.DB, {
    userId: mentor.user_id,
    bookingId: row.id,
    type: "BOOKING_CREATED",
    title: "New booking request",
    message: `A student asked for the session on ${formatUtc(row.scheduled_start)}. Accept or decline it`,
  });
  await bookingEmail(env.DB, "REQUESTED", row.id);
  return detailOf(env.DB, row.id, "STUDENT");
}

export async function listBookings(env: Env, user: CurrentUser, q: ListBookingsQuery): Promise<Page<BookingResponse>> {
  let column: "student_id" | "mentor_id" = "student_id";
  let ownerId: string | null = user.id;
  const viewer: Party = user.role === "STUDENT" ? "STUDENT" : user.role === "MENTOR" ? "MENTOR" : "ADMIN";
  if (user.role === "MENTOR") {
    column = "mentor_id";
    ownerId = await repo.findMentorIdByUser(env.DB, user.id);
  }
  if (!ownerId) return toPage([], q, 0);
  const { rows, total } = await repo.listBy(env.DB, column, ownerId, q.status ?? null, q.size, offsetOf(q));
  return toPage(rows.map((r) => responseFor(r, viewer)), q, total);
}

export async function getBooking(env: Env, user: CurrentUser, id: string): Promise<BookingResponse> {
  const { party } = await loadWithParty(env.DB, id, user, ["STUDENT", "MENTOR", "ADMIN"]);
  return detailOf(env.DB, id, party);
}

export async function acceptBooking(env: Env, user: CurrentUser, id: string): Promise<BookingResponse> {
  const booking = await loadForParty(env.DB, id, user, ["MENTOR"]);
  if (booking.status === "CONFIRMED") return detailOf(env.DB, id, "MENTOR");
  if (booking.status !== "PENDING") throw conflict("Booking is not PENDING");

  const latestPayment = await paymentRepo.findLatestByBookingId(env.DB, booking.id);
  if (latestPayment && latestPayment.status !== "PAID") {
    throw conflict("Payment must be completed before accepting this booking");
  }

  if (booking.expires_at && booking.expires_at <= nowIso()) throw conflict("Booking has expired");
  if (await confirmBooking(env, booking, "MENTOR")) {
    await recordAudit(env.DB, { userId: user.id, service: "booking", action: "BOOKING_ACCEPTED", entityType: "BOOKING", entityId: id });
  }

  const updated = (await repo.findById(env.DB, id))!;
  if (updated.status !== "CONFIRMED") throw conflict("Booking was cancelled or expired");
  return detailOf(env.DB, id, "MENTOR");
}

export async function declineBooking(
  env: Env,
  user: CurrentUser,
  id: string,
  req: CancelBookingRequest,
): Promise<BookingResponse> {
  const booking = await loadForParty(env.DB, id, user, ["MENTOR"]);
  if (booking.status !== "PENDING") throw conflict("Booking is not PENDING");

  if (!(await repo.cancel(env.DB, booking, req.reason || "Declined by the mentor", nowIso()))) {
    throw conflict("Booking is not PENDING");
  }
  await recordAudit(env.DB, { userId: user.id, service: "booking", action: "BOOKING_DECLINED", entityType: "BOOKING", entityId: id });
  await createNotification(env.DB, {
    userId: booking.student_id,
    bookingId: id,
    type: "BOOKING_CANCELLED",
    title: "Booking declined",
    message: `The mentor declined the session on ${formatUtc(booking.scheduled_start)}`,
  });
  await bookingEmail(env.DB, "DECLINED", id);
  return detailOf(env.DB, id, "MENTOR");
}

// only the mentor moves a session directly; a student asks through a slot change request
export async function rescheduleBooking(
  env: Env,
  user: CurrentUser,
  id: string,
  req: RescheduleBookingRequest,
): Promise<BookingResponse> {
  const booking = await repo.findById(env.DB, id);
  if (!booking) throw notFound("Booking not found");
  const party = await partyOf(env.DB, booking, user);
  if (party === "STUDENT") {
    throw forbidden("A session can only be moved by the mentor. Send a slot change request instead");
  }
  if (party !== "MENTOR") throw forbidden("Not allowed for this booking");
  return await moveBooking(env, booking, req.slotId, user.id);
}

// the old booking becomes RESCHEDULED and a new one keeps its status on the new slot; only the mentor moves it
export async function moveBooking(env: Env, booking: BookingRow, slotId: string, actorId: string): Promise<BookingResponse> {
  if (booking.status !== "PENDING" && booking.status !== "CONFIRMED") throw conflict("Booking cannot be rescheduled");
  requireChangeWindow(booking, "rescheduled");

  const slot = await repo.findSlot(env.DB, slotId);
  if (!slot) throw notFound("Slot not found");
  if (slot.mentor_id !== booking.mentor_id) throw conflict("The new slot must belong to the same mentor");
  if (slot.status !== "AVAILABLE" || Date.parse(slot.start_time) <= Date.now()) throw conflict("Slot is not available");
  const length = (start: string, end: string) => Date.parse(end) - Date.parse(start);
  if (length(slot.start_time, slot.end_time) !== length(booking.scheduled_start, booking.scheduled_end)) {
    throw conflict("The new slot must have the same length");
  }

  const now = nowIso();
  const confirmed = booking.status === "CONFIRMED";
  const row: BookingRow = {
    ...booking,
    id: newId(),
    slot_id: slot.id,
    scheduled_start: slot.start_time,
    scheduled_end: slot.end_time,
    rescheduled_from_id: booking.id,
    expires_at: confirmed ? null : responseDeadline(now, slot.start_time),
    created_at: now,
    updated_at: now,
  };

  try {
    if (!(await repo.reschedule(env.DB, booking, row, slot.version, confirmed ? newId() : null))) {
      throw conflict("Slot is not available");
    }
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if (String(e).includes("UNIQUE")) throw conflict("Slot is already booked");
    throw e;
  }

  // an open slot change request for the old booking is answered by this move
  await requests.resolveOpen(env.DB, booking.id, "APPROVED", now, { newBookingId: row.id });
  await recordAudit(env.DB, {
    userId: actorId,
    service: "booking",
    action: "BOOKING_RESCHEDULED",
    entityType: "BOOKING",
    entityId: row.id,
    metadata: { previousBookingId: booking.id },
  });

  const message = `The session on ${formatUtc(booking.scheduled_start)} moved to ${formatUtc(row.scheduled_start)}`;
  await createNotification(env.DB, { userId: row.student_id, bookingId: row.id, type: "BOOKING_RESCHEDULED", title: "Booking rescheduled", message });
  const mentorUser = await mentorUserId(env.DB, row.mentor_id);
  if (mentorUser) {
    await createNotification(env.DB, { userId: mentorUser, bookingId: row.id, type: "BOOKING_RESCHEDULED", title: "Booking rescheduled", message });
  }
  await bookingEmail(env.DB, "RESCHEDULED", row.id, { previousStart: booking.scheduled_start });
  return detailOf(env.DB, row.id, "MENTOR");
}

export async function cancelBooking(
  env: Env,
  user: CurrentUser,
  id: string,
  req: CancelBookingRequest,
): Promise<BookingResponse> {
  const { booking, party } = await loadWithParty(env.DB, id, user, ["STUDENT", "MENTOR"]);
  if (booking.status !== "PENDING" && booking.status !== "CONFIRMED") throw conflict("Booking is not cancellable");
  requireChangeWindow(booking, "cancelled");

  if (!(await repo.cancel(env.DB, booking, req.reason || null, nowIso()))) throw conflict("Booking is not cancellable");
  const updated = (await repo.findById(env.DB, id))!;
  await requests.resolveOpen(env.DB, id, "CANCELLED", nowIso());
  await recordAudit(env.DB, { userId: user.id, service: "booking", action: "BOOKING_CANCELLED", entityType: "BOOKING", entityId: id });

  const message = `The session on ${formatUtc(updated.scheduled_start)} was cancelled`;
  await createNotification(env.DB, { userId: updated.student_id, bookingId: id, type: "BOOKING_CANCELLED", title: "Booking cancelled", message });
  const mentorUser = await mentorUserId(env.DB, updated.mentor_id);
  if (mentorUser) {
    await createNotification(env.DB, { userId: mentorUser, bookingId: id, type: "BOOKING_CANCELLED", title: "Booking cancelled", message });
  }
  await bookingEmail(env.DB, "CANCELLED", id, { cancelledBy: user.role === "MENTOR" ? "MENTOR" : "STUDENT" });
  return detailOf(env.DB, id, party);
}

// every booking for the admin console, filtered on scheduled_start, with the mentor's current link and the notes
export async function listAdminBookings(env: Env, q: AdminListBookingsQuery): Promise<Page<AdminBookingResponse>> {
  const { fromIso, toIso } = toUtcBounds(q.from, q.to);
  const { rows, total } = await repo.listForAdmin(
    env.DB,
    { fromIso, toIso, status: q.status ?? null, userId: q.userId ?? null },
    q.size,
    offsetOf(q),
  );
  return toPage(rows.map(toAdminBookingResponse), q, total);
}
