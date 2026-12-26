export type AuthRecord = Record<string, unknown> | null;

export type AuthChange = { token: string; record: AuthRecord };

export class BaseAuthStore {
  token = "";
  record: AuthRecord = null;
  private listeners = new Set<(e: AuthChange) => void>();

  get isValid(): boolean {
    if (!this.token) return false;
    const payload = decodeJwt(this.token);
    if (!payload || typeof payload.exp !== "number") return true;
    return payload.exp > Date.now() / 1000;
  }

  save(token: string, record: AuthRecord = null): void {
    this.token = token || "";
    this.record = record;
    this.emit();
  }

  clear(): void {
    this.token = "";
    this.record = null;
    this.emit();
  }

  onChange(cb: (e: AuthChange) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  protected emit(): void {
    const event = { token: this.token, record: this.record };
    for (const cb of this.listeners) cb(event);
  }
}

export class LocalAuthStore extends BaseAuthStore {
  private key: string;

  constructor(key = "mantisbase_auth") {
    super();
    this.key = key;
    this.load();
    if (typeof window !== "undefined") {
      window.addEventListener("storage", (ev) => {
        if (ev.key === this.key) this.load();
      });
    }
  }

  override save(token: string, record: AuthRecord = null): void {
    super.save(token, record);
    this.persist();
  }

  override clear(): void {
    super.clear();
    this.persist();
  }

  private load(): void {
    try {
      const raw =
        typeof localStorage !== "undefined" ? localStorage.getItem(this.key) : null;
      if (!raw) return;
      const parsed = JSON.parse(raw) as { token?: string; record?: AuthRecord };
      super.save(parsed.token || "", parsed.record ?? null);
    } catch {
      /* ignore corrupt storage */
    }
  }

  private persist(): void {
    try {
      if (typeof localStorage === "undefined") return;
      if (!this.token) localStorage.removeItem(this.key);
      else localStorage.setItem(this.key, JSON.stringify({ token: this.token, record: this.record }));
    } catch {
      /* quota / private mode */
    }
  }
}

export class AsyncAuthStore extends BaseAuthStore {
  private saveFn: (serialized: string) => Promise<void> | void;
  private clearFn?: () => Promise<void> | void;

  constructor(opts: {
    save: (serialized: string) => Promise<void> | void;
    clear?: () => Promise<void> | void;
    initial?: string | Promise<string>;
  }) {
    super();
    this.saveFn = opts.save;
    this.clearFn = opts.clear;
    void Promise.resolve(opts.initial).then((raw) => {
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw) as { token?: string; record?: AuthRecord };
        super.save(parsed.token || "", parsed.record ?? null);
      } catch {
        /* ignore */
      }
    });
  }

  override save(token: string, record: AuthRecord = null): void {
    super.save(token, record);
    void this.saveFn(JSON.stringify({ token: this.token, record: this.record }));
  }

  override clear(): void {
    super.clear();
    if (this.clearFn) void this.clearFn();
    else void this.saveFn("");
  }
}

export function decodeJwt(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length < 2) return null;
  try {
    const json = atob(parts[1].replace(/-/g, "+").replace(/_/g, "/"));
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return null;
  }
}
