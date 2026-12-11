import { recordAudit } from "../../analytic/service/audit.service";
import { conflict, notFound } from "../../exception/api-error";
import type { CurrentUser } from "../../config/current-user";
import type { Env } from "../../config/env";
import { formatSessionTime, studentSession } from "../../notification/service/booking-email.service";
import { notifyWithEmail } from "../../notification/service/notification.service";
import { toSessionResponse, type BookingResponse, type CompleteSessionRequest, type SessionResponse } from "../dto/booking.dto";
import * as repo from "../repository/session.repository";
import { findDetail, loadForParty, loadWithParty, meetingUrlFor, responseFor, type Party } from "./booking.service";

const EARLY_START_MINUTES = 15;

async function loadSession(db: D1Database, bookingId: string) {
  const session = await repo.findByBooking(db, bookingId);
  if (!session) throw notFound("Session not found, the booking is not confirmed yet");
  return session;
}

// the session with the mentor's current link, under the same rule as the booking
async function sessionOf(db: D1Database, bookingId: string, viewer: Party): Promise<SessionResponse> {
  const session = await loadSession(db, bookingId);
  return toSessionResponse(session, meetingUrlFor(await findDetail(db, bookingId), viewer));
}

export async function getSession(env: Env, user: CurrentUser, bookingId: string): Promise<SessionResponse> {
  const { party } = await loadWithParty(env.DB, bookingId, user, ["STUDENT", "MENTOR"]);
  return sessionOf(env.DB, bookingId, party);
}

export async function startSession(env: Env, user: CurrentUser, bookingId: string): Promise<SessionResponse> {
  const booking = await loadForParty(env.DB, bookingId, user, ["MENTOR"]);
  if (booking.status !== "CONFIRMED") throw conflict("Booking is not CONFIRMED");
  const session = await loadSession(env.DB, bookingId);
  if (session.status !== "SCHEDULED") throw conflict("Session already started");

  const now = Date.now();
  if (now < Date.parse(booking.scheduled_start) - EARLY_START_MINUTES * 60000) throw conflict("Too early to start the session");
  if (now > Date.parse(booking.scheduled_end)) throw conflict("Too late to start the session");

  const result = await repo.start(env.DB, session.id, new Date(now).toISOString());
  if (result.meta.changes !== 1) throw conflict("Session already started");
  await recordAudit(env.DB, { userId: user.id, service: "booking", action: "SESSION_STARTED", entityType: "BOOKING", entityId: bookingId });
  return sessionOf(env.DB, bookingId, "MENTOR");
}

// the mentor marks the session done once it has started and writes notes the student sees; then the student can review
export async function completeSession(
  env: Env,
  user: CurrentUser,
  bookingId: string,
  req: CompleteSessionRequest,
): Promise<BookingResponse> {
  const booking = await loadForParty(env.DB, bookingId, user, ["MENTOR"]);
  if (booking.status === "COMPLETED") throw conflict("This session is already completed");
  if (booking.status !== "CONFIRMED") throw conflict("Booking is not CONFIRMED");
  if (Date.now() < Date.parse(booking.scheduled_start)) throw conflict("The session has not started yet");
  const session = await loadSession(env.DB, bookingId);

  if (!(await repo.complete(env.DB, session.id, bookingId, req.notes, new Date().toISOString()))) {
    throw conflict("This session is already completed");
  }
  await recordAudit(env.DB, { userId: user.id, service: "booking", action: "SESSION_COMPLETED", entityType: "BOOKING", entityId: bookingId });

  const detail = await findDetail(env.DB, bookingId);
  await notifyWithEmail(env.DB, {
    userId: booking.student_id,
    bookingId,
    type: "SESSION_COMPLETED",
    title: "Your session is complete",
    message: `${detail.mentor_name} marked your session on ${formatSessionTime(booking.scheduled_start)} as done.\n\nNotes from your mentor:\n${req.notes}\n\nHow did it go? Leave a review for ${detail.mentor_name}.`,
    actionPath: studentSession(bookingId),
    key: `${bookingId}:${booking.student_id}`,
  });
  return responseFor(detail, "MENTOR");
}
