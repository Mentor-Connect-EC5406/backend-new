export type EmailContent = {
  firstName: string | null;
  title: string;
  message: string;
  actionUrl: string | null;
  appUrl: string | null;
};

const escape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

const paragraphs = (s: string) =>
  s
    .split(/\n{2,}/)
    .map((p) => `<p style="margin:0 0 16px">${escape(p).replace(/\n/g, "<br>")}</p>`)
    .join("");

// shared layout for every MentorConnect email: header, greeting, message, optional button, footer
export function renderEmail(c: EmailContent): { subject: string; html: string; text: string } {
  const greeting = c.firstName ? `Hi ${c.firstName},` : "Hi,";
  const button = c.actionUrl
    ? `<p style="margin:24px 0"><a href="${escape(c.actionUrl)}" style="background:#4f46e5;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:6px;display:inline-block;font-weight:600">Open MentorConnect</a></p>`
    : "";
  const site = c.appUrl ? `<a href="${escape(c.appUrl)}" style="color:#6b7280">MentorConnect</a>` : "MentorConnect";

  const html = `<!doctype html>
<html><body style="margin:0;padding:0;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif;color:#111827">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;padding:24px 0"><tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-radius:8px">
<tr><td style="background:#4f46e5;color:#ffffff;padding:20px 32px;font-size:20px;font-weight:700;border-radius:8px 8px 0 0">MentorConnect</td></tr>
<tr><td style="padding:32px;font-size:15px;line-height:1.6">
<h1 style="font-size:20px;margin:0 0 16px">${escape(c.title)}</h1>
<p style="margin:0 0 16px">${escape(greeting)}</p>
${paragraphs(c.message)}
${button}
</td></tr>
<tr><td style="padding:16px 32px;font-size:12px;color:#6b7280;border-top:1px solid #e5e7eb">You get this email because you have an account on ${site}.</td></tr>
</table></td></tr></table>
</body></html>`;

  const text = [greeting, "", c.message, ...(c.actionUrl ? ["", `Open MentorConnect: ${c.actionUrl}`] : []), "", "MentorConnect"].join("\n");
  return { subject: c.title, html, text };
}
