import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BaseAuthStore, ClientResponseError, MantisBase } from "../../src/index.ts";
import { envelope, jsonResponse, mockFetch } from "./helpers.ts";

describe("transport", () => {
  it("unwraps envelope data and sends bearer token", async () => {
    const store = new BaseAuthStore();
    store.save("tok123", { id: "u1" });
    const { fetchImpl, calls } = mockFetch((url) => {
      assert.match(url, /\/api\/v1\/entities\/posts/);
      return jsonResponse(200, envelope(200, { items: [], items_count: 0, limit: 50, has_more: false, cursor: null }));
    });
    const mb = new MantisBase("http://localhost:7070", { fetch: fetchImpl, authStore: store });
    const page = await mb.entity("posts").list({ limit: 10, filter: { status: "published" } });
    assert.equal(page.items_count, 0);
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, "Bearer tok123");
    assert.match(calls[0].url, /limit=10/);
    assert.match(calls[0].url, /filter=/);
  });

  it("returns health without envelope unwrap", async () => {
    const { fetchImpl } = mockFetch(() => jsonResponse(200, { status: "OK" }));
    const mb = new MantisBase("http://localhost:7070", { fetch: fetchImpl, authStore: new BaseAuthStore() });
    const h = await mb.health();
    assert.equal(h.status, "OK");
  });

  it("maps HTTP errors to ClientResponseError", async () => {
    const { fetchImpl } = mockFetch(() => jsonResponse(401, envelope(401, {}, "unauthorized")));
    const mb = new MantisBase("http://localhost:7070", { fetch: fetchImpl, authStore: new BaseAuthStore() });
    await assert.rejects(() => mb.auth().verify(), (err: unknown) => {
      assert.ok(err instanceof ClientResponseError);
      assert.equal(err.status, 401);
      return true;
    });
  });

  it("send() keeps raw script JSON", async () => {
    const { fetchImpl } = mockFetch(() => jsonResponse(200, { status: "ok", source: "script" }));
    const mb = new MantisBase("http://localhost:7070", { fetch: fetchImpl, authStore: new BaseAuthStore() });
    const body = await mb.send<{ status: string; source: string }>("GET", "/api/v1/custom/health");
    assert.equal(body.source, "script");
    assert.equal(body.status, "ok");
  });

  it("send() does not unwrap a script body that contains status and data", async () => {
    const { fetchImpl } = mockFetch(() => jsonResponse(200, { status: 200, data: { ok: true }, source: "script" }));
    const mb = new MantisBase("http://localhost:7070", { fetch: fetchImpl, authStore: new BaseAuthStore() });
    const body = await mb.send<{ status: number; data: { ok: boolean }; source: string }>("GET", "/api/v1/custom/echo");
    assert.equal(body.source, "script");
    assert.equal(body.data.ok, true);
    assert.equal(body.status, 200);
  });

  it("typed entity list still unwraps the REST envelope", async () => {
    const { fetchImpl } = mockFetch(() =>
      jsonResponse(200, envelope(200, { items: [{ id: "1" }], items_count: 1, limit: 10, has_more: false, cursor: null })),
    );
    const mb = new MantisBase("http://localhost:7070", { fetch: fetchImpl, authStore: new BaseAuthStore() });
    const page = await mb.entity("posts").list();
    assert.equal(page.items_count, 1);
    assert.equal(page.items[0].id, "1");
  });
});

describe("auth store", () => {
  it("save and clear", () => {
    const s = new BaseAuthStore();
    s.save("abc", { id: "1" });
    assert.equal(s.token, "abc");
    assert.equal(s.isValid, true);
    s.clear();
    assert.equal(s.token, "");
  });
});

function jwtWithExp(exp: number): string {
  const payload = Buffer.from(JSON.stringify({ exp })).toString("base64url");
  return `hdr.${payload}.sig`;
}

describe("auth login", () => {
  it("stores token on login", async () => {
    const store = new BaseAuthStore();
    const { fetchImpl } = mockFetch(() =>
      jsonResponse(200, envelope(200, { token: "jwt", user: { id: "u1", email: "a@b.c" } })),
    );
    const mb = new MantisBase("http://x", { fetch: fetchImpl, authStore: store });
    const data = await mb.auth("users").login("a@b.c", "pw");
    assert.equal(data.token, "jwt");
    assert.equal(store.token, "jwt");
  });

  it("login 401", async () => {
    const { fetchImpl } = mockFetch(() => jsonResponse(401, envelope(401, {}, "bad")));
    const mb = new MantisBase("http://x", { fetch: fetchImpl, authStore: new BaseAuthStore() });
    await assert.rejects(() => mb.auth("users").login("a", "b"));
  });
});

describe("entities", () => {
  it("create update delete and 404", async () => {
    const { fetchImpl, calls } = mockFetch((url, init) => {
      if (init.method === "POST") return jsonResponse(201, envelope(201, { id: "1", title: "t" }));
      if (init.method === "PATCH") return jsonResponse(200, envelope(200, { id: "1", title: "u" }));
      if (init.method === "DELETE" && url.includes("/missing")) return jsonResponse(404, envelope(404, {}, "missing"));
      return jsonResponse(200, envelope(200, {}));
    });
    const mb = new MantisBase("http://x", { fetch: fetchImpl, authStore: new BaseAuthStore() });
    const created = await mb.entity("posts").create({ title: "t" });
    assert.equal(created.id, "1");
    const updated = await mb.entity("posts").update("1", { title: "u" });
    assert.equal(updated.title, "u");
    await mb.entity("posts").delete("1");
    await assert.rejects(() => mb.entity("posts").delete("missing"));
    assert.equal(calls.length, 4);
  });

  it("encodes list query params", async () => {
    const { fetchImpl, calls } = mockFetch(() =>
      jsonResponse(200, envelope(200, { items: [], items_count: 0, limit: 5, has_more: false, cursor: null })),
    );
    const mb = new MantisBase("http://x", { fetch: fetchImpl, authStore: new BaseAuthStore() });
    await mb.entity("posts").list({ limit: 5, after: "abc", sort: "title:desc", fields: "id,title", expand: "author" });
    assert.match(calls[0].url, /after=abc/);
    assert.match(calls[0].url, /sort=title/);
    assert.match(calls[0].url, /expand=author/);
  });

  it("getFullList follows cursor", async () => {
    let n = 0;
    const { fetchImpl } = mockFetch(() => {
      n += 1;
      if (n === 1) {
        return jsonResponse(200, envelope(200, { items: [{ id: "1" }], items_count: 1, limit: 1, has_more: true, cursor: "1" }));
      }
      return jsonResponse(200, envelope(200, { items: [{ id: "2" }], items_count: 1, limit: 1, has_more: false, cursor: null }));
    });
    const mb = new MantisBase("http://x", { fetch: fetchImpl, authStore: new BaseAuthStore() });
    const all = await mb.entity("posts").getFullList({ limit: 1 });
    assert.equal(all.length, 2);
  });

  it("batch 207 still returns data", async () => {
    const { fetchImpl } = mockFetch(() =>
      jsonResponse(207, envelope(207, { ok: 1, failed: 1, items: [] })),
    );
    const mb = new MantisBase("http://x", { fetch: fetchImpl, authStore: new BaseAuthStore() });
    const data = await mb.entity("posts").batchCreate([{ title: "a" }]);
    assert.equal((data as { failed: number }).failed, 1);
  });
});

describe("admins schemas files sys", () => {
  it("covers remaining services", async () => {
    const { fetchImpl } = mockFetch((url) => {
      if (url.includes("/health")) return jsonResponse(200, { status: "OK" });
      if (url.includes("/metrics")) return new Response("# metrics", { status: 200, headers: { "content-type": "text/plain" } });
      return jsonResponse(200, envelope(200, { ok: true }));
    });
    const mb = new MantisBase("http://x", { fetch: fetchImpl, authStore: new BaseAuthStore() });
    await mb.admins.login("a@b.c", "pw");
    await mb.admins.list();
    await mb.schemas.list();
    await mb.schemas.create({ name: "posts" });
    await mb.files.listCustom();
    mb.files.url("posts", "a.png");
    await mb.realtime.createChannel({ name: "room" });
    await mb.sys.settings();
    await mb.sys.logs();
    await mb.metrics();
    await mb.auth("users").methods();
    await mb.auth("users").requestOtp("a@b.c");
    await mb.auth("users").refresh();
    mb.auth("users").oauthAuthorizeUrl("google");
  });
});

describe("auth helpers and auto refresh", () => {
  it("builds oauth and password-reset URLs and confirms email from a link", async () => {
    const { fetchImpl, calls } = mockFetch((url) => {
      if (url.includes("/verify-email?")) return new Response("<html>ok</html>", { status: 200, headers: { "content-type": "text/html" } });
      return jsonResponse(200, envelope(200, { verified: true }));
    });
    const mb = new MantisBase("http://x", { fetch: fetchImpl, authStore: new BaseAuthStore() });
    const oauth = mb.auth("users").oauthAuthorizeUrl("google", "https://app.example/cb");
    assert.match(oauth, /redirect_uri=/);
    assert.match(mb.auth("users").passwordResetUrl("tok"), /password-reset\?token=tok/);
    const html = await mb.auth("users").confirmVerificationFromLink("tok");
    assert.match(String(html), /ok/);
    assert.match(calls[0].url, /token=tok/);
  });

  it("auto-refreshes an expiring user token before the next request", async () => {
    const store = new BaseAuthStore();
    const expiring = jwtWithExp(Math.floor(Date.now() / 1000) + 5);
    store.save(expiring, { id: "u1" });
    const { fetchImpl, calls } = mockFetch((url) => {
      if (url.includes("/auth/users/login")) {
        return jsonResponse(200, envelope(200, { token: expiring, user: { id: "u1" } }));
      }
      if (url.includes("/auth/users/refresh")) {
        return jsonResponse(200, envelope(200, { token: "fresh", user: { id: "u1" } }));
      }
      return jsonResponse(200, envelope(200, { items: [], items_count: 0, limit: 10, has_more: false, cursor: null }));
    });
    const mb = new MantisBase("http://x", { fetch: fetchImpl, authStore: store });
    await mb.auth("users").login("a@b.c", "pw");
    await mb.entity("posts").list();
    assert.equal(store.token, "fresh");
    assert.ok(calls.some((c) => c.url.includes("/auth/users/refresh")));
    const listCall = calls.find((c) => c.url.includes("/entities/posts"));
    assert.equal((listCall?.init.headers as Record<string, string>).Authorization, "Bearer fresh");
  });
});

describe("errors", () => {
  it("403 404 413 415", async () => {
    for (const status of [403, 404, 413, 415]) {
      const { fetchImpl } = mockFetch(() => jsonResponse(status, envelope(status, {}, "no")));
      const mb = new MantisBase("http://x", { fetch: fetchImpl, authStore: new BaseAuthStore() });
      await assert.rejects(() => mb.entity("posts").getOne("x"), (err: unknown) => {
        assert.equal((err as ClientResponseError).status, status);
        return true;
      });
    }
  });
});
