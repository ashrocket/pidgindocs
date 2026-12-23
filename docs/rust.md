# PidginCore in Rust

PidginCore is moving from TypeScript to Rust, one part at a time. The core works at every step.

## How it fits together

- The Rust source is in `server/rust/`. It compiles to one WebAssembly module, which runs inside the same Worker. There is no second service.
- The built module is in `server/src/core/wasm/` and is committed. You do not need Rust to install, test or deploy PidginDocs.
- Each ported TypeScript file keeps its name and exports, and calls Rust. Code that imports it, including the hosted editions, does not change.

## Changing the Rust code

Install [rustup](https://rustup.rs/), then once:

```sh
cargo install wasm-bindgen-cli --version 0.2.130 --locked
```

After each change, run these from `server/` and commit the source and the built module together:

```sh
(cd rust && cargo test)
npm run build:rust
npm run test:conformance
```

CI builds the module again and fails if it differs from the committed one.

## Porting a file

1. Port the logic to a Rust file of the same name.
2. Reduce the TypeScript file to types and calls to `../wasm`.
3. Run the file's existing tests without editing them.
4. Compare the old and new versions on random input before you delete the old one.

For a file that reads or writes storage:

- Use the `worker` crate's D1, R2 and KV types. The TypeScript file passes the binding in.
- Return `js::Failure`, which keeps D1's own error. Callers read its text, such as "UNIQUE constraint failed".
- Never panic on input. A panic stops the WebAssembly module, which every request in that Worker shares.

Never read JSON of any shape, such as an uploaded file or a request body, with `js::from_js`. Its recursion has no limit, so deep nesting runs out of stack and stops the module. Use `js::json_text` and `serde_json`, which refuses deep nesting.

Each call copies its arguments into WebAssembly. Prefer one call with a whole list to one call for each item.

## Order of work

| Step | What moves | State |
| --- | --- | --- |
| 1 | Logic with no storage or network: parsers, validators and renderers | Started: the design check's rules and its CSS, HTML, source file and design system readers; agent form checks (A2UI) |
| 2 | Data stores: messages, documents, artifacts, boards and the library, with the [`worker`](https://github.com/cloudflare/workers-rs) crate for D1, R2 and KV | Started: viewer preferences |
| 3 | Routes and the MCP endpoint | Not started |
| 4 | Durable Objects, queue and cron jobs, then a Rust Worker entry | Not started |

## What stays in JavaScript

- Scripts that run in the reader's browser.
- Features built on an npm package, such as preview images (`satori`) and rendered pages (`@cloudflare/puppeteer`), until a Rust replacement is chosen.
- The TypeScript entry points and `edition-hooks.ts`, for as long as a hosted edition imports them.
