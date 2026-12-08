import { execFileSync } from "node:child_process"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const repoRoot = resolve(import.meta.dirname, "../..")
const out = resolve(import.meta.dirname, "../src/wasm")
const staging = mkdtempSync(join(tmpdir(), "renk-wasm-"))

try {
  execFileSync(
    "wasm-pack",
    [
      "build",
      "crates/renk",
      "--release",
      "--target",
      "bundler",
      "--no-pack",
      "--out-dir",
      staging,
      "--out-name",
      "renk",
    ],
    { cwd: repoRoot, stdio: "inherit" },
  )
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  for (const name of ["renk_bg.js", "renk_bg.wasm"]) {
    copyFileSync(join(staging, name), join(out, name))
  }
  // The bundler target types only renk.js, which nothing imports.
  writeFileSync(
    join(out, "renk_bg.d.ts"),
    readFileSync(join(staging, "renk.d.ts"), "utf8") +
      "export function __wbg_set_wasm(value: unknown): void;\n",
  )
} finally {
  rmSync(staging, { recursive: true, force: true })
}
