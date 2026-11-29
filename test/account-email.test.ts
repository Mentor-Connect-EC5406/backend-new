import { createExecutionContext, createScheduledController, env, waitOnExecutionContext } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { admin, api, registered, uploadFile } from "./helpers";

type EmailRow = { type: string; title: string; message: string; action_path: string | null; status: string };
type SesRequest = { Content: { Simple: { Subject: { Data: string }; Body: { Html: { Data: string } } } } };

const emails = async (userId: string) =>
  (await env.DB.prepare("SELECT * FROM notifications WHERE channel = 'EMAIL' AND user_id = ? ORDER BY created_at").bind(userId).all<EmailRow>()).results;
const sent = async (to: string) => (await (await fetch(`https://ses.test/sent?to=${encodeURIComponent(to)}`)).json()) as SesRequest[];

async function runCron() {
  const ctx = createExecutionContext();
  await worker.scheduled(createScheduledController({ cron: "* * * * *" }), env, ctx);
  await waitOnExecutionContext(ctx);
}

// mentor with a profile and a PENDING verification
async function submittedMentor() {
  const mentor = await registered("MENTOR", "Kasun");
  const profile = await api("PUT", "/api/mentors/me", { token: mentor.token, body: { title: "Engineer", experienceYears: 5, hourlyRateCents: 6000 } });
  const doc = await uploadFile(mentor.token, "/api/mentors/me/verification-upload-url", "application/pdf");
  const ver = await api("POST", "/api/mentors/me/verifications", { token: mentor.token, body: { documentKey: doc.key } });
  expect(ver.status).toBe(201);
  return { mentor, mentorId: profile.body.id as string, verificationId: ver.body.id as string };
}

describe("account and mentor emails", () => {
  it("sends a welcome email on register, by role", async () => {
    const student = await registered("STUDENT", "Nimal");
    const mentor = await registered("MENTOR");
    const [welcome] = await emails(student.id);
    expect(welcome).toMatchObject({ type: "WELCOME", title: "Welcome to MentorConnect", action_path: "/student", status: "PENDING" });
    expect(welcome!.message).toContain("student account");
    expect((await emails(mentor.id))[0]!.message).toContain("mentor account");

    await runCron();
    const [email] = await sent(student.email);
    expect(email!.Content.Simple.Subject.Data).toBe("Welcome to MentorConnect");
    expect(email!.Content.Simple.Body.Html.Data).toContain("Hi Nimal,");
    expect((await emails(student.id))[0]!.status).toBe("SENT");
    expect((await api("GET", "/api/notifications", { token: student.token })).body.totalElements).toBe(0);
  });

  it("tells the mentor and every active admin when a verification is submitted", async () => {
    const adm = await admin();
    const suspended = await admin();
    await env.DB.prepare("UPDATE users SET account_status = 'SUSPENDED' WHERE id = ?").bind(suspended.id).run();
    const { mentor } = await submittedMentor();

    const mine = (await emails(mentor.id)).map((e) => e.type);
    expect(mine).toEqual(["WELCOME", "VERIFICATION_SUBMITTED"]);
    const [review] = await emails(adm.id);
    expect(review).toMatchObject({ type: "VERIFICATION_REVIEW_REQUESTED", action_path: "/admin/verification" });
    expect(review!.message).toContain("Kasun User");
    expect(await emails(suspended.id)).toHaveLength(0);
  });

  it("emails the mentor when the verification is approved", async () => {
    const { mentor, verificationId } = await submittedMentor();
    const adm = await admin();
    expect((await api("PUT", `/api/verifications/${verificationId}`, { token: adm.token, body: { status: "APPROVED" } })).status).toBe(200);
    const approved = (await emails(mentor.id)).find((e) => e.type === "VERIFICATION_APPROVED");
    expect(approved).toMatchObject({ title: "Your mentor profile is approved", action_path: "/mentor/availability" });
  });

  it("emails the mentor the admin's reason when the verification is rejected", async () => {
    const { mentor, verificationId } = await submittedMentor();
    const adm = await admin();
    const res = await api("PUT", `/api/verifications/${verificationId}`, { token: adm.token, body: { status: "REJECTED", reviewNote: "The document is <blurry>" } });
    expect(res.status).toBe(200);
    const rejected = (await emails(mentor.id)).find((e) => e.type === "VERIFICATION_REJECTED");
    expect(rejected).toMatchObject({ title: "Your mentor verification needs changes", action_path: "/mentor" });
    expect(rejected!.message).toContain("Reason from the admin: The document is <blurry>");

    // only this mentor's emails, so they fit in one cron batch
    await env.DB.prepare("DELETE FROM notifications WHERE channel = 'EMAIL' AND status = 'PENDING' AND user_id != ?").bind(mentor.id).run();
    await runCron();
    const email = (await sent(mentor.email)).find((e) => e.Content.Simple.Subject.Data === "Your mentor verification needs changes");
    expect(email!.Content.Simple.Body.Html.Data).toContain("The document is &lt;blurry&gt;");
  });
});
