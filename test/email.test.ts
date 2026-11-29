import { createExecutionContext, createScheduledController, env, waitOnExecutionContext } from "cloudflare:test";
import { beforeEach, describe, expect, it } from "vitest";
import worker from "../src/index";
import { MAX_EMAIL_ATTEMPTS, queueEmail, sendPendingEmails } from "../src/notification/service/email.service";
import { api, registered as register } from "./helpers";

type SesRequest = {
  FromEmailAddress: string;
  Destination: { ToAddresses: string[] };
  ReplyToAddresses?: string[];
  Content: { Simple: { Subject: { Data: string }; Body: { Html: { Data: string }; Text: { Data: string } } } };
};
type Row = { status: string; retry_count: number; scheduled_at: string | null; sent_at: string | null; last_error: string | null };

const sent = async (to: string) => (await (await fetch(`https://ses.test/sent?to=${encodeURIComponent(to)}`)).json()) as SesRequest[];
const failNext = (to: string, statuses: number[]) =>
  fetch(`https://ses.test/fail?to=${encodeURIComponent(to)}`, { method: "POST", body: JSON.stringify(statuses) });

async function runCron() {
  const ctx = createExecutionContext();
  await worker.scheduled(createScheduledController({ cron: "* * * * *" }), env, ctx);
  await waitOnExecutionContext(ctx);
}

const row = (key: string) => env.DB.prepare("SELECT * FROM notifications WHERE dedupe_key = ?").bind(key).first<Row>();
const makeDue = (key: string) =>
  env.DB.prepare("UPDATE notifications SET scheduled_at = ? WHERE dedupe_key = ?").bind(new Date(Date.now() - 1000).toISOString(), key).run();

const clearOutbox = () => env.DB.prepare("DELETE FROM notifications WHERE channel = 'EMAIL'").run();

// a user without the welcome email, so each test sees only its own emails
async function registered(role: "STUDENT" | "MENTOR", firstName?: string) {
  const user = await register(role, firstName);
  await clearOutbox();
  return user;
}

// storage is shared by the tests of this file, so each test starts with an empty outbox
beforeEach(clearOutbox);

describe("email outbox", () => {
  it("sends a queued email through SES with the shared layout and marks it SENT", async () => {
    const student = await registered("STUDENT", "Nimal");
    const key = `TEST_SENT:${student.id}`;
    expect(await queueEmail(env.DB, { userId: student.id, type: "TEST", subject: "Booking confirmed", message: "Your session is on Monday.", actionPath: "/bookings/abc", dedupeKey: key })).toBe(true);
    expect((await row(key))!.status).toBe("PENDING");

    await runCron();

    const [email, ...rest] = await sent(student.email);
    expect(rest).toHaveLength(0);
    expect(email!.FromEmailAddress).toBe("MentorConnect <noreply@test.dev>");
    expect(email!.Destination.ToAddresses).toEqual([student.email]);
    expect(email!.ReplyToAddresses).toEqual(["support@test.dev"]);
    expect(email!.Content.Simple.Subject.Data).toBe("Booking confirmed");
    const html = email!.Content.Simple.Body.Html.Data;
    expect(html).toContain("Hi Nimal,");
    expect(html).toContain("Your session is on Monday.");
    expect(html).toContain('href="https://app.test/bookings/abc"');
    expect(email!.Content.Simple.Body.Text.Data).toContain("Open MentorConnect: https://app.test/bookings/abc");
    expect(await row(key)).toMatchObject({ status: "SENT", retry_count: 0, last_error: null });
    expect((await row(key))!.sent_at).not.toBeNull();

    await runCron();
    expect(await sent(student.email)).toHaveLength(1);
  });

  it("keeps email rows out of the in-app notification list and read-all", async () => {
    const student = await registered("STUDENT");
    const key = `TEST_HIDDEN:${student.id}`;
    await queueEmail(env.DB, { userId: student.id, type: "TEST", subject: "Hidden", message: "Not in the bell", dedupeKey: key });
    expect((await api("GET", "/api/notifications", { token: student.token })).body.totalElements).toBe(0);
    expect((await api("PUT", "/api/notifications/read-all", { token: student.token })).status).toBe(204);
    expect((await row(key))!.status).toBe("PENDING");
  });

  it("queues the same event only once", async () => {
    const student = await registered("STUDENT");
    const email = { userId: student.id, type: "TEST", subject: "Once", message: "Only once", dedupeKey: `TEST_ONCE:${student.id}` };
    expect(await queueEmail(env.DB, email)).toBe(true);
    expect(await queueEmail(env.DB, email)).toBe(false);
    await runCron();
    expect(await sent(student.email)).toHaveLength(1);
  });

  it("escapes HTML in the message", async () => {
    const student = await registered("STUDENT");
    await queueEmail(env.DB, { userId: student.id, type: "TEST", subject: "Escape", message: "<script>alert(1)</script> & co", dedupeKey: `TEST_ESCAPE:${student.id}` });
    await runCron();
    const html = (await sent(student.email))[0]!.Content.Simple.Body.Html.Data;
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; co");
  });

  it("retries a failed send later and sends it on the next try", async () => {
    const student = await registered("STUDENT");
    const key = `TEST_RETRY:${student.id}`;
    await queueEmail(env.DB, { userId: student.id, type: "TEST", subject: "Retry", message: "Try again", dedupeKey: key });
    await failNext(student.email, [500]);

    await runCron();
    const failed = (await row(key))!;
    expect(failed).toMatchObject({ status: "PENDING", retry_count: 1 });
    expect(failed.last_error).toContain("SES 500");
    expect(Date.parse(failed.scheduled_at!)).toBeGreaterThan(Date.now());

    await runCron();
    expect(await sent(student.email)).toHaveLength(0);

    await makeDue(key);
    await runCron();
    expect(await sent(student.email)).toHaveLength(1);
    expect(await row(key)).toMatchObject({ status: "SENT", retry_count: 1, last_error: null });
  });

  it("marks the email FAILED after the last attempt", async () => {
    const student = await registered("STUDENT");
    const key = `TEST_FAILED:${student.id}`;
    await queueEmail(env.DB, { userId: student.id, type: "TEST", subject: "Fail", message: "Never arrives", dedupeKey: key });
    await failNext(student.email, Array(MAX_EMAIL_ATTEMPTS).fill(400));
    for (let i = 0; i < MAX_EMAIL_ATTEMPTS; i++) {
      await makeDue(key);
      await runCron();
    }
    expect(await row(key)).toMatchObject({ status: "FAILED", retry_count: MAX_EMAIL_ATTEMPTS, scheduled_at: null });
    await runCron();
    expect(await sent(student.email)).toHaveLength(0);
  });

  it("does not count a retry when SES throttles", async () => {
    const student = await registered("STUDENT");
    const key = `TEST_THROTTLE:${student.id}`;
    await queueEmail(env.DB, { userId: student.id, type: "TEST", subject: "Throttle", message: "Slow down", dedupeKey: key });
    await failNext(student.email, [429]);
    await runCron();
    expect(await row(key)).toMatchObject({ status: "PENDING", retry_count: 0 });
    await runCron();
    expect(await row(key)).toMatchObject({ status: "SENT", retry_count: 0 });
  });

  it("fails an email whose user does not exist", async () => {
    const key = "TEST_NO_USER";
    await queueEmail(env.DB, { userId: crypto.randomUUID(), type: "TEST", subject: "Nobody", message: "No user", dedupeKey: key });
    await runCron();
    expect(await row(key)).toMatchObject({ status: "FAILED", last_error: "recipient user not found" });
  });

  it("leaves emails PENDING while SES is not configured", async () => {
    const student = await registered("STUDENT");
    const key = `TEST_OFF:${student.id}`;
    await queueEmail(env.DB, { userId: student.id, type: "TEST", subject: "Off", message: "Not yet", dedupeKey: key });
    await sendPendingEmails({ ...env, SES_ACCESS_KEY_ID: undefined });
    expect(await row(key)).toMatchObject({ status: "PENDING", retry_count: 0 });
    expect(await sent(student.email)).toHaveLength(0);
  });
});
