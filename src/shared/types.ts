export type ProviderId =
  | "orange"
  | "gmail"
  | "microsoft"
  | "free"
  | "sfr"
  | "laposte"
  | "ovh"
  | "icloud"
  | "yahoo"
  | "custom";

export type AuthMode = "imap_password" | "microsoft_oauth" | "gmail_oauth_byo";

export interface MailAccount {
  id: string;
  label: string;
  email: string;
  provider: ProviderId;
  authMode: AuthMode;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  createdAt: string;
  lastSyncAt: string | null;
  lastSyncStatus: "idle" | "syncing" | "ok" | "error";
  lastSyncError: string | null;
  hasCredentials?: boolean;
}

export interface AddAccountInput {
  label?: string;
  email: string;
  provider: ProviderId;
  authMode: AuthMode;
  imapHost: string;
  imapPort: number;
  imapSecure: boolean;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  secret?: string; // App password or IMAP password
}

export interface UpdateAccountInput {
  id: string;
  label?: string;
  provider?: ProviderId;
  authMode?: AuthMode;
  imapHost?: string;
  imapPort?: number;
  imapSecure?: boolean;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  secret?: string; // Optional replacement password
  clearSecret?: boolean;
}

export interface TestAccountInput extends AddAccountInput {
  accountId?: string;
}

export interface FolderInfo {
  accountId: string;
  rawPath: string;
  name: string;
  delimiter: string;
  specialUse: string | null;
  totalMessages: number;
  unseenMessages: number;
}

export interface EmailHeaderRecord {
  id?: number;
  accountId: string;
  folderPath: string;
  uid: number;
  messageId: string;
  fromRaw: string;
  fromName: string;
  fromAddr: string;
  domain: string;
  toRaw: string;
  subject: string;
  dateIso: string;
  dateTs: number;
  sizeBytes: number;
  seen: boolean;
  flagged: boolean;
  hasUnsubscribe: boolean;
  unsubscribeUrl: string | null;
  unsubscribeMailto?: string | null;
  unsubscribeOneClick?: boolean;
}

export interface SenderGroup {
  groupKey: string;
  accountId: string;
  accountEmail: string;
  folderPath: string;
  fromAddr: string;
  fromName: string;
  domain: string;
  totalCount: number;
  unreadCount: number;
  totalSizeBytes: number;
  hasUnsubscribe: boolean;
  unsubscribeUrl: string | null;
  unsubscribeMailto?: string | null;
  unsubscribeOneClick?: boolean;
  unsubscribeStatus?: "confirmed" | "pending" | "failed" | null;
  unsubscribeStatusDetail?: string | null;
  unsubscribedAt?: string | null;
  latestDateIso: string;
  sampleSubjects: string[];
  suggestedCategory: string | null;
  suggestedFolder: string | null;
}

export interface UnsubscribeRequest {
  accountId: string;
  folderPath: string;
  groupKey: string;
  fromAddr?: string;
  domain?: string;
  matchBy: "sender" | "domain";
  unsubscribeUrl?: string | null;
  unsubscribeMailto?: string | null;
  unsubscribeOneClick?: boolean;
  latestDateIso?: string;
}

export interface UnsubscribeResult {
  status:
    | "one_click_sent"
    | "already_unsubscribed"
    | "confirmed_get"
    | "opened_browser"
    | "opened_mailto"
    | "expired"
    | "not_found"
    | "error";
  verified: boolean;
  method: "one_click_post" | "https" | "mailto" | "body_link" | "none";
  url: string | null;
  message: string;
  unsubscribedAt: string | null;
}

export interface SortMoveItem {
  id: string;
  accountId: string;
  accountEmail: string;
  sourceFolder: string;
  destFolder: string;
  label: string;
  uids: number[];
  sampleSubjects: string[];
  checked: boolean;
}

export interface SortPlan {
  id: string;
  title: string;
  source: "manual" | "rule" | "ai_import" | "ai_builtin" | "mcp";
  createdAt: string;
  status: "draft" | "applied" | "partial";
  moves: SortMoveItem[];
}

export interface SortRule {
  id: string;
  name: string;
  accountId: string | "all";
  matchType: "domain" | "sender" | "subject_contains";
  matchValue: string;
  sourceFolder: string;
  destFolder: string;
  enabled: boolean;
  createdAt: string;
}

export interface ExecutionHistoryEntry {
  id: string;
  planId: string | null;
  accountId: string;
  accountEmail: string;
  sourceFolder: string;
  destFolder: string;
  movedUids: number[];
  messageIds: string[];
  count: number;
  executedAt: string;
  undoneAt: string | null;
  status: "ok" | "error" | "undone";
  errorMessage: string | null;
}

export interface AuditStats {
  totalMessages: number;
  unreadMessages: number;
  newsletterMessages: number;
  totalSizeBytes: number;
  uniqueSenders: number;
}

export interface SyncProgressEvent {
  accountId: string;
  folderPath: string;
  fetched: number;
  total: number;
  status: "connecting" | "syncing" | "done" | "error";
  message?: string;
}

export interface PlanApplyProgressEvent {
  planId: string;
  moveId: string;
  destFolder: string;
  processed: number;
  total: number;
  status: "running" | "done" | "error";
  message?: string;
}

export interface McpActivityEvent {
  id: string;
  timestamp: string;
  toolName: string;
  summary: string;
  status: "ok" | "blocked" | "pending_ui" | "error";
}

export interface AppSettings {
  mcpEnabled: boolean;
  mcpPort: number;
  mcpRequireUiConfirmation: boolean;
  waveBatchSize: number;
  waveDelayMs: number;
  aiProvider: "none" | "ollama" | "gemini" | "openai_compat";
  aiEndpoint: string;
  aiModel: string;
  microsoftClientId: string;
}

export interface SenderQueryOptions {
  accountId?: string;
  folderPath?: string;
  search?: string;
  filter?: "all" | "newsletter" | "known" | "unknown" | "unread" | "large";
  groupBy?: "sender" | "domain";
  limit?: number;
}

export interface LeakBreachRecord {
  name: string;
  domain: string;
  breachedDate: string;
  industry: string;
  exposedRecords: number | null;
  exposedData: string[];
  passwordRisk: string;
  verified: boolean | null;
  description: string;
}

export interface EmailLeakCheckResult {
  email: string;
  checkedAt: string;
  status: "clean" | "exposed" | "rate_limited" | "error";
  breachCount: number;
  pasteCount: number;
  breaches: LeakBreachRecord[];
  retryAfterSeconds?: number;
  errorMessage?: string;
  providerName: "XposedOrNot";
  providerUrl: string;
}

export type InboxFilterMode = "all" | "unread" | "flagged" | "newsletter";

export interface InboxMessageQueryOptions {
  accountId?: string;
  folderPath?: string;
  search?: string;
  filter?: InboxFilterMode;
  limit?: number;
  offset?: number;
}

export interface InboxMessageListResult {
  items: EmailHeaderRecord[];
  total: number;
  unreadTotal: number;
}

export interface EmailAttachmentMeta {
  id: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  inline: boolean;
  contentId?: string;
}

export interface EmailMessageDetail {
  accountId: string;
  folderPath: string;
  uid: number;
  messageId: string;
  fromRaw: string;
  fromName: string;
  fromAddr: string;
  toRaw: string;
  ccRaw: string;
  replyToRaw: string;
  subject: string;
  dateIso: string;
  dateTs: number;
  sizeBytes: number;
  seen: boolean;
  flagged: boolean;
  hasUnsubscribe: boolean;
  unsubscribeUrl: string | null;
  unsubscribeMailto?: string | null;
  unsubscribeOneClick?: boolean;
  textBody: string;
  htmlBody: string;
  hasExternalImages: boolean;
  attachments: EmailAttachmentMeta[];
}

export interface ComposeAttachmentInput {
  filename: string;
  contentBase64: string;
  contentType?: string;
}

export interface SendEmailInput {
  accountId: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  textBody: string;
  inReplyTo?: string;
  references?: string;
  attachments?: ComposeAttachmentInput[];
}

export interface SendEmailResult {
  ok: true;
  messageId: string;
  appendedToSent: boolean;
}

export interface UpdateEmailFlagsInput {
  accountId: string;
  folderPath: string;
  uid: number;
  seen?: boolean;
  flagged?: boolean;
}
