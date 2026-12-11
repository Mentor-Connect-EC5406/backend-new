import type { AuditLogRow } from "../entity/audit.entity";

// false when a row with the same dedupe_key exists
export async function insert(db: D1Database, r: AuditLogRow & { dedupe_key: string | null }): Promise<boolean> {
  const res = await db
    .prepare(
      `INSERT OR IGNORE INTO audit_logs (id, user_id, service_name, action, entity_type, entity_id, metadata, dedupe_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(r.id, r.user_id, r.service_name, r.action, r.entity_type, r.entity_id, r.metadata, r.dedupe_key, r.created_at)
    .run();
  return (res.meta.changes ?? 0) > 0;
}

// a sign-in is logged once per token session; the users row keeps the count
export async function recordLogin(
  db: D1Database,
  r: { id: string; userId: string; key: string; metadata: string; now: string },
): Promise<void> {
  const inserted = await insert(db, {
    id: r.id,
    user_id: r.userId,
    service_name: "user",
    action: "LOGIN",
    entity_type: "USER",
    entity_id: r.userId,
    metadata: r.metadata,
    dedupe_key: `LOGIN:${r.userId}:${r.key}`,
    created_at: r.now,
  });
  const set = inserted ? "last_login_at = ?, login_count = login_count + 1, last_login_key = ?" : "last_login_key = ?";
  const params = inserted ? [r.now, r.key, r.userId] : [r.key, r.userId];
  await db.prepare(`UPDATE users SET ${set} WHERE id = ?`).bind(...params).run();
}
