import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { BaseAuthStore, MantisBase } from "../../src/index.ts";
import { startHarness, type Harness } from "./harness.ts";

describe("integration", { timeout: 180000 }, () => {
  let h: Harness;
  let mb: MantisBase;

  before(async () => {
    h = await startHarness();
    mb = new MantisBase(h.baseUrl, { authStore: new BaseAuthStore() });
  });

  after(async () => {
    mb?.closeRealtime();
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
    mb.closeRealtime();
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
