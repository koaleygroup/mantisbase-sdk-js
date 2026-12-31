# JavaScript SDK

The JavaScript SDK calls a running MantisBase server from Node.js or the browser. It includes TypeScript types.

The examples use a server at `http://localhost:7070`, an entity named `posts`, and an auth entity named `users`.

## Install

```bash
npm install mantisbase-sdk
```

You need Node.js 18 or later, or a modern browser.

## Create a client

```js
import { MantisBase } from "mantisbase-sdk";

const mb = new MantisBase("http://localhost:7070");
```

With CommonJS, use `const { MantisBase } = require("mantisbase-sdk/cjs");`.

## Sign in

The client keeps the token and sends it with every request. It refreshes tokens that are about to expire.

```js
await mb.auth("users").login("user@example.com", "secret");

// Sign in as an admin to manage schemas and settings.
await mb.admins.login("admin@example.com", "secret");
```

To use an API key, save it in the auth store:

```js
mb.authStore.save("mb_sk_...");
```

In the browser, the session is kept in `localStorage`. Call `await mb.auth("users").logout()` to end it.

## Work with records

```js
const posts = mb.entity("posts");

const post = await posts.create({ title: "Hello", status: "published" });
const same = await posts.getOne(post.id);
await posts.update(post.id, { title: "Hello again" });
await posts.delete(post.id);
```

## List and filter records

```js
const page = await mb.entity("posts").list({
  limit: 20,
  filter: { status: "published" },
  sort: "-created",
});

for (const post of page.items) console.log(post.title);

if (page.has_more) {
  const next = await mb.entity("posts").list({ limit: 20, after: page.cursor });
}
```

`getFullList()` follows the cursor and returns every matching record.

## Upload files

Pass a `FormData` object to create a record with a file:

```js
const form = new FormData();
form.set("title", "With a photo");
form.set("image", file);

const post = await mb.entity("posts").create(form);
const url = mb.files.url("posts", post.image);
```

## Listen for changes

```js
const stop = mb.entity("posts").subscribe("*", (event) => {
  console.log(event);
});

// Later, to stop listening:
stop();
```

`subscribe()` uses server-sent events. `subscribeWs()` takes the same arguments and uses a WebSocket.

## Handle errors

Failed requests throw a `ClientResponseError`.

```js
import { ClientResponseError } from "mantisbase-sdk";

try {
  await mb.entity("posts").getOne("missing");
} catch (err) {
  if (err instanceof ClientResponseError) console.error(err.status, err.message);
  else throw err;
}
```

## Call custom routes

`send()` returns the response body as it is, which suits routes defined in server scripts.

```js
const result = await mb.send("GET", "/api/v1/custom/health");
```
