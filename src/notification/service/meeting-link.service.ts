import * as repo from "../repository/notification.repository";
import { formatSessionTime, studentSession } from "./booking-email.service";
import { notifyWithEmail } from "./notification.service";

const LINK_BATCH = 100;

// the mentor saved a link: students with a confirmed session that has not ended get it (READY the first time, CHANGED after)
export async function notifyMeetingLinkChanged(db: D1Database, mentorId: string, url: string, hadLink: boolean, updatedAt: string) {
  try {
    for (const b of await repo.findOpenBookingsOfMentor(db, mentorId, new Date().toISOString(), LINK_BATCH)) {
      const when = formatSessionTime(b.scheduled_start);
      await notifyWithEmail(db, {
        userId: b.student_id,
        bookingId: b.id,
        type: hadLink ? "MEETING_LINK_CHANGED" : "MEETING_LINK_READY",
        title: hadLink ? "Your mentor changed the meeting link" : "Your meeting link is ready",
        message: hadLink
          ? `${b.mentor_name} changed the meeting link for your session on ${when}.\n\nNew meeting link: ${url}`
          : `${b.mentor_name} added the meeting link for your session on ${when}.\n\nMeeting link: ${url}`,
        actionPath: studentSession(b.id),
        // a retry of the same save does not send twice
        key: `${b.id}:${updatedAt}`,
      });
    }
  } catch (err) {
    console.error(`meeting link change for mentor ${mentorId} not sent: ${String(err)}`);
  }
}
