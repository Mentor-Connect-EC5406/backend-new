import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { createHash, createHmac, generateKeyPairSync } from "node:crypto";
import { defineConfig } from "vitest/config";

// test-only signing key: tests sign Asgardeo-style tokens, the fake JWKS below publishes the public half
const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const KID = "test-key";
const JWKS_URL = "https://asgardeo.test/oauth2/jwks";

const R2 = { account: "testaccount", bucket: "test-bucket", keyId: "test-key-id", secret: "test-secret" };
const R2_HOST = `${R2.account}.r2.cloudflarestorage.com`;
const objects = new Map<string, { body: Uint8Array; type: string }>();

const SES = { region: "ap-southeast-2", keyId: "test-ses-key-id", secret: "test-ses-secret" };
const SES_HOST = `email.${SES.region}.amazonaws.com`;
// fake SES: sent emails are kept here; tests read them and set the next response through https://ses.test
// test files run in parallel, so tests read and fail emails by recipient address
const sesSent: { Destination: { ToAddresses: string[] } }[] = [];
const sesFailures = new Map<string, number[]>();

const hex = (b: Buffer) => b.toString("hex");
const encode = (s: string) =>
  encodeURIComponent(s).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);

// independent SigV4 check of a presigned R2 url, so a wrong signature fails like real R2 (403)
function validSignature(req: Request, url: URL): boolean {
  const q = url.searchParams;
  const amzDate = q.get("X-Amz-Date") ?? "";
  const signedHeaders = q.get("X-Amz-SignedHeaders") ?? "";
  const expires = Number(q.get("X-Amz-Expires"));
  const signedAt = Date.UTC(+amzDate.slice(0, 4), +amzDate.slice(4, 6) - 1, +amzDate.slice(6, 8), +amzDate.slice(9, 11), +amzDate.slice(11, 13), +amzDate.slice(13, 15));
  if (!amzDate || Date.now() > signedAt + expires * 1000) return false;
  const query = [...q.entries()].filter(([k]) => k !== "X-Amz-Signature").map(([k, v]) => `${encode(k)}=${encode(v)}`).sort().join("&");
  const headers = signedHeaders.split(";").map((h) => `${h}:${h === "host" ? url.host : req.headers.get(h) ?? ""}\n`).join("");
  const canonical = [req.method, url.pathname, query, headers, signedHeaders, "UNSIGNED-PAYLOAD"].join("\n");
  const scope = `${amzDate.slice(0, 8)}/auto/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, hex(createHash("sha256").update(canonical).digest())].join("\n");
  let key: Buffer = createHmac("sha256", `AWS4${R2.secret}`).update(amzDate.slice(0, 8)).digest();
  for (const part of ["auto", "s3", "aws4_request"]) key = createHmac("sha256", key).update(part).digest();
  return hex(createHmac("sha256", key).update(toSign).digest()) === q.get("X-Amz-Signature");
}

// independent SigV4 check of a SES v2 request signed in the Authorization header
function validSesSignature(req: Request, url: URL, body: string): boolean {
  const auth = req.headers.get("authorization") ?? "";
  const m = /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/ses\/aws4_request, SignedHeaders=([^,]+), Signature=([0-9a-f]+)$/.exec(auth);
  if (!m || m[1] !== SES.keyId || m[3] !== SES.region) return false;
  const [, , day, region, signedHeaders, sig] = m;
  const amzDate = req.headers.get("x-amz-date") ?? "";
  const headers = signedHeaders!.split(";").map((h) => `${h}:${h === "host" ? url.host : req.headers.get(h) ?? ""}\n`).join("");
  const canonical = [req.method, url.pathname, "", headers, signedHeaders, hex(createHash("sha256").update(body).digest())].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", amzDate, `${day}/${region}/ses/aws4_request`, hex(createHash("sha256").update(canonical).digest())].join("\n");
  let key: Buffer = createHmac("sha256", `AWS4${SES.secret}`).update(day!).digest();
  for (const part of [region!, "ses", "aws4_request"]) key = createHmac("sha256", key).update(part).digest();
  return hex(createHmac("sha256", key).update(toSign).digest()) === sig;
}

// every fetch() made by the Worker or the tests lands here: fake Asgardeo JWKS, an in-memory R2 and a fake SES
async function outbound(req: Request): Promise<Response> {
  const url = new URL(req.url);
  if (url.href === JWKS_URL) {
    const jwk = { ...publicKey.export({ format: "jwk" }), kid: KID, use: "sig", alg: "RS256" };
    return Response.json({ keys: [jwk] });
  }
  if (url.host === R2_HOST) {
    if (!validSignature(req, url)) return new Response("SignatureDoesNotMatch", { status: 403 });
    const key = decodeURIComponent(url.pathname.replace(`/${R2.bucket}/`, ""));
    if (req.method === "PUT") {
      objects.set(key, { body: new Uint8Array(await req.arrayBuffer()), type: req.headers.get("content-type") ?? "" });
      return new Response(null, { status: 200 });
    }
    const object = objects.get(key);
    if (!object) return new Response(null, { status: 404 });
    const headers = { "content-type": object.type, "content-length": String(object.body.byteLength) };
    return new Response(req.method === "HEAD" ? null : object.body, { headers });
  }
  if (url.host === SES_HOST && req.method === "POST" && url.pathname === "/v2/email/outbound-emails") {
    const body = await req.text();
    if (!validSesSignature(req, url, body)) return Response.json({ message: "SignatureDoesNotMatch" }, { status: 403 });
    const email = JSON.parse(body) as (typeof sesSent)[number];
    const status = sesFailures.get(email.Destination.ToAddresses[0]!)?.shift();
    if (status) return Response.json({ message: `fake SES error ${status}` }, { status });
    sesSent.push(email);
    return Response.json({ MessageId: `fake-${sesSent.length}` });
  }
  if (url.host === "ses.test") {
    // GET /sent?to= lists emails sent to an address, POST /fail?to= with [500, 429] queues error responses for it
    const to = url.searchParams.get("to") ?? "";
    if (url.pathname === "/sent" && req.method === "GET") return Response.json(sesSent.filter((e) => e.Destination.ToAddresses.includes(to)));
    if (url.pathname === "/fail" && req.method === "POST") {
      sesFailures.set(to, (await req.json()) as number[]);
      return new Response(null, { status: 204 });
    }
  }
  return new Response(`unexpected outbound request ${req.method} ${url.href}`, { status: 599 });
}

export default defineConfig({
  plugins: [
    cloudflareTest(async () => ({
      wrangler: { configPath: "./wrangler.toml" },
      miniflare: {
        outboundService: outbound,
        bindings: {
          ASGARDEO_JWKS_URL: JWKS_URL,
          R2_ACCOUNT_ID: R2.account,
          R2_BUCKET: R2.bucket,
          R2_ACCESS_KEY_ID: R2.keyId,
          R2_SECRET_ACCESS_KEY: R2.secret,
          PAYHERE_MERCHANT_ID: "1200000",
          PAYHERE_MERCHANT_SECRET: "test-payhere-secret",
          SES_REGION: SES.region,
          SES_ACCESS_KEY_ID: SES.keyId,
          SES_SECRET_ACCESS_KEY: SES.secret,
          EMAIL_FROM: "MentorConnect <noreply@test.dev>",
          EMAIL_REPLY_TO: "support@test.dev",
          APP_URL: "https://app.test/",
          TEST_SIGNING_JWK: JSON.stringify({ ...privateKey.export({ format: "jwk" }), kid: KID }),
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
        },
      },
    })),
  ],
  test: {
    setupFiles: ["./test/setup.ts"],
  },
});
