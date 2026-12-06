export type AuditLogRow = {
  id: string;
  user_id: string | null;
  service_name: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  metadata: string | null;
  created_at: string;
};

// one activity row with the user it belongs to
export type ActivityRow = AuditLogRow & {
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  role: "STUDENT" | "MENTOR" | "ADMIN" | null;
};
