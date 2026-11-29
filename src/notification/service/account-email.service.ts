import * as repo from "../repository/notification.repository";
import { type NewEmail, queueEmail } from "./email.service";

// frontend pages the email buttons open, as in web-UI src/app/paths.ts
export const EMAIL_PATHS = {
  studentHome: "/student",
  // the mentor dashboard shows the verification status and upload
  mentorHome: "/mentor",
  mentorAvailability: "/mentor/availability",
  adminVerification: "/admin/verification",
};

// an email problem must never fail the request that triggered it
async function queueAll(db: D1Database, emails: NewEmail[]) {
  for (const e of emails) {
    try {
      await queueEmail(db, e);
    } catch (err) {
      console.error(`email ${e.type} for ${e.userId} not queued: ${String(err)}`);
    }
  }
}

async function lookup<T>(fn: () => Promise<T>): Promise<T | null> {
  try {
    return await fn();
  } catch (err) {
    console.error(`email recipients not loaded: ${String(err)}`);
    return null;
  }
}

export async function welcomeEmail(db: D1Database, user: { id: string; role: string }) {
  const message =
    user.role === "MENTOR"
      ? "Welcome to MentorConnect! Your mentor account is ready.\n\nNext, complete your mentor profile and submit your verification document. Students can find and book you after an admin approves your profile."
      : "Welcome to MentorConnect! Your student account is ready.\n\nYou can now browse mentors, save the ones you like and book your first session.";
  await queueAll(db, [
    {
      userId: user.id,
      type: "WELCOME",
      subject: "Welcome to MentorConnect",
      message,
      actionPath: user.role === "MENTOR" ? EMAIL_PATHS.mentorHome : EMAIL_PATHS.studentHome,
      dedupeKey: `WELCOME:${user.id}`,
    },
  ]);
}

// mentor gets an acknowledgement, every active admin gets a review request
export async function verificationSubmittedEmails(db: D1Database, verificationId: string, mentorId: string) {
  const found = await lookup(async () => ({ mentor: await repo.findMentorUser(db, mentorId), admins: await repo.activeAdminIds(db) }));
  if (!found?.mentor) return;
  const { mentor, admins } = found;
  const name = `${mentor.first_name} ${mentor.last_name}`;
  await queueAll(db, [
    {
      userId: mentor.id,
      type: "VERIFICATION_SUBMITTED",
      subject: "We received your verification document",
      message: "Thank you for submitting your verification document. An admin will review it and you will get an email with the result.",
      actionPath: EMAIL_PATHS.mentorHome,
      dedupeKey: `VERIFICATION_SUBMITTED:${verificationId}:${mentor.id}`,
    },
    ...admins.map((adminId) => ({
      userId: adminId,
      type: "VERIFICATION_REVIEW_REQUESTED",
      subject: "New mentor verification to review",
      message: `${name} submitted a verification document. Please review it in the admin dashboard.`,
      actionPath: EMAIL_PATHS.adminVerification,
      dedupeKey: `VERIFICATION_SUBMITTED:${verificationId}:${adminId}`,
    })),
  ]);
}

export async function verificationReviewedEmail(
  db: D1Database,
  v: { id: string; mentorId: string; status: "APPROVED" | "REJECTED"; reviewNote: string | null },
) {
  const mentor = await lookup(() => repo.findMentorUser(db, v.mentorId));
  if (!mentor) return;
  const email: NewEmail =
    v.status === "APPROVED"
      ? {
          userId: mentor.id,
          type: "VERIFICATION_APPROVED",
          subject: "Your mentor profile is approved",
          message: "Good news! Your mentor profile is approved. Students can now find you and book your available time slots.\n\nAdd your availability so students can book sessions with you.",
          actionPath: EMAIL_PATHS.mentorAvailability,
          dedupeKey: `VERIFICATION_APPROVED:${v.id}`,
        }
      : {
          userId: mentor.id,
          type: "VERIFICATION_REJECTED",
          subject: "Your mentor verification needs changes",
          message: `Your verification was not approved.\n\nReason from the admin: ${v.reviewNote ?? "-"}\n\nPlease update your details and submit a new verification document.`,
          actionPath: EMAIL_PATHS.mentorHome,
          dedupeKey: `VERIFICATION_REJECTED:${v.id}`,
        };
  await queueAll(db, [email]);
}
