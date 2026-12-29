# MantisBase JavaScript SDK

Official JavaScript/TypeScript HTTP SDK for [MantisBase](https://github.com/allankoechke/mantisbase).

This package talks to a running server over `/api/v1/`. It is not the Node in-process binding.

## Install

```bash
npm install mantisbase-sdk
```

Node 18+ (native `fetch`). Browsers use `fetch`, `EventSource`, and `WebSocket`.

## Usage

```js
import { MantisBase } from "mantisbase-sdk";

const mb = new MantisBase("http://localhost:7070");

await mb.admins.login("admin@example.com", "secret");
await mb.auth("users").login("user@example.com", "secret");
await mb.auth("users").refresh();

const page = await mb.entity("posts").list({
  limit: 20,
  filter: { status: "published" },
  expand: "author",
});

const form = new FormData();
form.set("title", "Hello");
form.set("image", file);
await mb.entity("posts").create(form);

mb.entity("posts").subscribe("*", (e) => console.log(e));
mb.entity("posts").subscribeWs("*", (e) => console.log(e));

await mb.realtime.createChannel({ name: "room", subscribe: "public" });
mb.realtime.subscribe("ch:room", (e) => console.log(e));
await mb.realtime.publish("room", { text: "hello" });

// Admin only
const channels = await mb.realtime.listChannels();
const check = await mb.schemas.checkRule("@auth.id == @req.body.owner");
const keys = await mb.auth("users").listApiKeys({ user_id: "USER_ID" });

const settings = await mb.settings.get();
await mb.settings.setValue("orgName", settings.orgName);

// Custom JS routes often return raw JSON (no envelope)
const script = await mb.send("GET", "/api/v1/custom/health");
```

CommonJS: `const { MantisBase } = require("mantisbase-sdk/cjs")`.

Default origin is `http://localhost:7070`. The auth store keeps the JWT and sends `Authorization: Bearer`. Expiring tokens refresh automatically.

## Docs

```bash
npm run docs
```

TypeDoc writes the API reference to `docs/`.

## Tests

```bash
npm install
npm run test:unit
npm run test:integration   # downloads a MantisBase GitHub Release into a temp dir
```

`MB_TEST_VERSION` pins the server tag (default `v0.5.0-alpha.2`). `MB_TEST_BIN` can point at a local binary. Integration needs network access.

Unit tests mock `fetch` and cover each public method with a success case and a main HTTP failure. Integration tests need a running server from a GitHub Release or `MB_TEST_BIN`.

## License

MIT
