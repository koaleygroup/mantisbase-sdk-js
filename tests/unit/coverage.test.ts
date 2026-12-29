import assert from "node:assert/strict";
import { test } from "node:test";
import { AsyncAuthStore, LocalAuthStore, MantisBase, tokenExpiresSoon } from "../../src/index.ts";
import { envelope, jsonResponse, mockFetch } from "./helpers.ts";

function okFetch() {
  return mockFetch((url, init) => {
    const method = (init.method || "GET").toUpperCase();
    if (url.includes("/health")) return jsonResponse(200, { status: "OK" });
    if (url.includes("/metrics")) return new Response("ok 1", { status: 200 });
    if (url.includes("/verify-email") && method === "GET") {
      return new Response("<html>ok</html>", { status: 200, headers: { "content-type": "text/html" } });
    }
    if (url.includes("/files/") && method === "GET") return new Response("file-body", { status: 200 });
    if (url.includes("/login") || url.includes("/refresh")) {
      return jsonResponse(200, envelope(200, { token: "tok", user: { id: "1" } }));
    }
    return jsonResponse(200, envelope(200, { ok: true, id: "1", items: [], files: [], orgName: "Old", name: "posts" }));
  });
}

test("auth stores persist and notify", async () => {
  const local = new LocalAuthStore("mb-test-auth");
  local.save("tok", { id: "1" });
  local.clear();
  let saved = "";
  const asyncStore = new AsyncAuthStore({
    save: (raw) => {
      saved = raw;
    },
    initial: JSON.stringify({ token: "async-tok", record: { id: "2" } }),
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(asyncStore.token, "async-tok");
  asyncStore.save("next", { id: "3" });
  asyncStore.clear();
  assert.equal(saved, "");
});

test("tokenExpiresSoon detects near expiry and rejects invalid tokens", () => {
  const payload = Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 5 })).toString("base64url");
  assert.equal(tokenExpiresSoon(`hdr.${payload}.sig`), true);
  assert.equal(tokenExpiresSoon("not-a-jwt"), false);
});

test("remaining public methods succeed", async () => {
  const { fetchImpl } = okFetch();
  const mb = new MantisBase("http://x", { fetch: fetchImpl });
  assert.equal((await mb.health()).status, "OK");
  assert.equal(await mb.metrics(), "ok 1");
  assert.match(mb.fileUrl("posts", "a.png"), /\/files\/posts\/a\.png/);
  await mb.admins.login("a@b.c", "pw");
  await mb.admins.authWithPassword("a@b.c", "pw");
  await mb.admins.refresh();
  await mb.admins.setup({ email: "a@b.c", password: "pw" });
  await mb.admins.get("1");
  await mb.admins.create({ email: "b@c.d", password: "pw" });
  await mb.admins.update("1", { email: "c@d.e" });
  await mb.admins.delete("1");
  await mb.auth("users").verify();
  await mb.auth("users").authWithPassword("a@b.c", "pw");
  await mb.auth("users").confirmVerificationFromLink("tok");
  mb.auth("users").passwordResetUrl("tok");
  await mb.entity("posts").getList(1, 10);
  await mb.entity("posts").getOne("1");
  await mb.entity("posts").create(new FormData());
  await mb.entity("posts").update("1", new FormData());
  await mb.entity("posts").batchUpdate([{ id: "1", title: "u" }]);
  await mb.entity("posts").batchDelete(["1"]);
  await mb.schemas.get("posts");
  await mb.schemas.update("posts", { hasApi: true });
  await mb.schemas.delete("posts");
  await mb.files.getCustom("note.txt");
  await mb.realtime.createChannel({ name: "room" });
  await mb.realtime.publish("room", { text: "hi" });
  await mb.realtime.deleteChannel("room");
  await mb.sys.backups();
  await mb.sys.createBackup();
  await mb.sys.backup("b1");
  await mb.sys.smtpTest({ email: "you@example.com" });
  await mb.sys.checkUpdate();
  await mb.sys.applyUpdate();
  await mb.sys.apiKeys();
  await mb.sys.createApiKey({ name: "k" });
  await mb.sys.deleteApiKey("k1");
  await mb.sys.oauthProviders();
  await mb.sys.createOauthProvider({ name: "google" });
  await mb.sys.patchOauthProvider("p1", { name: "google" });
  await mb.sys.deleteOauthProvider("p1");
  await mb.sys.enableEntityOauth({ entity: "users" });
  await mb.sys.disableEntityOauth({ entity: "users" });
  await mb.admins.logout();
});

test("sse subscribe posts topics after connected", async () => {
  const { fetchImpl, calls } = mockFetch((url, init) => {
    const method = (init.method || "GET").toUpperCase();
    if (url.includes("/realtime") && method === "GET") {
      const stream = new ReadableStream({
        start(controller) {
          const enc = new TextEncoder();
          controller.enqueue(enc.encode('event: connected\ndata: {"client_id":"rt_sse_1"}\n\n'));
          controller.enqueue(enc.encode('event: change\ndata: {"action":"insert","entity":"posts","topic":"posts"}\n\n'));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    return jsonResponse(200, envelope(200, { ok: true }));
  });
  const mb = new MantisBase("http://x", { fetch: fetchImpl });
  const seen: unknown[] = [];
  mb.entity("posts").subscribe("*", (e) => seen.push(e));
  const deadline = Date.now() + 1000;
  while (Date.now() < deadline && !seen.some((e) => (e as { action?: string }).action === "insert")) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.ok(seen.some((e) => (e as { client_id?: string }).client_id === "rt_sse_1"));
  assert.ok(seen.some((e) => (e as { action?: string }).action === "insert"));
  const postDeadline = Date.now() + 500;
  while (Date.now() < postDeadline && !calls.some((c) => c.url.includes("/realtime") && c.init.method === "POST")) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.ok(calls.some((c) => c.url.includes("/realtime") && c.init.method === "POST"));
  mb.entity("posts").unsubscribe();
  mb.realtime.unsubscribe("posts");
  await mb.closeRealtime();
});

test("sse subscribe maps a failed stream", async () => {
  const { fetchImpl } = mockFetch(() => jsonResponse(401, envelope(401, {}, "unauthorized")));
  const mb = new MantisBase("http://x", { fetch: fetchImpl });
  const seen: unknown[] = [];
  mb.subscribe("posts", (e) => seen.push(e));
  const deadline = Date.now() + 500;
  while (Date.now() < deadline && seen.length === 0) {
    await new Promise((r) => setTimeout(r, 20));
  }
  await mb.closeRealtime();
});

test("remaining public methods surface HTTP failures", async () => {
  const { fetchImpl } = mockFetch(() => jsonResponse(401, envelope(401, {}, "unauthorized")));
  const mb = new MantisBase("http://x", { fetch: fetchImpl });
  const calls: Array<() => Promise<unknown>> = [
    () => mb.admins.login("a", "b"),
    () => mb.admins.authWithPassword("a", "b"),
    () => mb.admins.refresh(),
    () => mb.admins.logout(),
    () => mb.admins.setup({}),
    () => mb.admins.list(),
    () => mb.admins.get("1"),
    () => mb.admins.create({}),
    () => mb.admins.update("1", {}),
    () => mb.admins.delete("1"),
    () => mb.auth("users").verify(),
    () => mb.auth("users").methods(),
    () => mb.auth("users").login("a", "b"),
    () => mb.auth("users").authWithPassword("a", "b"),
    () => mb.auth("users").requestOtp("a@b.c"),
    () => mb.auth("users").loginWithOtp("a@b.c", "000000"),
    () => mb.auth("users").requestVerification("a@b.c"),
    () => mb.auth("users").confirmVerification("tok"),
    () => mb.auth("users").confirmVerificationFromLink("tok"),
    () => mb.auth("users").requestPasswordReset("a@b.c"),
    () => mb.auth("users").confirmPasswordReset("tok", "pw"),
    () => mb.auth("users").refresh(),
    () => mb.auth("users").logout(),
    () => mb.auth("users").listApiKeys(),
    () => mb.auth("users").createApiKey({}),
    () => mb.auth("users").deleteApiKey("k1"),
    () => mb.auth("users").oauthProviders(),
    () => mb.auth("users").oauthAccounts(),
    () => mb.auth("users").oauthLink("google"),
    () => mb.auth("users").oauthUnlink("google"),
    () => mb.entity("posts").list(),
    () => mb.entity("posts").getList(1, 10),
    () => mb.entity("posts").getFullList(),
    () => mb.entity("posts").getOne("1"),
    () => mb.entity("posts").create({ title: "t" }),
    () => mb.entity("posts").update("1", { title: "u" }),
    () => mb.entity("posts").delete("1"),
    () => mb.entity("posts").batchCreate([]),
    () => mb.entity("posts").batchUpdate([]),
    () => mb.entity("posts").batchDelete([]),
    () => mb.schemas.list(),
    () => mb.schemas.get("posts"),
    () => mb.schemas.create({ name: "posts" }),
    () => mb.schemas.update("posts", {}),
    () => mb.schemas.delete("posts"),
    () => mb.schemas.checkRule("@auth.id != null"),
    () => mb.realtime.listChannels(),
    () => mb.files.get("posts", "a.png"),
    () => mb.files.patchRules("posts", "a.png", {}),
    () => mb.files.listCustom(),
    () => mb.files.uploadCustom(new FormData()),
    () => mb.files.getCustom("note.txt"),
    () => mb.files.patchCustom("note.txt", {}),
    () => mb.files.deleteCustom("note.txt"),
    () => mb.realtime.createChannel({ name: "room" }),
    () => mb.realtime.publish("room", { text: "hi" }),
    () => mb.realtime.deleteChannel("room"),
    () => mb.settings.get(),
    () => mb.settings.update({ orgName: "x" }),
    () => mb.settings.getValue("orgName"),
    () => mb.settings.setValue("orgName", "x"),
    () => mb.settings.smtpTest("you@example.com"),
    () => mb.sys.backups(),
    () => mb.sys.createBackup(),
    () => mb.sys.backup("b1"),
    () => mb.sys.logs(),
    () => mb.sys.settings(),
    () => mb.sys.patchSettings({}),
    () => mb.sys.smtpTest({ email: "you@example.com" }),
    () => mb.sys.checkUpdate(),
    () => mb.sys.applyUpdate(),
    () => mb.sys.apiKeys(),
    () => mb.sys.createApiKey({}),
    () => mb.sys.deleteApiKey("k1"),
    () => mb.sys.oauthProviders(),
    () => mb.sys.createOauthProvider({}),
    () => mb.sys.patchOauthProvider("p1", {}),
    () => mb.sys.deleteOauthProvider("p1"),
    () => mb.sys.enableEntityOauth({}),
    () => mb.sys.disableEntityOauth({}),
    () => mb.metrics(),
    () => mb.send("GET", "/api/v1/custom/health"),
  ];
  for (const call of calls) {
    await assert.rejects(call, (err: unknown) => (err as { status?: number }).status === 401);
  }
});
