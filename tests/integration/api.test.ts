import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { BaseAuthStore, MantisBase } from "../../src/index.ts";
import { startHarness, type Harness } from "./harness.ts";

/** Older server releases answer 404 or 405 for routes they do not have. */
function routeMissing(err: unknown): boolean {
  const status = (err as { status?: number }).status;
  return status === 404 || status === 405;
}

describe("integration", { timeout: 180000 }, () => {
  let h: Harness;
  let mb: MantisBase;

  before(async () => {
    h = await startHarness();
    mb = new MantisBase(h.baseUrl, { authStore: new BaseAuthStore() });
  });

  after(async () => {
    await mb?.closeRealtime();
    await h?.stop();
  });

  it("health", async () => {
    const body = await mb.health();
    assert.equal(body.status, "OK");
  });

  it("admin login, schema, crud, query", async () => {
    if (!mb.authStore.token) await mb.admins.login(h.adminEmail, h.adminPassword);
    await mb.schemas.create({
      name: "posts",
      type: "base",
      fields: [
        { name: "title", type: "string", required: true },
        { name: "status", type: "string" },
      ],
      rules: {
        list: { mode: "public", expr: "" },
        get: { mode: "public", expr: "" },
        add: { mode: "auth", expr: "" },
        update: { mode: "auth", expr: "" },
        delete: { mode: "auth", expr: "" },
      },
    });
    const created = await mb.entity("posts").create({ title: "Hello", status: "published" });
    assert.ok(created.id);
    const got = await mb.entity("posts").getOne(String(created.id));
    assert.equal(got.title, "Hello");
    const page = await mb.entity("posts").list({ limit: 10, filter: { status: "published" }, sort: "title" });
    assert.ok(page.items.length >= 1);
    await mb.entity("posts").update(String(created.id), { title: "Updated" });
  });

  it("auth entity lifecycle and 401", async () => {
    if (!mb.authStore.token) await mb.admins.login(h.adminEmail, h.adminPassword);
    await mb.schemas.create({
      name: "users",
      type: "auth",
      fields: [
        { name: "email", type: "string", required: true, unique: true },
        { name: "password", type: "password", required: true },
        { name: "name", type: "string" },
      ],
      rules: {
        list: { mode: "auth", expr: "" },
        get: { mode: "auth", expr: "" },
        add: { mode: "public", expr: "" },
        update: { mode: "auth", expr: "" },
        delete: { mode: "", expr: "" },
      },
    });
    await mb.entity("users").create({ email: "user@example.com", password: "user-pass-1", name: "User" });
    const guest = new MantisBase(h.baseUrl, { authStore: new BaseAuthStore() });
    await guest.auth("users").login("user@example.com", "user-pass-1");
    await guest.auth("users").refresh();
    await guest.auth("users").logout();
    const anon = new MantisBase(h.baseUrl, { authStore: new BaseAuthStore() });
    await assert.rejects(() => anon.schemas.list());
  });

  it("scripting routes, middleware, hooks", async () => {
    const health = await mb.send<{ source: string }>("GET", "/api/v1/custom/health", { raw: true });
    assert.equal(health.source, "script");
    const ping = await mb.send<{ method: string }>("GET", "/api/v1/custom/ping", { raw: true });
    assert.equal(ping.method, "get");
    const echo = await mb.send<{ method: string; body: unknown }>("POST", "/api/v1/custom/echo", {
      raw: true,
      body: { hello: "world" },
    });
    assert.equal(echo.method, "POST");
    const guest = new MantisBase(h.baseUrl, { authStore: new BaseAuthStore() });
    await assert.rejects(() => guest.send("GET", "/api/v1/custom/protected", { raw: true }));
    if (!mb.authStore.token) await mb.admins.login(h.adminEmail, h.adminPassword);
    const prot = await mb.send<{ protected: boolean }>("GET", "/api/v1/custom/protected", { raw: true });
    assert.equal(prot.protected, true);
    await mb.entity("posts").create({ title: "hooked", status: "draft" });
    const hook = await mb.send<{ hook: { action: string } }>("GET", "/api/v1/custom/last-hook", { raw: true });
    assert.equal(hook.hook.action, "create");
  });

  it("files, batch, sse connected", async () => {
    if (!mb.authStore.token) await mb.admins.login(h.adminEmail, h.adminPassword);
    const batch = await mb.entity("posts").batchCreate([{ title: "b1", status: "published" }, { title: "b2", status: "published" }]);
    assert.ok(batch);
    const connected = await new Promise<unknown>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("sse timeout")), 5000);
      mb.entity("posts").subscribe("*", (e) => {
        clearTimeout(t);
        resolve(e);
      });
    });
    assert.ok(connected);
    await mb.closeRealtime();
  });

  it("uploads and downloads a file field", async () => {
    if (!mb.authStore.token) await mb.admins.login(h.adminEmail, h.adminPassword);
    await mb.schemas.create({
      name: "docs",
      type: "base",
      fields: [
        { name: "title", type: "string", required: true },
        { name: "attachment", type: "file" },
      ],
      rules: {
        list: { mode: "public", expr: "" },
        get: { mode: "public", expr: "" },
        add: { mode: "auth", expr: "" },
        update: { mode: "auth", expr: "" },
        delete: { mode: "auth", expr: "" },
      },
    });
    const form = new FormData();
    form.set("title", "Spec");
    form.set("attachment", new Blob(["hello-file"], { type: "text/plain" }), "note.txt");
    const created = await mb.entity("docs").create(form);
    assert.ok(created.id);
    const filename = String(created.attachment || "");
    assert.ok(filename);
    const body = await mb.files.get("docs", filename);
    assert.match(String(body), /hello-file/);
  });

  it("receives SSE insert and update events", async () => {
    if (!mb.authStore.token) await mb.admins.login(h.adminEmail, h.adminPassword);
    const events: Array<{ action?: string }> = [];
    mb.entity("posts").subscribe("*", (e) => events.push(e as { action?: string }));
    await new Promise((r) => setTimeout(r, 300));
    const created = await mb.entity("posts").create({ title: "sse-live", status: "draft" });
    await mb.entity("posts").update(String(created.id), { title: "sse-live-2" });
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && !events.some((e) => e.action === "insert" || e.action === "update")) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(events.some((e) => e.action === "insert" || e.action === "update"));
    await mb.closeRealtime();
  });

  it("subscribes over WebSocket and receives a change", async () => {
    if (!mb.authStore.token) await mb.admins.login(h.adminEmail, h.adminPassword);
    const events: Array<{ type?: string; action?: string }> = [];
    mb.entity("posts").subscribeWs("*", (e) => events.push(e as { type?: string; action?: string }));
    const deadlineConnect = Date.now() + 5000;
    while (Date.now() < deadlineConnect && !events.some((e) => e.type === "connected" || e.type === "subscribed")) {
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(
      events.some((e) => e.type === "connected" || e.type === "subscribed"),
      `ws events: ${JSON.stringify(events)}`,
    );
    await mb.entity("posts").create({ title: "ws-live", status: "draft" });
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && !events.some((e) => e.action === "insert" || e.type === "change")) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(events.some((e) => e.action === "insert" || e.type === "change"));
    await mb.closeRealtime();
  });

  it("creates a custom channel and publishes a message", async () => {
    if (!mb.authStore.token) await mb.admins.login(h.adminEmail, h.adminPassword);
    await mb.realtime.createChannel({ name: "room", publish: "auth", subscribe: "public" });
    const messages: unknown[] = [];
    mb.realtime.subscribe("ch:room", (e) => messages.push(e));
    await new Promise((r) => setTimeout(r, 300));
    await mb.realtime.publish("room", { text: "hello-channel" });
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline && !JSON.stringify(messages).includes("hello-channel")) {
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.match(JSON.stringify(messages), /hello-channel/);
    await mb.closeRealtime();
  });

  it("lists channels as an admin", async (t) => {
    if (!mb.authStore.token) await mb.admins.login(h.adminEmail, h.adminPassword);
    await mb.realtime.createChannel({ name: "listed", publish: "owner", subscribe: "public" });
    try {
      const channels = await mb.realtime.listChannels();
      const listed = channels.find((c) => c.name === "listed");
      assert.equal(listed?.topic, "ch:listed");
      assert.equal(listed?.publish, "owner");
      assert.equal(listed?.subscribers, 0);
    } catch (err) {
      if (!routeMissing(err)) throw err;
      t.skip("channel listing is not available on this server");
    } finally {
      await mb.realtime.deleteChannel("listed");
    }
  });

  it("checks access rule expressions", async (t) => {
    if (!mb.authStore.token) await mb.admins.login(h.adminEmail, h.adminPassword);
    try {
      const good = await mb.schemas.checkRule("@auth.id == @req.body.owner", { fields: [{ name: "owner", type: "string" }] });
      assert.equal(good.valid, true);
      assert.ok(good.catalog.length > 0);
      const bad = await mb.schemas.checkRule("@auth.id ==");
      assert.equal(bad.valid, false);
      assert.ok(bad.diagnostics.some((d) => d.severity === "error"));
    } catch (err) {
      if (!routeMissing(err)) throw err;
      t.skip("rule checks are not available on this server");
    }
  });

  it("filters entity api keys by user as an admin", async (t) => {
    if (!mb.authStore.token) await mb.admins.login(h.adminEmail, h.adminPassword);
    const first = await mb.entity("users").create({ email: "keys-1@example.com", password: "user-pass-1", name: "K1" });
    const second = await mb.entity("users").create({ email: "keys-2@example.com", password: "user-pass-1", name: "K2" });
    const created = (await mb.auth("users").createApiKey({ user_id: first.id, label: "sdk" }).catch(() => null)) as { user_id?: string } | null;
    if (created?.user_id !== first.id) {
      t.skip("admin-managed user keys are not available on this server");
      return;
    }
    await mb.auth("users").createApiKey({ user_id: second.id, label: "sdk" });
    const keys = (await mb.auth("users").listApiKeys({ user_id: String(first.id) })) as Array<{ user_id: string }>;
    assert.deepEqual(keys.map((k) => k.user_id), [first.id]);
    const all = (await mb.auth("users").listApiKeys()) as Array<{ user_id: string }>;
    assert.ok(all.some((k) => k.user_id === second.id));
  });

  it("creates, updates, and deletes an admin", async () => {
    if (!mb.authStore.token) await mb.admins.login(h.adminEmail, h.adminPassword);
    const created = (await mb.admins.create({
      email: "second-admin@example.com",
      password: "sdk-test-password-2",
    })) as { id?: string };
    assert.ok(created.id);
    const listed = (await mb.admins.list()) as unknown;
    assert.ok(listed);
    await mb.admins.update(String(created.id), { email: "second-admin-updated@example.com" });
    const got = (await mb.admins.get(String(created.id))) as { email?: string };
    assert.equal(got.email, "second-admin-updated@example.com");
    await mb.admins.delete(String(created.id));
  });

  it("fetches and updates application settings", async () => {
    if (!mb.authStore.token) await mb.admins.login(h.adminEmail, h.adminPassword);
    const before = await mb.settings.get();
    const original = String(before.orgName || "");
    const updated = await mb.settings.setValue("orgName", "SDK Test Org");
    assert.equal(updated.orgName, "SDK Test Org");
    assert.equal(await mb.settings.getValue("orgName"), "SDK Test Org");
    await mb.settings.setValue("orgName", original);
    const guest = new MantisBase(h.baseUrl, { authStore: new BaseAuthStore() });
    await assert.rejects(() => guest.settings.get());
  });

  it("notes migration entity exists", async () => {
    if (!mb.authStore.token) await mb.admins.login(h.adminEmail, h.adminPassword);
    const schema = await mb.schemas.get("notes");
    assert.ok(schema);
  });
});

describe("scripting disabled", { timeout: 180000 }, () => {
  it("custom routes 404 when scripting is off", async () => {
    const h = await startHarness({ disableScripting: true });
    try {
      const mb = new MantisBase(h.baseUrl, { authStore: new BaseAuthStore() });
      const health = await mb.health();
      assert.equal(health.status, "OK");
      await assert.rejects(() => mb.send("GET", "/api/v1/custom/health", { raw: true }));
    } finally {
      await h.stop();
    }
  });
});
