import type { Env } from "../config/env";
import { amzDateOf, sha256Hex, signature } from "./aws-sign";

export type OutgoingEmail = { to: string; subject: string; html: string; text: string };

// throttled: SES rate limit hit, try again on the next run without counting a retry
export type SendResult = { ok: true; messageId: string } | { ok: false; throttled: boolean; error: string };

export const sesConfigured = (env: Env) => Boolean(env.SES_REGION && env.SES_ACCESS_KEY_ID && env.SES_SECRET_ACCESS_KEY && env.EMAIL_FROM);

// SES v2 SendEmail with a SigV4 signed request
export async function sendEmail(env: Env, email: OutgoingEmail): Promise<SendResult> {
  const region = env.SES_REGION!;
  const host = `email.${region}.amazonaws.com`;
  const path = "/v2/email/outbound-emails";
  const body = JSON.stringify({
    FromEmailAddress: env.EMAIL_FROM,
    Destination: { ToAddresses: [email.to] },
    ...(env.EMAIL_REPLY_TO ? { ReplyToAddresses: [env.EMAIL_REPLY_TO] } : {}),
    Content: {
      Simple: {
        Subject: { Data: email.subject, Charset: "UTF-8" },
        Body: { Html: { Data: email.html, Charset: "UTF-8" }, Text: { Data: email.text, Charset: "UTF-8" } },
      },
    },
  });

  const amzDate = amzDateOf();
  const scope = `${amzDate.slice(0, 8)}/${region}/ses/aws4_request`;
  const signedHeaders = "content-type;host;x-amz-date";
  const canonical = ["POST", path, "", `content-type:application/json\nhost:${host}\nx-amz-date:${amzDate}\n`, signedHeaders, await sha256Hex(body)].join("\n");
  const stringToSign = ["AWS4-HMAC-SHA256", amzDate, scope, await sha256Hex(canonical)].join("\n");
  const sig = await signature(env.SES_SECRET_ACCESS_KEY!, amzDate, region, "ses", stringToSign);

  try {
    const res = await fetch(`https://${host}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-amz-date": amzDate,
        authorization: `AWS4-HMAC-SHA256 Credential=${env.SES_ACCESS_KEY_ID}/${scope}, SignedHeaders=${signedHeaders}, Signature=${sig}`,
      },
      body,
    });
    const text = await res.text();
    if (res.ok) return { ok: true, messageId: (JSON.parse(text) as { MessageId: string }).MessageId };
    return { ok: false, throttled: res.status === 429, error: `SES ${res.status}: ${text.slice(0, 400)}` };
  } catch (e) {
    return { ok: false, throttled: false, error: `SES request failed: ${String(e).slice(0, 400)}` };
  }
}
