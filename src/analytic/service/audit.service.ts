import { nowIso } from "../../util/time";
import { newId } from "../../util/uuid";
import * as repo from "../repository/audit.repository";

export type AuditAction =
  | "REGISTER"
  | "BOOKING_CREATED"
  | "BOOKING_ACCEPTED"
  | "BOOKING_DECLINED"
  | "BOOKING_CANCELLED"
  | "BOOKING_RESCHEDULED"
  | "SESSION_STARTED"
  | "SESSION_COMPLETED"
  | "PAYMENT_PAID"
  | "PAYMENT_FAILED"
  | "REFUND_REQUESTED"
  | "REFUND_APPROVED"
  | "REFUND_REJECTED"
  | "ACCOUNT_SUSPENDED"
  | "ACCOUNT_REACTIVATED"
  | "VERIFICATION_SUBMITTED"
  | "VERIFICATION_APPROVED"
  | "VERIFICATION_REJECTED";

export type AuditEntry = {
  // the account the action is about; null for the system (cron)
  userId: string | null;
  service: "user" | "mentor" | "booking" | "payment";
  action: AuditAction;
  entityType: string;
  entityId: string | null;
  metadata?: Record<string, unknown>;
};

// internal helper for other modules (no HTTP); a logging failure never breaks the action itself
export async function recordAudit(db: D1Database, e: AuditEntry): Promise<void> {
  try {
    await repo.insert(db, {
      id: newId(),
      user_id: e.userId,
      service_name: e.service,
      action: e.action,
      entity_type: e.entityType,
      entity_id: e.entityId,
      metadata: e.metadata ? JSON.stringify(e.metadata) : null,
      dedupe_key: null,
      created_at: nowIso(),
    });
  } catch (err) {
    console.error("audit log failed", e.action, err);
  }
}

// sid stays the same when the frontend refreshes the token, jti and iat change
export const loginKey = (claims: { sid?: string; jti?: string; iat?: number; exp: number }) =>
  claims.sid ? `sid:${claims.sid}` : claims.jti ? `jti:${claims.jti}` : `iat:${claims.iat ?? claims.exp}`;

export async function recordLogin(
  db: D1Database,
  userId: string,
  key: string,
  meta: { ip: string | null; userAgent: string | null },
): Promise<void> {
  try {
    await repo.recordLogin(db, { id: newId(), userId, key, metadata: JSON.stringify(meta), now: nowIso() });
  } catch (err) {
    console.error("login log failed", err);
  }
}
