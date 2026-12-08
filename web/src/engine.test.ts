import { readdirSync, readFileSync } from "node:fs"
import { expect, test } from "vite-plus/test"
import { createEngine, EngineMessage, EngineRequest } from "./engine.ts"

const fakeWorker = () => {
  const requests: EngineRequest[] = []
  let listener: (event: { data: EngineMessage }) => void = () => {}
  return {
    requests,
    reply: (data: EngineMessage) => listener({ data }),
    postMessage: (request: EngineRequest) => requests.push(request),
    addEventListener: (_type: "message", next: (event: { data: EngineMessage }) => void) =>
      (listener = next),
  }
}

test("each call posts one request and resolves with its own reply", async () => {
  const worker = fakeWorker()
  const engine = createEngine(worker)
  const first = engine.call("transpile_to_rust", "a")
  const second = engine.call("format_renk", "b")
  expect(worker.requests.map(({ fn }) => fn)).toEqual(["transpile_to_rust", "format_renk"])
  worker.reply({ id: 1, value: "B" })
  worker.reply({ id: 0, value: "A" })
  expect([await first, await second]).toEqual(["A", "B"])
})

test("a worker error rejects only that call", async () => {
  const worker = fakeWorker()
  const engine = createEngine(worker)
  const bad = engine.call("transpile_to_rust", "x")
  const good = engine.call("transpile_to_rust", "y")
  worker.reply({ id: 0, error: "line 3: unexpected token" })
  worker.reply({ id: 1, value: "ok" })
  await expect(bad).rejects.toThrow("line 3")
  expect(await good).toBe("ok")
})

test("ready follows the worker and a failed load rejects it", async () => {
  const loaded = fakeWorker()
  const ok = createEngine(loaded)
  loaded.reply({ ready: true })
  await ok.ready

  const broken = fakeWorker()
  const engine = createEngine(broken)
  broken.reply({ failed: "no wasm" })
  await expect(engine.ready).rejects.toThrow("no wasm")
})

test("only the worker imports the wasm bindings", () => {
  const importers: string[] = []
  for (const name of readdirSync(import.meta.dirname)) {
    if (!/\.tsx?$/.test(name) || name.endsWith(".test.ts")) continue
    const text = readFileSync(new URL(name, import.meta.url), "utf8")
    if (/from\s+"\.\/wasm\//.test(text)) importers.push(name)
  }
  expect(importers).toEqual(["wasm.worker.ts"])
})
