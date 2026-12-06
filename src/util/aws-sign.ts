// AWS Signature V4 helpers shared by R2 (S3 API) and SES

const enc = new TextEncoder();

export const toHex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

export const sha256Hex = async (s: string) => toHex(await crypto.subtle.digest("SHA-256", enc.encode(s)));

export async function hmac(key: ArrayBuffer | Uint8Array, data: string) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, enc.encode(data));
}

// 20261129T101500Z
export const amzDateOf = (d = new Date()) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

// derives the signing key for one day, region and service, then signs
export async function signature(secret: string, amzDate: string, region: string, service: string, stringToSign: string) {
  let key = await hmac(enc.encode(`AWS4${secret}`), amzDate.slice(0, 8));
  for (const part of [region, service, "aws4_request"]) key = await hmac(key, part);
  return toHex(await hmac(key, stringToSign));
}
