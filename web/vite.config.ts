import { readFile } from "node:fs/promises"
import { resolve } from "node:path"
import { spawn } from "node:child_process"
import { defineConfig, type Plugin, type ViteDevServer } from "vite-plus"
import preact from "@preact/preset-vite"
import tailwindcss from "@tailwindcss/vite"

interface CommandResult {
  status: number | null
  stdout: string
  stderr: string
  timedOut: boolean
  elapsedMs: number
}

const RUN_API_TARGET = "http://127.0.0.1:8081"

const WASMBUILD_ARGS = ["web/scripts/wasmbuild.ts"]

const isExampleRoute = (url?: string) => url?.startsWith("/examples/") ?? false

const exampleRouteFallback = (): Plugin => ({
  name: "example-route-fallback",
  enforce: "pre",
  configureServer: (server) => {
    server.middlewares.use(async (request, response, next) => {
      if (request.method !== "GET" || !isExampleRoute(request.url)) {
        next()
        return
      }

      const html = await readFile(resolve("index.html"), "utf8")
      response.setHeader("Content-Type", "text/html")
      response.end(await server.transformIndexHtml(request.url ?? "/", html))
    })
  },
  configurePreviewServer: (server) => {
    server.middlewares.use(async (request, response, next) => {
      if (request.method !== "GET" || !isExampleRoute(request.url)) {
        next()
        return
      }

      response.setHeader("Content-Type", "text/html")
      response.end(await readFile(resolve("dist/index.html"), "utf8"))
    })
  },
})

const wasmAutoRebuild = (): Plugin => {
  let running: Promise<void> | null = null
  let pending = false

  const rebuild = async (server: ViteDevServer) => {
    if (running) {
      pending = true
      return
    }

    running = (async () => {
      do {
        pending = false
        server.config.logger.info("rebuilding renk wasm...")
        const result = await runCommandWithTimeout("node", WASMBUILD_ARGS, resolve(".."), 120_000)
        if (result.status === 0 && !result.timedOut) {
          server.ws.send({ type: "full-reload" })
          continue
        }
        server.config.logger.error(result.stderr || "wasmbuild failed")
      } while (pending)
    })().finally(() => (running = null))

    await running
  }

  return {
    name: "renk-wasm-auto-rebuild",
    apply: "serve",
    configureServer: (server) => {
      const sourceRoot = resolve("../crates/renk/src")
      server.watcher.add(`${sourceRoot}/**/*.rs`)
      server.watcher.on("change", (path) => {
        if (path.startsWith(sourceRoot) && path.endsWith(".rs")) {
          void rebuild(server)
        }
      })
    },
  }
}

const runCommandWithTimeout = (
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<CommandResult> =>
  new Promise((resolve) => {
    const started = performance.now()
    const child = spawn(command, args, { cwd })
    let stdout = ""
    let stderr = ""
    let timedOut = false
    const timeout = setTimeout(() => {
      timedOut = true
      child.kill("SIGKILL")
    }, timeoutMs)

    child.stdout.on("data", (chunk) => (stdout += chunk))
    child.stderr.on("data", (chunk) => (stderr += chunk))
    child.on("close", (status) => {
      clearTimeout(timeout)
      resolve({
        status,
        stdout,
        stderr,
        timedOut,
        elapsedMs: performance.now() - started,
      })
    })
    child.on("error", (error) => {
      clearTimeout(timeout)
      resolve({
        status: null,
        stdout,
        stderr: String(error),
        timedOut,
        elapsedMs: performance.now() - started,
      })
    })
  })

// https://vite.dev/config/
export default defineConfig({
  appType: "spa",
  server: {
    proxy: {
      "/api": RUN_API_TARGET,
    },
  },
  resolve: { dedupe: ["preact", "preact/hooks", "preact/jsx-runtime"] },
  fmt: { semi: false, proseWrap: "preserve", ignorePatterns: ["dist/**", "src/wasm/**"] },
  lint: {
    ignorePatterns: ["dist/**", "src/wasm/**"],
    options: { typeAware: true, typeCheck: true },
  },
  test: { environment: "node" },
  staged: { "*": "vp check --no-error-on-unmatched-pattern" },
  plugins: [wasmAutoRebuild(), exampleRouteFallback(), preact(), tailwindcss()],
})
