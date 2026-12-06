import { createMiddleware } from "hono/factory";
import { loginKey, recordLogin } from "../analytic/service/audit.service";
import { type ApiError, forbidden, notFound, unauthorized } from "../exception/api-error";
import { verifyAsgardeoToken } from "./asgardeo";
import type { Identity, Role } from "./current-user";
import type { AppEnv, Env } from "./env";

// only Asgardeo access tokens are accepted
async function identify(env: Env, header: string | undefined): Promise<Identity> {
  if (!header?.startsWith("Bearer ")) throw unauthorized("Missing bearer token");
  const claims = await verifyAsgardeoToken(env, header.slice(7));
  return { sub: claims.sub, email: claims.email ?? null, loginKey: loginKey(claims) };
}

// valid token, users row not needed (POST /api/users/register)
export const authenticateIdentity = createMiddleware<AppEnv>(async (c, next) => {
  c.set("identity", await identify(c.env, c.req.header("Authorization")));
  await next();
});

// valid token and a registered ACTIVE user; the role comes from the database
const authenticateUser = (unregistered: () => ApiError) =>
  createMiddleware<AppEnv>(async (c, next) => {
    const identity = await identify(c.env, c.req.header("Authorization"));
    const row = await c.env.DB.prepare("SELECT id, email, role, account_status, last_login_key FROM users WHERE external_auth_id = ?")
      .bind(identity.sub)
      .first<{ id: string; email: string; role: Role; account_status: string; last_login_key: string | null }>();
    if (!row) throw unregistered();
    if (row.account_status !== "ACTIVE") throw forbidden("Account is not active");
    // the first request of a new token session counts as a sign-in
    if (row.last_login_key !== identity.loginKey) {
      await recordLogin(c.env.DB, row.id, identity.loginKey, {
        ip: c.req.header("CF-Connecting-IP") ?? null,
        userAgent: c.req.header("User-Agent") ?? null,
      });
    }
    c.set("identity", identity);
    c.set("user", { id: row.id, email: row.email, role: row.role });
    await next();
  });

export const authenticate = authenticateUser(() => forbidden("User is not registered, call POST /api/users/register"));

// GET /api/users/me answers 404 so the frontend knows to call register
export const authenticateMe = authenticateUser(() => notFound("User is not registered"));

// public route: the caller is known only when a token of an ACTIVE user is sent
export const authenticateOptional = createMiddleware<AppEnv>(async (c, next) => {
  const header = c.req.header("Authorization");
  if (header) {
    const identity = await identify(c.env, header);
    const row = await c.env.DB.prepare("SELECT id, email, role FROM users WHERE external_auth_id = ? AND account_status = 'ACTIVE'")
      .bind(identity.sub)
      .first<{ id: string; email: string; role: Role }>();
    if (row) c.set("user", row);
  }
  await next();
});

export const requireRole =(...roles: Role[]) =>
  createMiddleware<AppEnv>(async (c, next) => {
    if (!roles.includes(c.get("user").role)) throw forbidden("Insufficient role");
    await next();
  });
