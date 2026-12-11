import { z } from "zod";
import { pageQuerySchema } from "../../util/pagination";

export const listNotificationsQuerySchema = pageQuerySchema.extend({
  status: z.enum(["PENDING", "SENT", "FAILED", "READ"], { error: "must be PENDING, SENT, FAILED or READ" }).optional(),
});

export const startConversationSchema = z.object({
  participantId: z.string().uuid("must be a valid UUID"),
});

export const sendMessageSchema = z.object({
  content: z.string().trim().min(1, "must not be blank").max(1000),
  attachmentKey: z.string().max(500).nullable().optional(),
});

export const attachmentUploadUrlSchema = z.object({
  contentType: z.enum(["image/jpeg", "image/png", "image/webp"], {
    error: "must be image/jpeg, image/png or image/webp",
  }),
});

export const adminConversationsQuerySchema = pageQuerySchema.extend({
  userId: z.string().uuid("must be a valid UUID").optional(),
});

export type ListNotificationsQuery = z.infer<typeof listNotificationsQuerySchema>;
export type AdminConversationsQuery = z.infer<typeof adminConversationsQuerySchema>;
export type AttachmentUploadUrlRequest = z.infer<typeof attachmentUploadUrlSchema>;
export type StartConversationRequest = z.infer<typeof startConversationSchema>;
export type SendMessageRequest = z.infer<typeof sendMessageSchema>;

// used by other modules through createNotification
export type NewNotification = {
  userId: string;
  type: string;
  title: string;
  message: string;
  // a second notification with the same key is not created
  dedupeKey?: string;
  bookingId?: string;
};

export type NotificationResponse = {
  id: string;
  type: string;
  title: string;
  message: string;
  bookingId: string | null;
  channel: string;
  status: string;
  createdAt: string;
  readAt: string | null;
};

export type ConversationResponse = {
  id: string;
  participants: string[];
  with: { id: string; name: string; role: string; profileImageKey: string | null } | null;
  lastMessage: { content: string; sentAt: string } | null;
  unreadCount: number;
};

export type AdminConversationResponse = {
  id: string;
  participants: { id: string; name: string; role: string; email: string }[];
  lastMessage: { content: string; sentAt: string } | null;
  messageCount: number;
  createdAt: string;
};

export type MessageResponse = {
  id: string;
  conversationId: string;
  senderId: string;
  content: string;
  attachmentKey: string | null;
  sentAt: string;
  readAt: string | null;
};
