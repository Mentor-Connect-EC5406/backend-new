import { badRequest, forbidden, notFound } from "../../exception/api-error";
import { offsetOf, toPage, type Page, type PageQuery } from "../../util/pagination";
import { MB, createUpload, requireUploaded, type UploadUrlResponse } from "../../util/r2";
import { nowIso } from "../../util/time";
import { newId } from "../../util/uuid";
import type { CurrentUser } from "../../config/current-user";
import type { Env } from "../../config/env";
import type {
  AdminConversationResponse,
  AdminConversationsQuery,
  AttachmentUploadUrlRequest,
  ConversationResponse,
  MessageResponse,
  SendMessageRequest,
  StartConversationRequest,
} from "../dto/notification.dto";
import type { ConversationListRow, MessageRow } from "../entity/notification.entity";
import * as repo from "../repository/conversation.repository";

const toConversation = (r: ConversationListRow): ConversationResponse => ({
  id: r.id,
  participants: JSON.parse(r.participants) as string[],
  with: r.with_id ? { id: r.with_id, name: r.with_name!, role: r.with_role!, profileImageKey: r.with_image_key } : null,
  lastMessage: r.last_content !== null && r.last_sent_at !== null ? { content: r.last_content, sentAt: r.last_sent_at } : null,
  unreadCount: r.unread_count,
});

const toMessage = (r: MessageRow): MessageResponse => ({
  id: r.id,
  conversationId: r.conversation_id,
  senderId: r.sender_id,
  content: r.content,
  attachmentKey: r.attachment_key,
  sentAt: r.sent_at,
  readAt: r.read_at,
});

const ATTACHMENT_MAX_BYTES = 10 * MB;

// 404 when the chat does not exist, 403 when the caller is not in it
async function requireParticipant(db: D1Database, conversationId: string, userId: string) {
  if (!(await repo.conversationExists(db, conversationId))) throw notFound("Conversation not found");
  if (!(await repo.isParticipant(db, conversationId, userId))) throw forbidden("Not a participant of this conversation");
}

// a student may message a mentor only with a confirmed or completed session, or an active or completed program
async function requireMentorRelation(db: D1Database, user: CurrentUser, otherId: string, otherRole: string) {
  if (user.role !== "STUDENT" || otherRole !== "MENTOR") return;
  if (!(await repo.hasMentorRelation(db, user.id, otherId))) {
    throw forbidden("You can message a mentor only after booking a session with them");
  }
}

// checks the rule against the other person of an existing chat
async function requireCanWrite(db: D1Database, user: CurrentUser, conversationId: string) {
  const other = await repo.otherParticipant(db, conversationId, user.id);
  if (other) await requireMentorRelation(db, user, other.id, other.role);
}

export async function startConversation(
  env: Env,
  user: CurrentUser,
  req: StartConversationRequest,
): Promise<{ created: boolean; conversation: ConversationResponse }> {
  if (req.participantId === user.id) {
    throw badRequest("Validation failed", [{ field: "participantId", message: "must not be yourself" }]);
  }
  const otherRole = await repo.findRole(env.DB, req.participantId);
  if (!otherRole) throw notFound("User not found");
  await requireMentorRelation(env.DB, user, req.participantId, otherRole);

  let id = await repo.findDirect(env.DB, user.id, req.participantId);
  const created = id === null;
  if (id === null) {
    id = newId();
    await repo.insertDirect(env.DB, id, user.id, req.participantId, nowIso());
  }
  return { created, conversation: toConversation((await repo.findForUser(env.DB, id, user.id))!) };
}

export async function listConversations(env: Env, user: CurrentUser): Promise<ConversationResponse[]> {
  return (await repo.listForUser(env.DB, user.id)).map(toConversation);
}

export async function listMessages(
  env: Env,
  user: CurrentUser,
  conversationId: string,
  q: PageQuery,
): Promise<Page<MessageResponse>> {
  await requireParticipant(env.DB, conversationId, user.id);
  const { rows, total } = await repo.listMessages(env.DB, conversationId, q.size, offsetOf(q));
  return toPage(rows.map(toMessage), q, total);
}

export async function sendMessage(
  env: Env,
  user: CurrentUser,
  conversationId: string,
  req: SendMessageRequest,
): Promise<MessageResponse> {
  await requireParticipant(env.DB, conversationId, user.id);
  await requireCanWrite(env.DB, user, conversationId);
  const key = req.attachmentKey ?? null;
  // an attachment must be uploaded into this conversation's folder
  if (key) {
    if (!key.startsWith(`attachments/${conversationId}/`)) {
      throw badRequest("Validation failed", [
        { field: "attachmentKey", message: `must start with attachments/${conversationId}/` },
      ]);
    }
    await requireUploaded(env, key, "attachmentKey", ATTACHMENT_MAX_BYTES);
  }
  const row: MessageRow = {
    id: newId(),
    conversation_id: conversationId,
    sender_id: user.id,
    content: req.content,
    attachment_key: key,
    sent_at: nowIso(),
    read_at: null,
  };
  await repo.insertMessage(env.DB, row);
  return toMessage(row);
}

export async function markConversationRead(env: Env, user: CurrentUser, conversationId: string): Promise<void> {
  await requireParticipant(env.DB, conversationId, user.id);
  await repo.markReadFromOthers(env.DB, conversationId, user.id, nowIso());
}

// admin read-only view of every chat
export async function adminListConversations(env: Env, q: AdminConversationsQuery): Promise<Page<AdminConversationResponse>> {
  const { rows, total } = await repo.listAll(env.DB, q.userId ?? null, q.size, offsetOf(q));
  const content = rows.map((r) => ({
    id: r.id,
    participants: JSON.parse(r.participants) as AdminConversationResponse["participants"],
    lastMessage: r.last_content !== null && r.last_sent_at !== null ? { content: r.last_content, sentAt: r.last_sent_at } : null,
    messageCount: r.message_count,
    createdAt: r.created_at,
  }));
  return toPage(content, q, total);
}

// does not mark anything as read
export async function adminListMessages(env: Env, conversationId: string, q: PageQuery): Promise<Page<MessageResponse>> {
  if (!(await repo.conversationExists(env.DB, conversationId))) throw notFound("Conversation not found");
  const { rows, total } = await repo.listMessages(env.DB, conversationId, q.size, offsetOf(q));
  return toPage(rows.map(toMessage), q, total);
}

// the key is attachments/{conversationId}/...
export async function attachmentUploadUrl(
  env: Env,
  user: CurrentUser,
  conversationId: string,
  req: AttachmentUploadUrlRequest,
): Promise<UploadUrlResponse> {
  await requireParticipant(env.DB, conversationId, user.id);
  await requireCanWrite(env.DB, user, conversationId);
  return createUpload(env, `attachments/${conversationId}`, req.contentType);
}
