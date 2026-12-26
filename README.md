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

const page = await mb.entity("posts").list({
  limit: 20,
  filter: { status: "published" },
  expand: "author",
});

mb.entity("posts").subscribe("*", (e) => {
  console.log(e);
});

// Custom JS routes often return raw JSON (no envelope)
const script = await mb.send("GET", "/api/v1/custom/health", { raw: true });
```

CommonJS: `const { MantisBase } = require("mantisbase-sdk/cjs")`.

Default origin is `http://localhost:7070`. The auth store keeps the JWT and sends `Authorization: Bearer`.

## Tests

```bash
npm install
npm run test:unit
npm run test:integration   # downloads a MantisBase GitHub Release into a temp dir
```

`MB_TEST_VERSION` pins the server tag (default `v0.4.10`). Integration needs network access.

## License

MIT
