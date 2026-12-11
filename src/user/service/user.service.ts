import type { CurrentUser, Identity } from "../../config/current-user";
import type { Env } from "../../config/env";
import { badRequest, conflict, notFound } from "../../exception/api-error";
import { recordAudit } from "../../analytic/service/audit.service";
import { welcomeEmail } from "../../notification/service/account-email.service";
import { type Page, toPage } from "../../util/pagination";
import { MB, createUpload, requireUploaded, type UploadUrlResponse } from "../../util/r2";
import { nowIso } from "../../util/time";
import { newId } from "../../util/uuid";
import type {
  AdminUserDetailResponse,
  AdminUserListResponse,
  AvatarUploadUrlRequest,
  ListUsersQuery,
  RegisterUserRequest,
  UpdateMeRequest,
  UserResponse,
} from "../dto/user.dto";
import type { UserRow } from "../entity/user.entity";
import * as repo from "../repository/user.repository";

const toResponse = (r: UserRow): UserResponse => ({
  id: r.id,
  email: r.email,
  firstName: r.first_name,
  lastName: r.last_name,
  phone: r.phone,
  profileImageKey: r.profile_image_key,
  role: r.role,
  accountStatus: r.account_status,
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

async function getOrThrow(db: D1Database, id: string): Promise<UserRow> {
  const row = await repo.findById(db, id);
  if (!row) throw notFound("User not found");
  return row;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// first login: id and external_auth_id are the token sub (a new uuid when sub is not one), email from the token
export async function register(env: Env, identity: Identity, req: RegisterUserRequest): Promise<UserResponse> {
  if (!identity.email) {
    throw badRequest("Validation failed", [{ field: "email", message: "the token has no email claim" }]);
  }
  if (await repo.findByExternalAuthId(env.DB, identity.sub)) throw conflict("User is already registered");
  if (await repo.emailExists(env.DB, identity.email)) throw conflict("Email is already registered");

  const id = UUID.test(identity.sub) ? identity.sub.toLowerCase() : newId();
  try {
    await repo.insertRegistered(
      env.DB,
      {
        id,
        externalAuthId: identity.sub,
        email: identity.email,
        firstName: req.firstName,
        lastName: req.lastName,
        phone: req.phone ?? null,
        role: req.role,
        now: nowIso(),
      },
      req.role === "STUDENT" ? newId() : null,
    );
  } catch (e) {
    if (String(e).includes("UNIQUE")) throw conflict("User is already registered");
    throw e;
  }
  await recordAudit(env.DB, { userId: id, service: "user", action: "REGISTER", entityType: "USER", entityId: id, metadata: { role: req.role } });
  await welcomeEmail(env.DB, { id, role: req.role });
  return toResponse(await getOrThrow(env.DB, id));
}

export async function getMe(db: D1Database, me: CurrentUser): Promise<UserResponse> {
  return toResponse(await getOrThrow(db, me.id));
}

const AVATAR_MAX_BYTES = 2 * MB;

export async function updateMe(env: Env, me: CurrentUser, req: UpdateMeRequest): Promise<UserResponse> {
  const current = await getOrThrow(env.DB, me.id);
  const key = req.profileImageKey;
  // a new avatar key must be the caller's own uploaded file
  if (key && key !== current.profile_image_key) {
    if (!key.startsWith(`avatars/${me.id}/`)) {
      throw badRequest("Validation failed", [{ field: "profileImageKey", message: `must start with avatars/${me.id}/` }]);
    }
    await requireUploaded(env, key, "profileImageKey", AVATAR_MAX_BYTES);
  }
  await repo.updateProfile(env.DB, me.id, req, nowIso());
  return toResponse(await getOrThrow(env.DB, me.id));
}

export async function listUsers(db: D1Database, q: ListUsersQuery): Promise<Page<AdminUserListResponse>> {
  const { rows, total } = await repo.list(db, q);
  return toPage(rows.map((r) => ({ ...toResponse(r), lastLoginAt: r.last_login_at })), q, total);
}

export async function updateStatus(
  db: D1Database,
  me: CurrentUser,
  id: string,
  status: "ACTIVE" | "SUSPENDED",
): Promise<UserResponse> {
  const current = await getOrThrow(db, id);
  if (status === "SUSPENDED" && id === me.id) throw conflict("An admin cannot suspend their own account");
  await repo.updateStatus(db, id, status, nowIso());
  if (current.account_status !== status) {
    await recordAudit(db, {
      userId: id,
      service: "user",
      action: status === "SUSPENDED" ? "ACCOUNT_SUSPENDED" : "ACCOUNT_REACTIVATED",
      entityType: "USER",
      entityId: id,
      metadata: { by: me.id },
    });
  }
  return toResponse(await getOrThrow(db, id));
}

export const avatarUploadUrl = (env: Env, me: CurrentUser, req: AvatarUploadUrlRequest): Promise<UploadUrlResponse> =>
  createUpload(env, `avatars/${me.id}`, req.contentType);

// interests are stored as a JSON array, the admin console reads them comma-separated
const interestsText = (json: string | null) => (json ? (JSON.parse(json) as string[]).join(", ") : null);

export async function getAdminUserDetail(db: D1Database, id: string): Promise<AdminUserDetailResponse> {
  const user = await getOrThrow(db, id);
  const [student, mentor, stats] = await Promise.all([
    user.role === "STUDENT" ? repo.findStudentProfile(db, id) : null,
    user.role === "MENTOR" ? repo.findMentorProfile(db, id) : null,
    repo.adminUserStats(db, id, user.role),
  ]);
  return {
    ...toResponse(user),
    lastLoginAt: user.last_login_at,
    loginCount: user.login_count,
    student: student && {
      university: student.university,
      faculty: student.faculty,
      degree: student.degree,
      academicYear: student.academic_year,
      bio: student.bio,
      interests: interestsText(student.interests),
    },
    mentor: mentor && {
      id: mentor.id,
      title: mentor.title,
      organization: mentor.organization,
      industry: mentor.industry,
      bio: mentor.bio,
      experienceYears: mentor.experience_years,
      hourlyRateCents: mentor.hourly_rate_cents,
      ratingAvg: mentor.rating_avg,
      ratingCount: mentor.rating_count,
      verificationStatus: mentor.verification_status,
      meetingUrl: mentor.meeting_url,
    },
    stats: {
      bookings: stats.bookings,
      completedSessions: stats.completed_sessions,
      cancelledBookings: stats.cancelled_bookings,
      noShows: stats.no_shows,
      amountCents: stats.amount_cents,
    },
  };
}
