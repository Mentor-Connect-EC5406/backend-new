import * as repo from "../repository/notification.repository";
import { type NewEmail, queueEmail } from "./email.service";

export type BookingEmailEvent = "REQUESTED" | "CONFIRMED" | "DECLINED" | "EXPIRED" | "RESCHEDULED" | "CANCELLED" | "REMINDER_24H";

export const LINK_TO_FOLLOW = "Your mentor has not added the meeting link yet. We will send it to you as soon as they do.";
export const ADD_YOUR_LINK = "You have not added your meeting link yet. Add it on your profile so your student can join.";

// RESCHEDULED needs the old start time, CANCELLED who cancelled, CONFIRMED whether a payment confirmed it
export type BookingEmailExtra = { previousStart?: string; cancelledBy?: "STUDENT" | "MENTOR"; confirmedBy?: "MENTOR" | "PAYMENT" };

// frontend session pages use the booking id, as in web-UI src/app/paths.ts
export const studentSession = (id: string) => `/student/sessions/${id}`;
export const mentorSession = (id: string) => `/mentor/sessions/${id}`;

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
  // the mentor's own link, both people get it once the booking is confirmed (and paid)
  const link = b.meeting_url ? `\nMeeting link: ${b.meeting_url}` : "";
  const studentLink = b.meeting_url ? (b.link_open === 1 ? link : "") : `\n\n${LINK_TO_FOLLOW}`;
  const mentorLink = b.meeting_url ? link : `\n\n${ADD_YOUR_LINK}`;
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
        toStudent("BOOKING_CONFIRMED", "Your session is confirmed", `${paid ? `Your payment was received and your session with ${b.mentor_name} is confirmed.` : `${b.mentor_name} accepted your booking.`}\n\nDate: ${when}${topic}${studentLink}`),
        toMentor("BOOKING_CONFIRMED", "Session confirmed", `${paid ? `${b.student_name} paid for a session with you, so it is confirmed.` : `You confirmed a session with ${b.student_name}.`}\n\nDate: ${when}${topic}${mentorLink}`),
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
        toStudent("BOOKING_RESCHEDULED", "Your session was rescheduled", `Your session with ${b.mentor_name} was moved.\n\nNew date: ${when}${from}${pending ? "\n\nThe mentor still needs to accept the request." : studentLink}`),
        toMentor("BOOKING_RESCHEDULED", "A session was rescheduled", `Your session with ${b.student_name} was moved.\n\nNew date: ${when}${from}${pending ? "\n\nPlease accept or decline the new time." : mentorLink}`),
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
    case "REMINDER_24H": {
      // the 24 hour window also catches sessions confirmed only a few hours ahead, so no "tomorrow"
      const subject = "Reminder: your session is coming up";
      return [
        toStudent("BOOKING_REMINDER_24H", subject, `Your session with ${b.mentor_name} starts within the next 24 hours.\n\nDate: ${when}${topic}${studentLink}`),
        toMentor("BOOKING_REMINDER_24H", subject, `Your session with ${b.student_name} starts within the next 24 hours.\n\nDate: ${when}${topic}${mentorLink}`),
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

// cron: email reminder for sessions starting in 1 to 24 hours; the 1 hour reminder is the booking module's
export async function queueSessionReminders(db: D1Database): Promise<void> {
  const now = Date.now();
  const at = (ms: number) => new Date(now + ms).toISOString();
  try {
    for (const id of await repo.findBookingsToRemind(db, "BOOKING_REMINDER_24H", at(HOUR_MS), at(24 * HOUR_MS), REMINDER_BATCH)) {
      await bookingEmail(db, "REMINDER_24H", id);
    }
  } catch (err) {
    console.error(`24 hour session reminders not queued: ${String(err)}`);
  }
}
