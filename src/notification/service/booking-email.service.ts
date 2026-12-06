import * as repo from "../repository/notification.repository";
import { type NewEmail, queueEmail } from "./email.service";

export type BookingEmailEvent =
  | "REQUESTED"
  | "CONFIRMED"
  | "DECLINED"
  | "EXPIRED"
  | "RESCHEDULED"
  | "CANCELLED"
  | "REMINDER_24H"
  | "REMINDER_1H";

// RESCHEDULED needs the old start time, CANCELLED who cancelled, CONFIRMED whether a payment confirmed it
export type BookingEmailExtra = { previousStart?: string; cancelledBy?: "STUDENT" | "MENTOR"; confirmedBy?: "MENTOR" | "PAYMENT" };

// frontend session pages use the booking id, as in web-UI src/app/paths.ts
const studentSession = (id: string) => `/student/sessions/${id}`;
const mentorSession = (id: string) => `/mentor/sessions/${id}`;

// "Mon, 30 Nov 2026, 3:30 PM (Sri Lanka time)"
export const formatSessionTime = (iso: string) =>
  `${new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Colombo",
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(iso))} (Sri Lanka time)`;

function emailsFor(event: BookingEmailEvent, b: repo.BookingEmailRow, extra: BookingEmailExtra): NewEmail[] {
  const when = formatSessionTime(b.scheduled_start);
  const topic = b.topic ? `\nTopic: ${b.topic}` : "";
  const link = b.meeting_url ? `\nMeeting link: ${b.meeting_url}` : "";
  const toStudent = (type: string, subject: string, message: string): NewEmail => ({
    userId: b.student_id,
    type,
    subject,
    message,
    actionPath: studentSession(b.id),
    dedupeKey: `${type}:${b.id}:${b.student_id}`,
  });
  const toMentor = (type: string, subject: string, message: string): NewEmail => ({
    userId: b.mentor_user_id,
    type,
    subject,
    message,
    actionPath: mentorSession(b.id),
    dedupeKey: `${type}:${b.id}:${b.mentor_user_id}`,
  });

  switch (event) {
    case "REQUESTED":
      return [
        toStudent("BOOKING_REQUESTED", "Your booking request was sent", `Your request for a session with ${b.mentor_name} was sent.\n\nDate: ${when}${topic}\n\nThe mentor has up to 24 hours to accept it. We will email you when they respond.`),
        toMentor("BOOKING_REQUESTED", "New booking request", `${b.student_name} asked for a session with you.\n\nDate: ${when}${topic}\n\nPlease accept or decline it within 24 hours, or it is cancelled automatically.`),
      ];
    case "CONFIRMED": {
      const paid = extra.confirmedBy === "PAYMENT";
      return [
        toStudent("BOOKING_CONFIRMED", "Your session is confirmed", `${paid ? `Your payment was received and your session with ${b.mentor_name} is confirmed.` : `${b.mentor_name} accepted your booking.`}\n\nDate: ${when}${topic}${link}\n\nJoin the meeting at the session time.`),
        toMentor("BOOKING_CONFIRMED", "Session confirmed", `${paid ? `${b.student_name} paid for a session with you, so it is confirmed. No action is needed.` : `You confirmed a session with ${b.student_name}.`}\n\nDate: ${when}${topic}${link}`),
      ];
    }
    case "DECLINED": {
      const reason = b.cancellation_reason ? `\nReason: ${b.cancellation_reason}` : "";
      return [toStudent("BOOKING_DECLINED", "Your booking request was declined", `${b.mentor_name} declined your session request.\n\nDate: ${when}${reason}\n\nYou can book another time slot with this mentor or find another mentor.`)];
    }
    case "EXPIRED":
      return [
        toStudent("BOOKING_EXPIRED", "Your booking request expired", `${b.mentor_name} did not respond in time, so your request was cancelled.\n\nDate: ${when}\n\nYou can book another time slot.`),
        toMentor("BOOKING_EXPIRED", "A booking request expired", `The session request from ${b.student_name} was cancelled because it was not answered in time.\n\nDate: ${when}`),
      ];
    case "RESCHEDULED": {
      // b is the new booking; a PENDING one still waits for the mentor
      const from = extra.previousStart ? `\nPrevious date: ${formatSessionTime(extra.previousStart)}` : "";
      const pending = b.status === "PENDING";
      return [
        toStudent("BOOKING_RESCHEDULED", "Your session was rescheduled", `Your session with ${b.mentor_name} was moved.\n\nNew date: ${when}${from}${pending ? "" : link}${pending ? "\n\nThe mentor still needs to accept the request." : ""}`),
        toMentor("BOOKING_RESCHEDULED", "A session was rescheduled", `${b.student_name} moved their session with you.\n\nNew date: ${when}${from}${pending ? "" : link}${pending ? "\n\nPlease accept or decline the new time." : ""}`),
      ];
    }
    case "CANCELLED": {
      const by = extra.cancelledBy === "MENTOR" ? b.mentor_name : b.student_name;
      const reason = b.cancellation_reason ? `\nReason: ${b.cancellation_reason}` : "";
      return [
        toStudent("BOOKING_CANCELLED", "Your session was cancelled", `The session with ${b.mentor_name} was cancelled by ${by}.\n\nDate: ${when}${reason}\n\nYou can book another time slot.`),
        toMentor("BOOKING_CANCELLED", "A session was cancelled", `The session with ${b.student_name} was cancelled by ${by}.\n\nDate: ${when}${reason}`),
      ];
    }
    case "REMINDER_24H":
    case "REMINDER_1H": {
      // the 24 hour window also catches sessions confirmed only a few hours ahead, so no "tomorrow"
      const soon = event === "REMINDER_1H" ? "in about 1 hour" : "within the next 24 hours";
      const subject = event === "REMINDER_1H" ? "Your session starts in 1 hour" : "Reminder: your session is coming up";
      return [
        toStudent(`BOOKING_${event}`, subject, `Your session with ${b.mentor_name} starts ${soon}.\n\nDate: ${when}${topic}${link}`),
        toMentor(`BOOKING_${event}`, subject, `Your session with ${b.student_name} starts ${soon}.\n\nDate: ${when}${topic}${link}`),
      ];
    }
  }
}

// an email problem must never fail the booking action that triggered it
export async function bookingEmail(db: D1Database, event: BookingEmailEvent, bookingId: string, extra: BookingEmailExtra = {}) {
  try {
    const booking = await repo.findBookingForEmail(db, bookingId);
    if (!booking) return;
    for (const email of emailsFor(event, booking, extra)) await queueEmail(db, email);
  } catch (err) {
    console.error(`booking email ${event} for ${bookingId} not queued: ${String(err)}`);
  }
}

const REMINDER_BATCH = 50;
const HOUR_MS = 3600_000;

// cron: 24 hour reminder for sessions starting in 1 to 24 hours, 1 hour reminder inside the last hour
export async function queueSessionReminders(db: D1Database): Promise<void> {
  const now = Date.now();
  const at = (ms: number) => new Date(now + ms).toISOString();
  const windows: [BookingEmailEvent, string, string][] = [
    ["REMINDER_1H", at(0), at(HOUR_MS)],
    ["REMINDER_24H", at(HOUR_MS), at(24 * HOUR_MS)],
  ];
  for (const [event, from, to] of windows) {
    try {
      const ids = await repo.findBookingsToRemind(db, `BOOKING_${event}`, from, to, REMINDER_BATCH);
      for (const id of ids) await bookingEmail(db, event, id);
    } catch (err) {
      console.error(`session reminders ${event} not queued: ${String(err)}`);
    }
  }
}
