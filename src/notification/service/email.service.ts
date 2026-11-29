import type { Env } from "../../config/env";
import { nowIso } from "../../util/time";
import { newId } from "../../util/uuid";
import { sendEmail, sesConfigured } from "../../util/ses";
import * as repo from "../repository/notification.repository";
import { renderEmail } from "./email.template";

export const EMAIL_BATCH = 10;
export const MAX_EMAIL_ATTEMPTS = 5;
const LEASE_MS = 5 * 60_000;
// wait before attempt 2, 3, 4 and 5
const BACKOFF_MS = [60_000, 5 * 60_000, 30 * 60_000, 2 * 3600_000];

export type NewEmail = {
  userId: string;
  type: string;
  subject: string;
  message: string;
  // frontend path such as /bookings/{id}; APP_URL is added when the email is sent
  actionPath?: string;
  // same key means the same email, e.g. BOOKING_CONFIRMED:{bookingId}:{userId}
  dedupeKey: string;
};

const later = (ms: number) => new Date(Date.now() + ms).toISOString();

// internal helper for other modules (no HTTP); the cron sends it. Returns false for a duplicate
export async function queueEmail(db: D1Database, e: NewEmail): Promise<boolean> {
  return repo.insertEmail(db, {
    id: newId(),
    user_id: e.userId,
    type: e.type,
    title: e.subject,
    message: e.message,
    channel: "EMAIL",
    status: "PENDING",
    retry_count: 0,
    scheduled_at: null,
    sent_at: null,
    read_at: null,
    created_at: nowIso(),
    dedupe_key: e.dedupeKey,
    action_path: e.actionPath ?? null,
  });
}

// an email problem must never fail the request that triggered it
export async function queueAll(db: D1Database, emails: NewEmail[]) {
  for (const e of emails) {
    try {
      await queueEmail(db, e);
    } catch (err) {
      console.error(`email ${e.type} for ${e.userId} not queued: ${String(err)}`);
    }
  }
}

// cron: sends due emails one by one, retries with backoff, FAILED after MAX_EMAIL_ATTEMPTS
export async function sendPendingEmails(env: Env): Promise<void> {
  if (!sesConfigured(env)) return;
  const appUrl = env.APP_URL ? env.APP_URL.replace(/\/+$/, "") : null;

  for (const row of await repo.findDueEmails(env.DB, nowIso(), EMAIL_BATCH)) {
    if (!(await repo.claimEmail(env.DB, row.id, nowIso(), later(LEASE_MS)))) continue;

    if (!row.email) {
      await repo.markEmailError(env.DB, row.id, row.retry_count + 1, null, "recipient user not found");
      console.error(`email ${row.id} ${row.type} FAILED: recipient user not found`);
      continue;
    }

    const content = renderEmail({
      firstName: row.first_name,
      title: row.title,
      message: row.message,
      actionUrl: appUrl && row.action_path ? `${appUrl}${row.action_path}` : null,
      appUrl,
    });
    const result = await sendEmail(env, { to: row.email, ...content });

    if (result.ok) {
      await repo.markEmailSent(env.DB, row.id, nowIso());
      console.log(`email ${row.id} ${row.type} SENT ${result.messageId}`);
      continue;
    }
    if (result.throttled) {
      // SES rate limit: leave the rest for the next run
      await repo.rescheduleEmail(env.DB, row.id, nowIso());
      console.warn(`email ${row.id} ${row.type} throttled, retry next run`);
      break;
    }
    const attempts = row.retry_count + 1;
    const retryAt = attempts >= MAX_EMAIL_ATTEMPTS ? null : later(BACKOFF_MS[attempts - 1]!);
    await repo.markEmailError(env.DB, row.id, attempts, retryAt, result.error);
    console.error(`email ${row.id} ${row.type} ${retryAt ? `retry ${attempts} at ${retryAt}` : "FAILED"}: ${result.error}`);
  }
}
