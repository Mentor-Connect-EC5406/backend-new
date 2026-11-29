import { type NewEmail, queueAll } from "./email.service";

// frontend list pages for long-term programs, as in web-UI src/app/paths.ts
const STUDENT_PROGRAMS = "/student/mentorships";
const MENTOR_PROGRAMS = "/mentor/mentorships";

export type ProgramEmailEvent = "REQUESTED" | "ACCEPTED" | "DECLINED" | "COMPLETED" | "CANCELLED" | "EXPIRED";

export type ProgramForEmail = {
  id: string;
  title: string;
  startDate: string;
  durationMonths: number;
  studentId: string;
  studentName: string;
  mentorUserId: string;
  mentorName: string;
};

export type TaskForEmail = { id: string; title: string; dueDate: string | null; priority: string; status: string; updatedAt: string };

const toStudent = (p: ProgramForEmail, type: string, subject: string, message: string, key = `${type}:${p.id}`): NewEmail => ({
  userId: p.studentId,
  type,
  subject,
  message,
  actionPath: STUDENT_PROGRAMS,
  dedupeKey: `${key}:${p.studentId}`,
});

const toMentor = (p: ProgramForEmail, type: string, subject: string, message: string, key = `${type}:${p.id}`): NewEmail => ({
  userId: p.mentorUserId,
  type,
  subject,
  message,
  actionPath: MENTOR_PROGRAMS,
  dedupeKey: `${key}:${p.mentorUserId}`,
});

function programEmails(event: ProgramEmailEvent, p: ProgramForEmail, cancelledBy?: "STUDENT" | "MENTOR"): NewEmail[] {
  const details = `Program: ${p.title}\nStart date: ${p.startDate}\nDuration: ${p.durationMonths} months`;
  switch (event) {
    case "REQUESTED":
      return [
        toStudent(p, "PROGRAM_REQUESTED", "Your mentorship request was sent", `Your long-term mentorship request was sent to ${p.mentorName}.\n\n${details}\n\nWe will email you when the mentor responds.`),
        toMentor(p, "PROGRAM_REQUESTED", "New long-term mentorship request", `${p.studentName} asked you for a long-term mentorship program.\n\n${details}\n\nPlease accept or decline it before the start date.`),
      ];
    case "ACCEPTED":
      return [toStudent(p, "PROGRAM_ACCEPTED", "Your mentorship request was accepted", `${p.mentorName} accepted your long-term mentorship program.\n\n${details}\n\nYour mentor will add goals and tasks for you.`)];
    case "DECLINED":
      return [toStudent(p, "PROGRAM_DECLINED", "Your mentorship request was declined", `${p.mentorName} declined your long-term mentorship request.\n\n${details}\n\nYou can send a request to another mentor.`)];
    case "COMPLETED":
      return [toStudent(p, "PROGRAM_COMPLETED", "Your mentorship program is completed", `${p.mentorName} marked your long-term mentorship program as completed. Congratulations!\n\n${details}`)];
    case "CANCELLED":
      return cancelledBy === "MENTOR"
        ? [toStudent(p, "PROGRAM_CANCELLED", "Your mentorship program was cancelled", `${p.mentorName} cancelled your long-term mentorship program.\n\n${details}`)]
        : [toMentor(p, "PROGRAM_CANCELLED", "A mentorship program was cancelled", `${p.studentName} cancelled their long-term mentorship program with you.\n\n${details}`)];
    case "EXPIRED":
      return [toStudent(p, "PROGRAM_EXPIRED", "Your mentorship request expired", `${p.mentorName} did not accept your request before the start date, so it was cancelled.\n\n${details}\n\nYou can send a new request with a later start date.`)];
  }
}

export const programEmail = (db: D1Database, event: ProgramEmailEvent, p: ProgramForEmail, cancelledBy?: "STUDENT" | "MENTOR") =>
  queueAll(db, programEmails(event, p, cancelledBy));

const taskDetails = (t: TaskForEmail) => `Task: ${t.title}\nDue date: ${t.dueDate ?? "not set"}\nPriority: ${t.priority}`;

// D8 action items: new and changed tasks go to the student, a finished task to the mentor
export const taskAssignedEmail = (db: D1Database, p: ProgramForEmail, t: TaskForEmail) =>
  queueAll(db, [toStudent(p, "TASK_ASSIGNED", "New task from your mentor", `${p.mentorName} gave you a new task in "${p.title}".\n\n${taskDetails(t)}`, `TASK_ASSIGNED:${t.id}`)]);

export const taskUpdatedEmail = (db: D1Database, p: ProgramForEmail, t: TaskForEmail) =>
  queueAll(db, [toStudent(p, "TASK_UPDATED", "A task was updated", `${p.mentorName} updated a task in "${p.title}".\n\n${taskDetails(t)}`, `TASK_UPDATED:${t.id}:${t.updatedAt}`)]);

export const taskDoneEmail = (db: D1Database, p: ProgramForEmail, t: TaskForEmail) =>
  queueAll(db, [toMentor(p, "TASK_DONE", "A task was completed", `${p.studentName} completed a task in "${p.title}".\n\n${taskDetails(t)}`, `TASK_DONE:${t.id}:${t.updatedAt}`)]);
