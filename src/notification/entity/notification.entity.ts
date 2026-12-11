export type NotificationRow = {
  id: string;
  user_id: string;
  type: string;
  title: string;
  message: string;
  channel: "EMAIL" | "PUSH" | "IN_APP";
  status: "PENDING" | "SENT" | "FAILED" | "READ";
  retry_count: number;
  scheduled_at: string | null;
  sent_at: string | null;
  read_at: string | null;
  created_at: string;
  dedupe_key?: string | null;
  action_path?: string | null;
  last_error?: string | null;
  booking_id?: string | null;
};

// a due EMAIL row with its recipient
export type EmailOutboxRow = NotificationRow & { email: string | null; first_name: string | null };

export type MessageRow = {
  id: string;
  conversation_id: string;
  sender_id: string;
  content: string;
  attachment_key: string | null;
  sent_at: string;
  read_at: string | null;
};

// one row of the conversation list query
export type ConversationListRow = {
  id: string;
  participants: string;
  last_content: string | null;
  last_sent_at: string | null;
  unread_count: number;
  with_id: string | null;
  with_name: string | null;
  with_role: string | null;
  with_image_key: string | null;
};

// one row of the admin conversation list, participants is a JSON array
export type AdminConversationRow = {
  id: string;
  created_at: string;
  participants: string;
  last_content: string | null;
  last_sent_at: string | null;
  message_count: number;
};
