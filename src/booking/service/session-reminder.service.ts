import {
  ADD_YOUR_LINK,
  formatSessionTime,
  LINK_TO_FOLLOW,
  mentorSession,
  studentSession,
} from "../../notification/service/booking-email.service";
import { notifyWithEmail } from "../../notification/service/notification.service";
import * as repo from "../repository/booking.repository";
import { findDetail, meetingUrlFor } from "./booking.service";

const BATCH = 50;
const HOUR_MS = 3600_000;
const MAX_COMPLETION_REMINDERS = 2;

// cron: 1 hour before the start both people get the time and the current link, once
export async function sendSessionReminders(db: D1Database): Promise<void> {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  try {
    for (const id of await repo.findDueReminders(db, nowIso, new Date(now + HOUR_MS).toISOString(), BATCH)) {
      if (!(await repo.claimReminder(db, id, nowIso))) continue;
      const b = await findDetail(db, id);
      const when = formatSessionTime(b.scheduled_start);
      const studentUrl = meetingUrlFor(b, "STUDENT", now);
      const mentorUserId = (await repo.findMentor(db, b.mentor_id))?.user_id;
      await notifyWithEmail(db, {
        userId: b.student_id,
        bookingId: id,
        type: "SESSION_REMINDER",
        title: "Your session starts in 1 hour",
        message: `Your session with ${b.mentor_name} starts in 1 hour.\n\nDate: ${when}\n\n${studentUrl ? `Meeting link: ${studentUrl}` : LINK_TO_FOLLOW}`,
        actionPath: studentSession(id),
        key: `${id}:${b.student_id}`,
      });
      if (mentorUserId) {
        await notifyWithEmail(db, {
          userId: mentorUserId,
          bookingId: id,
          type: "SESSION_REMINDER",
          title: "Your session starts in 1 hour",
          message: `Your session with ${b.student_name} starts in 1 hour.\n\nDate: ${when}\n\n${b.mentor_meeting_url ? `Meeting link: ${b.mentor_meeting_url}` : `${ADD_YOUR_LINK} Do it now, the session starts soon.`}`,
          actionPath: mentorSession(id),
          key: `${id}:${mentorUserId}`,
        });
      }
    }
  } catch (err) {
    console.error(`1 hour session reminders not sent: ${String(err)}`);
  }
}

// cron: once a session has ended the mentor is asked to mark it done, again a day later, then never
export async function sendCompletionReminders(db: D1Database): Promise<void> {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  try {
    const due = await repo.findDueCompletionReminders(db, nowIso, new Date(now - 24 * HOUR_MS).toISOString(), BATCH);
    for (const { id, completion_reminder_count: count } of due) {
      if (count >= MAX_COMPLETION_REMINDERS || !(await repo.claimCompletionReminder(db, id, count, nowIso))) continue;
      const b = await findDetail(db, id);
      const mentorUserId = (await repo.findMentor(db, b.mentor_id))?.user_id;
      if (!mentorUserId) continue;
      await notifyWithEmail(db, {
        userId: mentorUserId,
        bookingId: id,
        type: "SESSION_COMPLETION_REMINDER",
        title: "Mark your session as done",
        message: `Was your session with ${b.student_name} on ${formatSessionTime(b.scheduled_start)} done? Mark it as done and add notes for ${b.student_name}.`,
        actionPath: mentorSession(id),
        key: `${id}:${count + 1}`,
      });
    }
  } catch (err) {
    console.error(`completion reminders not sent: ${String(err)}`);
  }
}
