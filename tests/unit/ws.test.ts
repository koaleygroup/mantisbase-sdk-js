import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BaseAuthStore, MantisBase } from "../../src/index.ts";
import { WS_OPEN, type WsLike } from "../../src/ws.ts";

class FakeSocket implements WsLike {
  readyState = 0;
  sent: string[] = [];
  private listeners = new Map<string, Array<(ev: { data?: unknown }) => void>>();

  constructor(public url: string) {
    queueMicrotask(() => {
      this.readyState = WS_OPEN;
      this.emit("open", {});
      this.emit("message", { data: JSON.stringify({ type: "connected", client_id: "rt_ws_1", topics: [] }) });
    });
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
  }

  addEventListener(type: string, listener: (ev: { data?: unknown }) => void): void {
    const list = this.listeners.get(type) || [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  emit(type: string, ev: { data?: unknown }): void {
    for (const cb of this.listeners.get(type) || []) cb(ev);
  }
}

describe("websocket realtime", () => {
  it("subscribes entity and channel topics and sends channel messages", async () => {
    let socket: FakeSocket | undefined;
    const mb = new MantisBase("http://localhost:7070", {
      authStore: new BaseAuthStore(),
      websocket: (url) => {
        socket = new FakeSocket(url);
        return socket;
      },
    });
    const seen: unknown[] = [];
    mb.entity("posts").subscribeWs("*", (e) => seen.push(e));
    mb.realtime.subscribeWs("ch:room", (e) => seen.push(e));
    await new Promise((r) => setTimeout(r, 20));
    assert.ok(socket);
    assert.match(socket!.url, /\/api\/v1\/realtime\/ws/);
    assert.ok(socket!.sent.some((m) => m.includes('"type":"subscribe"')));
    mb.realtime.createChannelWs({ name: "room" });
    mb.realtime.publishWs("room", { text: "hi" });
    mb.realtime.deleteChannelWs("room");
    assert.ok(socket!.sent.some((m) => m.includes("channel.create")));
    assert.ok(socket!.sent.some((m) => m.includes("channel.publish")));
    socket!.emit("message", {
      data: JSON.stringify({ type: "change", entity: "posts", topic: "posts", action: "insert" }),
    });
    assert.ok(seen.some((e) => (e as { action?: string }).action === "insert"));
    await mb.closeRealtime();
  });
});
