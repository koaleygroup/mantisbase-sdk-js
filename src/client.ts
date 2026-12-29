import { AsyncAuthStore, BaseAuthStore, LocalAuthStore, decodeJwt } from "./auth-store.js";
import { ClientResponseError } from "./errors.js";
import { takeSseFrames } from "./sse.js";
import { RealtimeWs, wsUrl, type WsFactory } from "./ws.js";
import type {
  AuthTokenPayload,
  EntityListPage,
  EntityRecord,
  HealthResponse,
  ListApiKeysOptions,
  ListOptions,
  RealtimeChannel,
  RuleCheckOptions,
  RuleCheckResult,
  SendOptions,
} from "./types.js";

export type FetchLike = typeof fetch;

export interface ClientOptions {
  fetch?: FetchLike;
  authStore?: BaseAuthStore;
  timeoutMs?: number;
  websocket?: WsFactory;
}

function defaultStore(): BaseAuthStore {
  try {
    if (typeof localStorage !== "undefined") return new LocalAuthStore();
  } catch {
    /* node */
  }
  return new BaseAuthStore();
}

export class MantisBase {
  baseUrl: string;
  authStore: BaseAuthStore;
  private fetchImpl: FetchLike;
  private timeoutMs: number;
  private sse: EventSource | null = null;
  private sseClientId = "";
  private sseHandlers = new Map<string, Set<(e: unknown) => void>>();
  private refreshPath: string | null = null;
  private refreshing: Promise<void> | null = null;
  private wsFactory?: WsFactory;
  private wsClient: RealtimeWs | null = null;

  constructor(baseUrl = "http://localhost:7070", authStoreOrOpts?: BaseAuthStore | ClientOptions, maybeOpts?: ClientOptions) {
    this.baseUrl = baseUrl.replace(/\/$/, "");
    const opts: ClientOptions =
      authStoreOrOpts instanceof BaseAuthStore
        ? { ...(maybeOpts || {}), authStore: authStoreOrOpts }
        : authStoreOrOpts || {};
    this.authStore = opts.authStore || defaultStore();
    this.fetchImpl = opts.fetch || fetch.bind(globalThis);
    this.timeoutMs = opts.timeoutMs ?? 30000;
    this.wsFactory = opts.websocket;
  }

  apiUrl(path: string): string {
    if (path.startsWith("http://") || path.startsWith("https://")) return path;
    const p = path.startsWith("/") ? path : `/${path}`;
    if (p.startsWith("/api/v1")) return `${this.baseUrl}${p}`;
    return `${this.baseUrl}/api/v1${p}`;
  }

  async health(): Promise<HealthResponse> {
    return this.send<HealthResponse>("GET", "/health", { raw: true });
  }

  async metrics(): Promise<string> {
    return this.send<string>("GET", "/metrics", { raw: true });
  }

  auth(entity?: string): AuthService {
    return new AuthService(this, entity);
  }

  get admins(): AdminService {
    return new AdminService(this);
  }

  entity(name: string): EntityService {
    return new EntityService(this, name);
  }

  get schemas(): SchemaService {
    return new SchemaService(this);
  }

  get files(): FileService {
    return new FileService(this);
  }

  get realtime(): RealtimeService {
    return new RealtimeService(this);
  }

  get sys(): SysService {
    return new SysService(this);
  }

  get settings(): SettingsService {
    return new SettingsService(this);
  }

  /** Typed service helper: unwrap `{ status, data, error }` and return `data`. */
  async request<T = unknown>(method: string, path: string, opts: SendOptions = {}): Promise<T> {
    const parsed = await this.send<unknown>(method, path, opts);
    if (parsed && typeof parsed === "object" && "data" in (parsed as object) && "status" in (parsed as object)) {
      return (parsed as { data: T }).data;
    }
    return parsed as T;
  }

  /** Generic HTTP call. Always returns the raw body so custom script JSON is not force-unwrapped. */
  async send<T = unknown>(method: string, path: string, opts: SendOptions = {}): Promise<T> {
    const url = new URL(this.apiUrl(path));
    if (opts.query) {
      for (const [k, v] of Object.entries(opts.query)) {
        if (v === undefined) continue;
        url.searchParams.set(k, String(v));
      }
    }

    if (!opts.skipRefresh) await this.maybeRefresh(path);

    const headers: Record<string, string> = { ...(opts.headers || {}) };
    if (this.authStore.token && !headers.Authorization) {
      headers.Authorization = `Bearer ${this.authStore.token}`;
    }

    let body: BodyInit | undefined;
    if (opts.form) {
      body = opts.form;
    } else if (opts.body !== undefined) {
      headers["Content-Type"] = headers["Content-Type"] || "application/json";
      body = JSON.stringify(opts.body);
    }

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.timeoutMs);
    if (opts.signal) {
      if (opts.signal.aborted) ctrl.abort();
      else opts.signal.addEventListener("abort", () => ctrl.abort(), { once: true });
    }

    let res: Response;
    try {
      res = await this.fetchImpl(url.toString(), {
        method,
        headers,
        body,
        signal: ctrl.signal,
        credentials: "include",
      });
    } catch (err) {
      clearTimeout(timer);
      const e = err instanceof Error ? err : new Error(String(err));
      throw new ClientResponseError({
        url: url.toString(),
        status: 0,
        isAbort: e.name === "AbortError",
        originalError: e,
        message: e.message,
      });
    }
    clearTimeout(timer);

    const ctype = res.headers.get("content-type") || "";
    let parsed: unknown = null;
    if (ctype.includes("application/json")) {
      parsed = await res.json().catch(() => null);
    } else if (res.status !== 204) {
      parsed = await res.text();
    }

    if (!res.ok) {
      throw new ClientResponseError({
        url: url.toString(),
        status: res.status,
        response: parsed,
        message: errorMessage(parsed, res.status),
      });
    }

    return parsed as T;
  }

  rememberAuth(kind: "user" | "admin", entity?: string): void {
    this.refreshPath = kind === "admin" ? "/sys/admins/refresh" : entity ? `/auth/${entity}/refresh` : null;
  }

  private async maybeRefresh(path: string): Promise<void> {
    if (!this.authStore.token || !this.refreshPath) return;
    if (path.includes("/refresh") || path.includes("/login") || path.includes("/logout")) return;
    if (!tokenExpiresSoon(this.authStore.token)) return;
    if (!this.refreshing) {
      this.refreshing = this.request<AuthTokenPayload>("POST", this.refreshPath, { skipRefresh: true })
        .then((data) => {
          this.authStore.save(data.token, data.user ?? this.authStore.record);
        })
        .finally(() => {
          this.refreshing = null;
        });
    }
    await this.refreshing;
  }

  fileUrl(entity: string, filename: string): string {
    return this.apiUrl(`/files/${encodeURIComponent(entity)}/${encodeURIComponent(filename)}`);
  }

  subscribe(topic: string, cb: (e: unknown) => void): () => void {
    if (!this.sseHandlers.has(topic)) this.sseHandlers.set(topic, new Set());
    this.sseHandlers.get(topic)!.add(cb);
    void this.ensureSse().catch((err) => this.onSse("error", { message: String(err) }));
    return () => this.unsubscribe(topic, cb);
  }

  unsubscribe(topic?: string, cb?: (e: unknown) => void): void {
    if (!topic) {
      this.sseHandlers.clear();
    } else if (cb) {
      this.sseHandlers.get(topic)?.delete(cb);
    } else {
      this.sseHandlers.delete(topic);
    }
    void this.syncSseTopics();
  }

  private async ensureSse(): Promise<void> {
    if (this.sse) {
      await this.syncSseTopics();
      return;
    }
    const topics = [...this.sseHandlers.keys()].filter((t) => t !== "*");
    const qs = new URLSearchParams();
    if (topics.length) qs.set("topics", topics.join(","));
    if (this.authStore.token) qs.set("token", this.authStore.token);
    const url = `${this.apiUrl("/realtime")}${qs.toString() ? `?${qs}` : ""}`;

    if (typeof EventSource !== "undefined") {
      this.sse = new EventSource(url);
      this.sse.addEventListener("connected", (ev) => this.onSse("connected", parseEvent(ev)));
      this.sse.addEventListener("change", (ev) => this.onSse("change", parseEvent(ev)));
      this.sse.addEventListener("message", (ev) => this.onSse("message", parseEvent(ev)));
      this.sse.addEventListener("ping", (ev) => this.onSse("ping", parseEvent(ev)));
      this.sse.addEventListener("closed", (ev) => this.onSse("closed", parseEvent(ev)));
      this.sse.addEventListener("error", (ev) => this.onSse("error", parseEvent(ev)));
      return;
    }

    const headers: Record<string, string> = {};
    if (this.authStore.token) headers.Authorization = `Bearer ${this.authStore.token}`;
    const res = await this.fetchImpl(url, { headers });
    if (!res.ok || !res.body) {
      throw new ClientResponseError({ url, status: res.status, message: "SSE connection failed" });
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
    void (async () => {
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const parsed = takeSseFrames(buf);
          buf = parsed.rest;
          for (const frame of parsed.frames) this.onSse(frame.event, frame.data);
        }
      } catch {
        /* closed */
      }
    })();
    this.sse = { close: () => reader.cancel() } as unknown as EventSource;
  }

  private onSse(event: string, data: unknown): void {
    if (event === "connected") {
      this.sseClientId = String((data as { client_id?: string }).client_id || "");
      void this.syncSseTopics();
    }
    this.dispatch("*", data);
    for (const topic of this.sseHandlers.keys()) this.dispatch(topic, data);
    const rec = data as { entity?: string; topic?: string };
    if (rec?.entity) this.dispatch(rec.entity, data);
    if (rec?.topic) this.dispatch(rec.topic, data);
  }

  private async syncSseTopics(): Promise<void> {
    if (!this.sse || !this.sseClientId) return;
    const topics = [...this.sseHandlers.keys()].filter((t) => t !== "*");
    await this.request("POST", "/realtime", {
      body: { client_id: this.sseClientId, topics, token: this.authStore.token || undefined },
    });
  }

  private dispatch(topic: string, data: unknown): void {
    const set = this.sseHandlers.get(topic);
    if (!set) return;
    for (const cb of set) cb(data);
  }

  subscribeWs(topic: string, cb: (e: unknown) => void): () => void {
    return this.ensureWs().subscribe(topic, cb);
  }

  unsubscribeWs(topic?: string, cb?: (e: unknown) => void): void {
    this.wsClient?.unsubscribe(topic, cb);
  }

  wsAuth(token: string): void {
    this.ensureWs().auth(token);
  }

  wsCreateChannel(body: Record<string, unknown>): void {
    this.ensureWs().createChannel(body);
  }

  wsPublish(name: string, data: unknown): void {
    this.ensureWs().publish(name, data);
  }

  wsDeleteChannel(name: string): void {
    this.ensureWs().deleteChannel(name);
  }

  async closeRealtime(): Promise<void> {
    this.sse?.close();
    this.sse = null;
    this.sseClientId = "";
    this.wsClient?.close();
    this.wsClient = null;
    await new Promise((r) => setTimeout(r, 200));
  }

  private ensureWs(): RealtimeWs {
    if (this.wsClient) return this.wsClient;
    const factory =
      this.wsFactory ||
      ((url: string) => {
        if (typeof WebSocket === "undefined") {
          throw new ClientResponseError({ message: "WebSocket is not available in this runtime" });
        }
        return new WebSocket(url) as unknown as import("./ws.js").WsLike;
      });
    this.wsClient = new RealtimeWs(wsUrl(this.baseUrl, this.authStore.token || undefined), factory, this.authStore.token || undefined);
    return this.wsClient;
  }
}

function parseEvent(ev: Event): unknown {
  const data = (ev as MessageEvent).data;
  if (typeof data !== "string") return data;
  try {
    return JSON.parse(data);
  } catch {
    return data;
  }
}

function errorMessage(parsed: unknown, status: number): string {
  if (parsed && typeof parsed === "object" && "error" in parsed) {
    const err = (parsed as { error?: unknown }).error;
    if (typeof err === "string" && err) return err;
  }
  return `Request failed with status ${status}`;
}

export class AuthService {
  constructor(private client: MantisBase, private entityName?: string) {}

  private entity(): string {
    if (!this.entityName) throw new ClientResponseError({ message: "auth entity name is required" });
    return this.entityName;
  }

  verify() {
    return this.client.request("GET", "/auth/verify");
  }

  methods() {
    return this.client.request("GET", `/auth/${this.entity()}/methods`);
  }

  async login(identity: string, password: string): Promise<AuthTokenPayload> {
    const data = await this.client.request<AuthTokenPayload>("POST", `/auth/${this.entity()}/login`, {
      body: { identity, password },
    });
    this.client.authStore.save(data.token, data.user);
    this.client.rememberAuth("user", this.entity());
    return data;
  }

  authWithPassword(identity: string, password: string) {
    return this.login(identity, password);
  }

  requestOtp(email: string) {
    return this.client.request("POST", `/auth/${this.entity()}/otp/request`, { body: { email } });
  }

  async loginWithOtp(email: string, otp: string): Promise<AuthTokenPayload> {
    const data = await this.client.request<AuthTokenPayload>("POST", `/auth/${this.entity()}/otp/login`, {
      body: { email, otp },
    });
    this.client.authStore.save(data.token, data.user);
    this.client.rememberAuth("user", this.entity());
    return data;
  }

  requestVerification(email: string) {
    return this.client.request("POST", `/auth/${this.entity()}/verify-email/request`, { body: { email } });
  }

  confirmVerification(token: string) {
    return this.client.request("POST", `/auth/${this.entity()}/verify-email`, { body: { token } });
  }

  confirmVerificationFromLink(token: string) {
    return this.client.send("GET", `/auth/${this.entity()}/verify-email`, { query: { token } });
  }

  requestPasswordReset(email: string) {
    return this.client.request("POST", `/auth/${this.entity()}/password-reset/request`, { body: { email } });
  }

  confirmPasswordReset(token: string, password: string) {
    return this.client.request("POST", `/auth/${this.entity()}/password-reset`, { body: { token, password } });
  }

  passwordResetUrl(token: string) {
    const url = new URL(this.client.apiUrl(`/auth/${this.entity()}/password-reset`));
    url.searchParams.set("token", token);
    return url.toString();
  }

  async refresh(): Promise<AuthTokenPayload> {
    const data = await this.client.request<AuthTokenPayload>("POST", `/auth/${this.entity()}/refresh`, { skipRefresh: true });
    this.client.authStore.save(data.token, data.user ?? this.client.authStore.record);
    this.client.rememberAuth("user", this.entity());
    return data;
  }

  async logout() {
    try {
      await this.client.request("POST", `/auth/${this.entity()}/logout`, { skipRefresh: true });
    } finally {
      this.client.authStore.clear();
      this.client.rememberAuth("user");
    }
  }

  /** Admins see every key for the entity, or one user's with `user_id`. Other callers see only their own. */
  listApiKeys(opts: ListApiKeysOptions = {}) {
    return this.client.request("GET", `/auth/${this.entity()}/api-keys`, { query: { user_id: opts.user_id } });
  }

  /** Admins must pass `user_id` for an existing user of the entity. Other callers create keys only for themselves. */
  createApiKey(body: Record<string, unknown>) {
    return this.client.request("POST", `/auth/${this.entity()}/api-keys`, { body });
  }

  deleteApiKey(id: string) {
    return this.client.request("DELETE", `/auth/${this.entity()}/api-keys/${id}`);
  }

  oauthAuthorizeUrl(provider: string, redirectUri?: string) {
    const url = new URL(this.client.apiUrl(`/auth/${this.entity()}/oauth/authorize/${provider}`));
    if (redirectUri) url.searchParams.set("redirect_uri", redirectUri);
    return url.toString();
  }

  oauthProviders() {
    return this.client.request("GET", `/auth/${this.entity()}/oauth/providers`);
  }

  oauthAccounts() {
    return this.client.request("GET", `/auth/${this.entity()}/oauth/accounts`);
  }

  oauthLink(provider: string) {
    return this.client.request("POST", `/auth/${this.entity()}/oauth/link/${provider}`);
  }

  oauthUnlink(provider: string) {
    return this.client.request("DELETE", `/auth/${this.entity()}/oauth/link/${provider}`);
  }
}

export class AdminService {
  constructor(private client: MantisBase) {}

  async login(identity: string, password: string): Promise<AuthTokenPayload> {
    const data = await this.client.request<AuthTokenPayload>("POST", "/sys/admins/login", {
      body: { identity, password },
    });
    this.client.authStore.save(data.token, data.user);
    this.client.rememberAuth("admin");
    return data;
  }

  authWithPassword(identity: string, password: string) {
    return this.login(identity, password);
  }

  async refresh() {
    const data = await this.client.request<AuthTokenPayload>("POST", "/sys/admins/refresh", { skipRefresh: true });
    this.client.authStore.save(data.token, data.user ?? this.client.authStore.record);
    this.client.rememberAuth("admin");
    return data;
  }

  async logout() {
    try {
      await this.client.request("POST", "/sys/admins/logout", { skipRefresh: true });
    } finally {
      this.client.authStore.clear();
      this.client.rememberAuth("admin");
    }
  }

  setup(body: Record<string, unknown>) {
    return this.client.request("POST", "/sys/admins/setup", { body });
  }

  list() {
    return this.client.request("GET", "/sys/admins");
  }

  create(body: Record<string, unknown>) {
    return this.client.request("POST", "/sys/admins", { body });
  }

  get(id: string) {
    return this.client.request("GET", `/sys/admins/${id}`);
  }

  update(id: string, body: Record<string, unknown>) {
    return this.client.request("PATCH", `/sys/admins/${id}`, { body });
  }

  delete(id: string) {
    return this.client.request("DELETE", `/sys/admins/${id}`);
  }
}

export class EntityService {
  constructor(private client: MantisBase, private name: string) {}

  list(opts: ListOptions = {}): Promise<EntityListPage> {
    const query: Record<string, string | number | undefined> = {
      limit: opts.limit,
      after: opts.after,
      sort: opts.sort,
      fields: opts.fields,
      expand: opts.expand,
    };
    if (opts.filter !== undefined) {
      query.filter = typeof opts.filter === "string" ? opts.filter : JSON.stringify(opts.filter);
    }
    return this.client.request<EntityListPage>("GET", `/entities/${this.name}`, { query });
  }

  getList(_page: number, perPage: number, opts: ListOptions = {}) {
    return this.list({ ...opts, limit: perPage });
  }

  async getFullList(opts: ListOptions = {}): Promise<EntityRecord[]> {
    const items: EntityRecord[] = [];
    let after = opts.after;
    for (;;) {
      const page = await this.list({ ...opts, after, limit: opts.limit ?? 100 });
      items.push(...page.items);
      if (!page.has_more || !page.cursor) break;
      after = page.cursor;
    }
    return items;
  }

  getOne(id: string, opts: Pick<ListOptions, "fields" | "expand"> = {}) {
    return this.client.request<EntityRecord>("GET", `/entities/${this.name}/${id}`, { query: opts });
  }

  create(body: Record<string, unknown> | FormData) {
    if (typeof FormData !== "undefined" && body instanceof FormData) {
      return this.client.request<EntityRecord>("POST", `/entities/${this.name}`, { form: body });
    }
    return this.client.request<EntityRecord>("POST", `/entities/${this.name}`, { body });
  }

  update(id: string, body: Record<string, unknown> | FormData) {
    if (typeof FormData !== "undefined" && body instanceof FormData) {
      return this.client.request<EntityRecord>("PATCH", `/entities/${this.name}/${id}`, { form: body });
    }
    return this.client.request<EntityRecord>("PATCH", `/entities/${this.name}/${id}`, { body });
  }

  delete(id: string) {
    return this.client.request("DELETE", `/entities/${this.name}/${id}`);
  }

  batchCreate(records: Record<string, unknown>[]) {
    return this.client.request("POST", `/batch/entities/${this.name}`, { body: records });
  }

  batchUpdate(records: Record<string, unknown>[]) {
    return this.client.request("PATCH", `/batch/entities/${this.name}`, { body: records });
  }

  batchDelete(ids: Array<string | { id: string }>) {
    return this.client.request("DELETE", `/batch/entities/${this.name}`, { body: ids });
  }

  subscribe(topic: string, cb: (e: unknown) => void) {
    const t = topic === "*" ? this.name : topic.includes(":") || topic.startsWith("ch:") ? topic : `${this.name}:${topic}`;
    return this.client.subscribe(topic === "*" ? this.name : t, cb);
  }

  unsubscribe() {
    this.client.unsubscribe(this.name);
  }

  subscribeWs(topic: string, cb: (e: unknown) => void) {
    const t = topic === "*" ? this.name : topic.includes(":") || topic.startsWith("ch:") ? topic : `${this.name}:${topic}`;
    return this.client.subscribeWs(topic === "*" ? this.name : t, cb);
  }

  unsubscribeWs() {
    this.client.unsubscribeWs(this.name);
  }
}

export class SchemaService {
  constructor(private client: MantisBase) {}
  list() {
    return this.client.request("GET", "/schemas");
  }
  get(nameOrId: string) {
    return this.client.request("GET", `/schemas/${nameOrId}`);
  }
  create(body: Record<string, unknown>) {
    return this.client.request("POST", "/schemas", { body });
  }
  update(nameOrId: string, body: Record<string, unknown>) {
    return this.client.request("PATCH", `/schemas/${nameOrId}`, { body });
  }
  delete(nameOrId: string) {
    return this.client.request("DELETE", `/schemas/${nameOrId}`);
  }
  /** Check a custom access rule expression. Admin only. Invalid expressions resolve with `valid: false`. */
  checkRule(expr: string, opts: RuleCheckOptions = {}) {
    return this.client.request<RuleCheckResult>("POST", "/rules/check", { body: { ...opts, expr } });
  }
}

export class FileService {
  constructor(private client: MantisBase) {}
  url(entity: string, filename: string) {
    return this.client.fileUrl(entity, filename);
  }
  get(entity: string, filename: string) {
    return this.client.send("GET", `/files/${entity}/${filename}`, { raw: true });
  }
  patchRules(entity: string, filename: string, body: Record<string, unknown>) {
    return this.client.request("PATCH", `/files/${entity}/${filename}`, { body });
  }
  listCustom() {
    return this.client.request("GET", "/files");
  }
  uploadCustom(form: FormData) {
    return this.client.request("POST", "/files", { form });
  }
  getCustom(file: string) {
    return this.client.send("GET", `/files/@scripts/${file}`, { raw: true });
  }
  patchCustom(file: string, body: Record<string, unknown>) {
    return this.client.request("PATCH", `/files/@scripts/${file}`, { body });
  }
  deleteCustom(file: string) {
    return this.client.request("DELETE", `/files/@scripts/${file}`);
  }
}

export class RealtimeService {
  constructor(private client: MantisBase) {}
  subscribe(topic: string, cb: (e: unknown) => void) {
    return this.client.subscribe(topic, cb);
  }
  unsubscribe(topic?: string) {
    this.client.unsubscribe(topic);
  }
  /** List every in-memory channel with its owner, modes, and subscriber count. Admin only. */
  listChannels() {
    return this.client.request<RealtimeChannel[]>("GET", "/realtime/channels");
  }
  createChannel(body: Record<string, unknown>) {
    return this.client.request("POST", "/realtime/channels", { body });
  }
  publish(name: string, data: unknown) {
    return this.client.request("POST", `/realtime/channels/${name}`, { body: { data } });
  }
  deleteChannel(name: string) {
    return this.client.request("DELETE", `/realtime/channels/${name}`);
  }
  subscribeWs(topic: string, cb: (e: unknown) => void) {
    return this.client.subscribeWs(topic, cb);
  }
  unsubscribeWs(topic?: string) {
    this.client.unsubscribeWs(topic);
  }
  authWs(token: string) {
    this.client.wsAuth(token);
  }
  createChannelWs(body: Record<string, unknown>) {
    this.client.wsCreateChannel(body);
  }
  publishWs(name: string, data: unknown) {
    this.client.wsPublish(name, data);
  }
  deleteChannelWs(name: string) {
    this.client.wsDeleteChannel(name);
  }
}

export class SettingsService {
  constructor(private client: MantisBase) {}
  get() {
    return this.client.request<Record<string, unknown>>("GET", "/sys/settings/config");
  }
  update(patch: Record<string, unknown>) {
    return this.client.request<Record<string, unknown>>("PATCH", "/sys/settings/config", { body: patch });
  }
  async getValue(key: string) {
    const cfg = await this.get();
    return cfg?.[key];
  }
  setValue(key: string, value: unknown) {
    return this.update({ [key]: value });
  }
  smtpTest(email: string) {
    return this.client.request("POST", "/sys/settings/smtp/test", { body: { email } });
  }
}

export class SysService {
  constructor(private client: MantisBase) {}
  backups() {
    return this.client.request("GET", "/sys/backups");
  }
  createBackup(body: Record<string, unknown> = {}) {
    return this.client.request("POST", "/sys/backups", { body });
  }
  backup(id: string) {
    return this.client.request("GET", `/sys/backups/${id}`);
  }
  logs(query: Record<string, string | number | undefined> = {}) {
    return this.client.request("GET", "/sys/logs", { query });
  }
  settings() {
    return this.client.settings.get();
  }
  patchSettings(body: Record<string, unknown>) {
    return this.client.settings.update(body);
  }
  smtpTest(body: Record<string, unknown> = {}) {
    return this.client.request("POST", "/sys/settings/smtp/test", { body });
  }
  checkUpdate() {
    return this.client.request("GET", "/sys/update");
  }
  applyUpdate() {
    return this.client.request("POST", "/sys/update");
  }
  apiKeys() {
    return this.client.request("GET", "/sys/api-keys");
  }
  createApiKey(body: Record<string, unknown>) {
    return this.client.request("POST", "/sys/api-keys", { body });
  }
  deleteApiKey(id: string) {
    return this.client.request("DELETE", `/sys/api-keys/${id}`);
  }
  oauthProviders() {
    return this.client.request("GET", "/sys/oauth/providers");
  }
  createOauthProvider(body: Record<string, unknown>) {
    return this.client.request("POST", "/sys/oauth/providers", { body });
  }
  patchOauthProvider(id: string, body: Record<string, unknown>) {
    return this.client.request("PATCH", `/sys/oauth/providers/${id}`, { body });
  }
  deleteOauthProvider(id: string) {
    return this.client.request("DELETE", `/sys/oauth/providers/${id}`);
  }
  enableEntityOauth(body: Record<string, unknown>) {
    return this.client.request("POST", "/sys/oauth/entity-config", { body });
  }
  disableEntityOauth(body: Record<string, unknown>) {
    return this.client.request("DELETE", "/sys/oauth/entity-config", { body });
  }
}

export function tokenExpiresSoon(token: string, skewSec = 30): boolean {
  const payload = decodeJwt(token);
  if (!payload || typeof payload.exp !== "number") return false;
  return payload.exp - Date.now() / 1000 < skewSec;
}

export { BaseAuthStore, LocalAuthStore, AsyncAuthStore, ClientResponseError };
export default MantisBase;
