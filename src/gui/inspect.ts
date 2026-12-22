import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { readFile, stat } from "node:fs/promises"
import { homedir } from "node:os"
import path from "node:path"
import type { PathInfo } from "./contract"

type Result = { code: number; stdout: string; stderr: string }

function git(cwd: string, args: string[], signal?: AbortSignal): Promise<Result> {
  return new Promise((resolve) => {
    execFile(
      "git",
      ["-C", cwd, ...args],
      { timeout: 10_000, maxBuffer: 1024 * 1024, signal },
      (error, stdout, stderr) => {
        const code = error && typeof (error as { code?: unknown }).code === "number" ? (error as { code: number }).code : error ? 1 : 0
        resolve({ code, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") })
      },
    )
  })
}

function expand(value: string): string {
  const trimmed = value.trim()
  if (trimmed === "~") return homedir()
  if (trimmed.startsWith("~/")) return path.join(homedir(), trimmed.slice(2))
  return path.resolve(trimmed)
}

function normalizeRemote(raw: string): string {
  const value = raw.trim()
  if (!value) return ""

  try {
    const url = new URL(value)
    if (url.protocol === "file:") return ""
    return remotePath(url.hostname, url.pathname)
  } catch {
    // A scp-like remote, such as git@github.com:owner/repo.git.
  }

  const scp = value.match(/^([^@/:]+@)?([^/:]+):(.+)$/)
  if (scp) return remotePath(scp[2], scp[3])
  return ""
}

function remotePath(host: string, pathname: string): string {
  const clean = pathname
    .replace(/^\/+/, "")
    .replace(/\.git\/?$/, "")
    .replace(/\/+$/, "")
  if (!host || !clean) return ""
  return `${host.toLowerCase()}/${clean}`
}

function remoteId(remote: string): string {
  if (!remote) return ""
  return createHash("sha1").update(`git-remote:${remote}`).digest("hex")
}

async function readOpencodeFile(commonDir: string): Promise<string> {
  if (!commonDir) return ""
  try {
    const value = (await readFile(path.join(commonDir, "opencode"), "utf8")).trim()
    return /^[\x20-\x7e]+$/.test(value) ? value : ""
  } catch {
    return ""
  }
}

export async function inspectPath(input: { path: string }, signal?: AbortSignal): Promise<PathInfo> {
  const target = expand(input.path)
  const info = {
    path: target,
    exists: false,
    isDirectory: false,
    isGit: false,
    repoRoot: "",
    commonDir: "",
    remote: "",
    normalizedRemote: "",
    rootCommits: [] as string[],
    opencodeFileId: "",
    resolvedId: "",
    source: "none",
    error: "",
  }

  try {
    const entry = await stat(target)
    info.exists = true
    info.isDirectory = entry.isDirectory()
  } catch (cause) {
    info.error = cause instanceof Error ? cause.message : String(cause)
    return info
  }

  if (!info.isDirectory) {
    info.error = "O caminho não é uma pasta."
    return info
  }

  const inside = await git(target, ["rev-parse", "--is-inside-work-tree"], signal)
  if (inside.code !== 0 || inside.stdout.trim() !== "true") {
    info.error = (inside.stderr || "O caminho não está em um repositório git.").trim()
    return info
  }

  info.isGit = true

  const [root, common, remote] = await Promise.all([
    git(target, ["rev-parse", "--show-toplevel"], signal),
    git(target, ["rev-parse", "--git-common-dir"], signal),
    git(target, ["config", "--get", "remote.origin.url"], signal),
  ])

  info.repoRoot = root.code === 0 ? root.stdout.trim() : target
  const commonRaw = common.code === 0 ? common.stdout.trim() : ""
  info.commonDir = commonRaw ? path.resolve(info.repoRoot || target, commonRaw) : ""
  info.remote = remote.code === 0 ? remote.stdout.trim() : ""
  info.normalizedRemote = normalizeRemote(info.remote)

  const roots = await git(target, ["rev-list", "--max-parents=0", "HEAD"], signal)
  if (roots.code === 0) {
    info.rootCommits = roots.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /^[0-9a-f]{40,64}$/.test(line))
  }

  info.opencodeFileId = await readOpencodeFile(info.commonDir)

  if (info.opencodeFileId) {
    info.resolvedId = info.opencodeFileId
    info.source = "opencode"
  } else if (info.normalizedRemote) {
    info.resolvedId = remoteId(info.normalizedRemote)
    info.source = "remote"
  } else if (info.rootCommits[0]) {
    info.resolvedId = info.rootCommits[0]
    info.source = "root"
  }

  if (!info.resolvedId) {
    info.error = "Não foi possível resolver um id para este caminho."
  }

  return info
}

export function homePath(): string {
  return homedir()
}
