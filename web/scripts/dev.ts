import { execFileSync, spawn } from "node:child_process"
import { resolve } from "node:path"
import process from "node:process"

const repoRoot = resolve("..")
const runnerManifest = resolve("../runner/Cargo.toml")
const runnerDeps = resolve("../runner/target/debug/deps")
const backendPath = resolve("../target/debug/renk-web")
const backendAddress = "127.0.0.1:8081"
const backendUrl = `http://${backendAddress}/`
const devPort = 5173
const devHosts = ["localhost", "127.0.0.1", "[::1]"].map((host) => `${host}:${devPort}`).join(",")

const waitForBackend = async (): Promise<void> => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      await fetch(backendUrl)
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
  throw new Error(`renk-web did not start at ${backendUrl}`)
}

const exit = (child: ReturnType<typeof spawn>) =>
  new Promise<number | null>((resolve) => child.once("exit", resolve))

execFileSync("cargo", ["build", "-p", "renk", "--bin", "renk-web"], {
  cwd: repoRoot,
  stdio: "inherit",
})
execFileSync("cargo", ["build", "--manifest-path", runnerManifest], {
  cwd: repoRoot,
  stdio: "inherit",
})

const backend = spawn(backendPath, [], {
  cwd: repoRoot,
  env: {
    ...process.env,
    RENK_WEB_ADDR: backendAddress,
    RENK_WEB_HOSTS: devHosts,
    RENK_WEB_DIST: resolve("dist"),
    RENK_RUN_DEPS: runnerDeps,
  },
  stdio: ["ignore", "inherit", "inherit"],
})

try {
  await Promise.race([
    waitForBackend(),
    exit(backend).then((code) => {
      throw new Error(`renk-web exited with status ${code}`)
    }),
  ])

  const vite = spawn("pnpm", ["exec", "vp", "dev", "--port", String(devPort), "--strictPort"], {
    stdio: "inherit",
  })
  const code = await exit(vite)
  if (code !== 0 && code !== 130) {
    throw new Error(`vite exited with status ${code}`)
  }
} finally {
  backend.kill("SIGTERM")
  await exit(backend)
}
