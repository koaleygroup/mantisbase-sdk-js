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

export interface SendOptions {
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  raw?: boolean;
  form?: FormData;
  skipRefresh?: boolean;
}
