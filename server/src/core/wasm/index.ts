// PidginCore's Rust library. The source is in server/rust; `npm run build:rust` writes the other
// files in this directory. Import Rust functions from here, never from ./pidgincore.
import { initSync } from "./pidgincore";
import wasm from "./pidgincore_bg.wasm";

initSync({ module: wasm });

export * from "./pidgincore";
