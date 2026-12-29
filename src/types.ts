export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };

export interface ApiEnvelope<T = unknown> {
  status: number;
  data: T;
  error: string | null;
}

export interface EntityRecord {
  id?: string;
  [key: string]: unknown;
}

export interface EntityListPage {
  items_count: number;
  limit: number;
  has_more: boolean;
  cursor: string | null;
  items: EntityRecord[];
}

export interface ListOptions {
  limit?: number;
  after?: string;
  filter?: Record<string, unknown> | string;
  sort?: string;
  fields?: string;
  expand?: string;
}

export interface AuthTokenPayload {
  token: string;
  user: EntityRecord;
}

export interface HealthResponse {
  status: string;
  reason?: string;
}

export interface ListApiKeysOptions {
  /** Limit the list to one user's keys. Non-admin callers may only pass their own id. */
  user_id?: string;
}

export type ChannelMode = "public" | "auth" | "owner";

export interface RealtimeChannel {
  name: string;
  topic: string;
  owner_entity: string;
  owner_id: string;
  publish: ChannelMode;
  subscribe: ChannelMode;
  /** Number of sessions currently subscribed to the channel topic. */
  subscribers: number;
}

export interface RuleCheckField {
  name: string;
  type?: string;
}

export interface RuleCheckOptions {
  /** Allow `@record`, as file rules and the get, update, and delete entity rules do. */
  record?: boolean;
  /** Entity fields suggested on `@req.body` and `@record`. */
  fields?: RuleCheckField[];
  /** Auth entity fields suggested on `@auth.user`. */
  userFields?: RuleCheckField[];
}

export interface RuleDiagnostic {
  severity: "error" | "warning" | "hint";
  code: string;
  message: string;
  /** Start offset in UTF-16 code units. */
  start: number;
  /** End offset in UTF-16 code units. */
  end: number;
  line: number;
  column: number;
  fix?: { title: string; start: number; end: number; replacement: string } | null;
}

export interface RuleCatalogEntry {
  name: string;
  method: boolean;
  signature: string;
  receiver: string;
  returns: string;
  doc: string;
}

export interface RuleCheckResult {
  valid: boolean;
  diagnostics: RuleDiagnostic[];
  catalog: RuleCatalogEntry[];
  /** Context variables available to the expression. */
  schema: Record<string, unknown>;
}

export interface SendOptions {
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  raw?: boolean;
  form?: FormData;
  skipRefresh?: boolean;
}
