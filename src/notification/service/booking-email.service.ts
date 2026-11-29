import * as repo from "../repository/notification.repository";
import { type NewEmail, queueEmail } from "./email.service";

export type BookingEmailEvent = "REQUESTED" | "CONFIRMED" | "DECLINED" | "EXPIRED";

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

function emailsFor(event: BookingEmailEvent, b: repo.BookingEmailRow): NewEmail[] {
  const when = formatSessionTime(b.scheduled_start);
  const topic = b.topic ? `\nTopic: ${b.topic}` : "";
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
      const link = b.meeting_url ? `\nMeeting link: ${b.meeting_url}` : "";
      return [
        toStudent("BOOKING_CONFIRMED", "Your session is confirmed", `${b.mentor_name} accepted your booking.\n\nDate: ${when}${topic}${link}\n\nJoin the meeting at the session time.`),
        toMentor("BOOKING_CONFIRMED", "Session confirmed", `You confirmed a session with ${b.student_name}.\n\nDate: ${when}${topic}${link}`),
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
  }
}

// an email problem must never fail the booking action that triggered it
export async function bookingEmail(db: D1Database, event: BookingEmailEvent, bookingId: string) {
  try {
    const booking = await repo.findBookingForEmail(db, bookingId);
    if (!booking) return;
    for (const email of emailsFor(event, booking)) await queueEmail(db, email);
  } catch (err) {
    console.error(`booking email ${event} for ${bookingId} not queued: ${String(err)}`);
  }
}
