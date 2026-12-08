import { readFileSync } from "node:fs"
import { expect, test } from "vite-plus/test"
import * as bindings from "./wasm/renk_bg.js"

const module = new WebAssembly.Module(readFileSync(new URL("./wasm/renk_bg.wasm", import.meta.url)))
const { exports } = new WebAssembly.Instance(module, {
  "./renk_bg.js": bindings,
})
bindings.__wbg_set_wasm(exports)
;(exports.__wbindgen_start as () => void)()

test("deep nesting converts in WebAssembly", () => {
  const rust = `fn f() -> u8 {\n    ${"(".repeat(2500)}1${")".repeat(2500)}\n}\n`
  expect(bindings.transpile_to_rust(bindings.convert_rust_to_renk(rust))).toBe(rust)
})
