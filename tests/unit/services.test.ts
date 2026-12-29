import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BaseAuthStore, ClientResponseError, MantisBase, decodeWs, encodeWs, parseSseChunk, takeSseFrames, wsUrl } from "../../src/index.ts";
import { envelope, jsonResponse, mockFetch } from "./helpers.ts";

describe("remaining auth methods", () => {
  it("covers otp, email, password reset, api keys, and oauth helpers", async () => {
    const { fetchImpl, calls } = mockFetch((url, init) => {
      if (url.includes("/otp/login")) return jsonResponse(200, envelope(200, { token: "otp", user: { id: "u1" } }));
      if (init.method === "DELETE") return jsonResponse(200, envelope(200, { deleted: true }));
      return jsonResponse(200, envelope(200, { ok: true }));
    });
    const store = new BaseAuthStore();
    const mb = new MantisBase("http://x", { fetch: fetchImpl, authStore: store });
    await mb.auth("users").requestOtp("a@b.c");
    await mb.auth("users").loginWithOtp("a@b.c", "123456");
    assert.equal(store.token, "otp");
    await mb.auth("users").requestVerification("a@b.c");
    await mb.auth("users").confirmVerification("vtok");
    await mb.auth("users").requestPasswordReset("a@b.c");
    await mb.auth("users").confirmPasswordReset("rtok", "new-password");
    await mb.auth("users").listApiKeys();
    await mb.auth("users").createApiKey({ name: "cli" });
    await mb.auth("users").deleteApiKey("k1");
    await mb.auth("users").oauthProviders();
    await mb.auth("users").oauthAccounts();
    await mb.auth("users").oauthLink("google");
    await mb.auth("users").oauthUnlink("google");
    await mb.auth("users").logout();
    assert.equal(store.token, "");
    assert.ok(calls.some((c) => c.url.includes("/otp/request")));
    assert.ok(calls.some((c) => c.url.includes("/api-keys/k1")));
  });

  it("maps OTP login 403 when the method is disabled", async () => {
    const { fetchImpl } = mockFetch(() => jsonResponse(403, envelope(403, {}, "OTP login is disabled")));
    const mb = new MantisBase("http://x", { fetch: fetchImpl, authStore: new BaseAuthStore() });
    await assert.rejects(() => mb.auth("users").loginWithOtp("a@b.c", "000000"), (err: unknown) => {
      assert.equal((err as ClientResponseError).status, 403);
      return true;
    });
  });
});

describe("entity api key filters", () => {
  it("sends user_id only when it is given", async () => {
    const { fetchImpl, calls } = mockFetch(() => jsonResponse(200, envelope(200, [])));
    const mb = new MantisBase("http://x", { fetch: fetchImpl, authStore: new BaseAuthStore() });
    await mb.auth("users").listApiKeys();
    await mb.auth("users").listApiKeys({ user_id: "u 1" });
    assert.equal(calls[0].url, "http://x/api/v1/auth/users/api-keys");
    assert.equal(new URL(calls[1].url).searchParams.get("user_id"), "u 1");
  });
});

describe("rule check", () => {
  it("posts the expression with its options and returns diagnostics", async () => {
    const result = { valid: false, diagnostics: [{ severity: "error", message: "bad" }], catalog: [], schema: {} };
    const { fetchImpl, calls } = mockFetch(() => jsonResponse(200, envelope(200, result)));
    const mb = new MantisBase("http://x", { fetch: fetchImpl, authStore: new BaseAuthStore() });
    const checked = await mb.schemas.checkRule("@record.owner ==", {
      record: true,
      fields: [{ name: "owner", type: "string" }],
      userFields: [{ name: "email" }],
    });
    assert.equal(checked.valid, false);
    assert.equal(checked.diagnostics[0].severity, "error");
    assert.equal(calls[0].url, "http://x/api/v1/rules/check");
    assert.equal(calls[0].init.method, "POST");
    assert.deepEqual(JSON.parse(String(calls[0].init.body)), {
      expr: "@record.owner ==",
      record: true,
      fields: [{ name: "owner", type: "string" }],
      userFields: [{ name: "email" }],
    });
  });
});

describe("realtime channel list", () => {
  it("gets the channel list", async () => {
    const { fetchImpl, calls } = mockFetch(() => jsonResponse(200, envelope(200, [{ name: "room", subscribers: 2 }])));
    const mb = new MantisBase("http://x", { fetch: fetchImpl, authStore: new BaseAuthStore() });
    const channels = await mb.realtime.listChannels();
    assert.equal(channels[0].subscribers, 2);
    assert.equal(calls[0].url, "http://x/api/v1/realtime/channels");
    assert.equal(calls[0].init.method, "GET");
  });
});

describe("files", () => {
  it("builds file URLs and sends catalog requests", async () => {
    const { fetchImpl, calls } = mockFetch((url) => {
      if (url.includes("/files/posts/a.png")) return new Response("png", { status: 200, headers: { "content-type": "image/png" } });
      return jsonResponse(200, envelope(200, { ok: true }));
    });
    const mb = new MantisBase("http://x", { fetch: fetchImpl, authStore: new BaseAuthStore() });
    assert.equal(mb.files.url("posts", "a.png"), "http://x/api/v1/files/posts/a.png");
    assert.equal(await mb.files.get("posts", "a.png"), "png");
    await mb.files.patchRules("posts", "a.png", { get: { mode: "auth" } });
    await mb.files.listCustom();
    await mb.files.uploadCustom(new FormData());
    await mb.files.patchCustom("note.txt", { get: { mode: "public" } });
    await mb.files.deleteCustom("note.txt");
    assert.ok(calls.some((c) => c.url.includes("/files/@scripts/note.txt") && c.init.method === "DELETE"));
  });

  it("maps missing file GET to 404", async () => {
    const { fetchImpl } = mockFetch(() => jsonResponse(404, envelope(404, {}, "missing")));
    const mb = new MantisBase("http://x", { fetch: fetchImpl, authStore: new BaseAuthStore() });
    await assert.rejects(() => mb.files.get("posts", "missing.png"), (err: unknown) => {
      assert.equal((err as ClientResponseError).status, 404);
      return true;
    });
  });
});

describe("settings", () => {
  it("gets, patches, and reads or writes one key", async () => {
    const { fetchImpl, calls } = mockFetch((url, init) => {
      if (init.method === "PATCH") return jsonResponse(200, envelope(200, { orgName: "Acme", maxFileSize: 10 }));
      return jsonResponse(200, envelope(200, { orgName: "Old", maxFileSize: 10 }));
    });
    const mb = new MantisBase("http://x", { fetch: fetchImpl, authStore: new BaseAuthStore() });
    const cfg = await mb.settings.get();
    assert.equal(cfg.orgName, "Old");
    assert.equal(await mb.settings.getValue("orgName"), "Old");
    await mb.settings.setValue("orgName", "Acme");
    await mb.settings.update({ orgName: "Acme" });
    await mb.settings.smtpTest("you@example.com");
    await mb.sys.settings();
    await mb.sys.patchSettings({ orgName: "Acme" });
    assert.ok(calls.some((c) => c.url.includes("/sys/settings/config") && c.init.method === "PATCH"));
    assert.ok(calls.some((c) => c.url.includes("/smtp/test")));
  });

  it("maps settings auth failures and mutation lock", async () => {
    for (const status of [401, 403, 503]) {
      const { fetchImpl } = mockFetch(() => jsonResponse(status, envelope(status, {}, "no")));
      const mb = new MantisBase("http://x", { fetch: fetchImpl, authStore: new BaseAuthStore() });
      await assert.rejects(() => (status === 503 ? mb.settings.update({ orgName: "x" }) : mb.settings.get()), (err: unknown) => {
        assert.equal((err as ClientResponseError).status, status);
        return true;
      });
    }
  });
});

describe("sse frames", () => {
  it("parses connected, ping, and change frames", () => {
    const connected = parseSseChunk('event: connected\ndata: {"client_id":"rt_sse_1","topics":["posts"]}');
    assert.equal(connected?.event, "connected");
    assert.equal((connected?.data as { client_id: string }).client_id, "rt_sse_1");
    const ping = parseSseChunk('event: ping\ndata: {"timestamp":1}');
    assert.equal(ping?.event, "ping");
    const change = parseSseChunk('event: change\ndata: {"action":"insert","entity":"posts"}');
    assert.equal((change?.data as { action: string }).action, "insert");
    const taken = takeSseFrames('event: ping\ndata: {"timestamp":1}\n\nevent: change\ndata: {"action":"update"}\n\npartial');
    assert.equal(taken.frames.length, 2);
    assert.equal(taken.rest, "partial");
  });
});

describe("ws messages", () => {
  it("encodes subscribe and channel messages and builds the ws url", () => {
    assert.equal(wsUrl("http://localhost:7070", "tok"), "ws://localhost:7070/api/v1/realtime/ws?token=tok");
    assert.equal(wsUrl("https://example.com"), "wss://example.com/api/v1/realtime/ws");
    const sub = JSON.parse(encodeWs({ type: "subscribe", topics: ["posts", "ch:room"] }));
    assert.deepEqual(sub.topics, ["posts", "ch:room"]);
    const decoded = decodeWs('{"type":"channel.message","topic":"ch:room","data":{"text":"hi"}}') as {
      type: string;
      data: { text: string };
    };
    assert.equal(decoded.type, "channel.message");
    assert.equal(decoded.data.text, "hi");
    assert.equal(decodeWs("not-json"), "not-json");
  });
});
