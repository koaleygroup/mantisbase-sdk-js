export type WsHandler = (event: unknown) => void;

export interface WsLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: string, listener: (ev: { data?: unknown }) => void): void;
}

export type WsFactory = (url: string) => WsLike;

export const WS_OPEN = 1;

export function wsUrl(baseUrl: string, token?: string): string {
  const http = baseUrl.replace(/\/$/, "");
  const ws = http.startsWith("https://")
    ? `wss://${http.slice("https://".length)}`
    : http.startsWith("http://")
      ? `ws://${http.slice("http://".length)}`
      : http;
  const url = `${ws}/api/v1/realtime/ws`;
  return token ? `${url}?token=${encodeURIComponent(token)}` : url;
}

export function encodeWs(message: Record<string, unknown>): string {
  return JSON.stringify(message);
}

export function decodeWs(raw: unknown): unknown {
  let text: string | null = null;
  if (typeof raw === "string") text = raw;
  else if (raw instanceof ArrayBuffer) text = new TextDecoder().decode(raw);
  else if (ArrayBuffer.isView(raw)) text = new TextDecoder().decode(raw as ArrayBufferView);
  else if (typeof Buffer !== "undefined" && Buffer.isBuffer(raw)) text = raw.toString("utf8");
  if (text == null) return raw;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export class RealtimeWs {
  private socket: WsLike | null = null;
  private handlers = new Map<string, Set<WsHandler>>();
  private pending: string[] = [];
  clientId = "";

  constructor(
    private readonly url: string,
    private readonly factory: WsFactory,
    private readonly token?: string,
  ) {}

  subscribe(topic: string, cb: WsHandler): () => void {
    if (!this.handlers.has(topic)) this.handlers.set(topic, new Set());
    this.handlers.get(topic)!.add(cb);
    void this.ensure();
    this.syncTopics();
    return () => this.unsubscribe(topic, cb);
  }

  unsubscribe(topic?: string, cb?: WsHandler): void {
    if (!topic) this.handlers.clear();
    else if (cb) this.handlers.get(topic)?.delete(cb);
    else this.handlers.delete(topic);
    this.syncTopics();
  }

  auth(token: string): void {
    this.send({ type: "auth", token });
  }

  createChannel(body: Record<string, unknown>): void {
    this.send({ type: "channel.create", ...body });
  }

  publish(name: string, data: unknown): void {
    const topic = name.startsWith("ch:") ? name : `ch:${name}`;
    this.send({ type: "channel.publish", topic, data });
  }

  deleteChannel(name: string): void {
    const topic = name.startsWith("ch:") ? name : `ch:${name}`;
    this.send({ type: "channel.delete", topic });
  }

  close(): void {
    this.socket?.close();
    this.socket = null;
    this.clientId = "";
    this.pending = [];
  }

  private ensure(): void {
    if (this.socket) return;
    this.socket = this.factory(this.url);
    const onOpen = () => {
      for (const msg of this.pending) this.socket?.send(msg);
      this.pending = [];
      this.syncTopics();
    };
    this.socket.addEventListener("open", onOpen);
    this.socket.addEventListener("message", (ev) => this.onMessage(decodeWs(ev.data)));
    this.socket.addEventListener("error", (ev) => this.onMessage({ type: "error", error: ev }));
    if (this.socket.readyState === WS_OPEN) onOpen();
  }

  private syncTopics(): void {
    if (!this.socket) return;
    const topics = [...this.handlers.keys()].filter((t) => t !== "*");
    this.send({
      type: "subscribe",
      topics,
      token: this.token || undefined,
    });
  }

  private send(message: Record<string, unknown>): void {
    const raw = encodeWs(message);
    if (this.socket && this.socket.readyState === WS_OPEN) this.socket.send(raw);
    else this.pending.push(raw);
  }

  private onMessage(data: unknown): void {
    const rec = data as { type?: string; client_id?: string; entity?: string; topic?: string };
    if (rec?.type === "connected") this.clientId = String(rec.client_id || "");
    this.dispatch("*", data);
    for (const topic of this.handlers.keys()) this.dispatch(topic, data);
    if (rec?.entity) this.dispatch(rec.entity, data);
    if (rec?.topic) this.dispatch(rec.topic, data);
  }

  private dispatch(topic: string, data: unknown): void {
    const set = this.handlers.get(topic);
    if (!set) return;
    for (const cb of set) cb(data);
  }
}
