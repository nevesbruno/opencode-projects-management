import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { Database } from "bun:sqlite"
import { backupDirectory, mergeProjects, reconcileMergeState } from "./project-merge"
import { databasePath, mapProject, type ProjectRecord } from "./project-archive"

export type MergeJobStatus = "queued" | "running" | "done" | "failed" | "cancelled"

export interface MergeJob {
  id: string
  sourceID: string
  targetID: string
  sourceName: string
  targetName: string
  status: MergeJobStatus
  createdAt: number
  startedAt?: number
  finishedAt?: number
  moved?: {
    sessions: number
    sessionsV2: number
    permissions: number
    directories: number
    worktrees: number
    automations: number
    artifacts?: number
    envSecrets?: number
  }
  backupPath?: string
  error?: string
}

type QueueState = {
  jobs: MergeJob[]
}

const ACTIVE_LIMIT = 20
const HISTORY_LIMIT = 50
const VALID_ID = /^(global|[0-9a-f]{40})$/

function ensureDir(dir: string) {
  mkdirSync(dir, { recursive: true })
  try { chmodSync(dir, 0o700) } catch {}
}

function chmod600(path: string) {
  try { chmodSync(path, 0o600) } catch {}
}

function atomicWrite(path: string, content: string) {
  const dir = dirname(path)
  ensureDir(dir)
  const temp = path + ".tmp"
  try {
    writeFileSync(temp, content)
    const fd = openSync(temp, "r")
    try { fsyncSync(fd) } finally { closeSync(fd) }
    renameSync(temp, path)
    chmod600(path)
  } catch (cause) {
    try { unlinkSync(temp) } catch {}
    throw cause
  }
}

function jobsPath(dir: string) {
  return join(dir, "jobs.json")
}

function loadJobs(dir: string): MergeJob[] {
  const path = jobsPath(dir)
  if (!existsSync(path)) return []
  try {
    const raw = readFileSync(path, "utf8")
    const data = JSON.parse(raw) as QueueState | MergeJob[]
    const jobs = Array.isArray(data) ? data : (data && Array.isArray((data as any).jobs) ? (data as any).jobs : [])
    return (jobs as MergeJob[]).filter((j: any) => j && typeof j.id === "string") as MergeJob[]
  } catch {
    return []
  }
}

function saveJobs(dir: string, jobs: MergeJob[]) {
  atomicWrite(jobsPath(dir), JSON.stringify({ version: 1, jobs }))
}

function nameOf(row: { name: string | null; worktree: string }): string {
  if (row.name && row.name.trim()) return row.name.trim()
  const clean = (row.worktree || "").replace(/\/+$/, "")
  return clean.split("/").pop() || clean || row.worktree || row.name || ""
}

function readProject(dbPath: string, id: string): ProjectRecord | null {
  if (!existsSync(dbPath)) return null
  let db: Database | undefined
  try {
    db = new Database(dbPath, { readonly: true })
    db.exec("PRAGMA busy_timeout = 5000")
    return db.query<ProjectRecord>("SELECT id, worktree, vcs, name, icon_url, icon_color, time_created, time_updated, time_initialized, sandboxes, commands, icon_url_override, time_active, time_archived FROM project WHERE id = ?").get(id) ?? null
  } catch {
    return null
  } finally {
    db?.close()
  }
}

function hasProject(dbPath: string, id: string) {
  return !!readProject(dbPath, id)
}

function journalCommittedForSource(backupDir: string, sourceID: string) {
  if (!existsSync(backupDir)) return false
  try {
    for (const name of require("node:fs").readdirSync(backupDir) as string[]) {
      if (!/^merge-[0-9a-f]{8}-[0-9]+\.json$/.test(name)) continue
      const raw = readFileSync(join(backupDir, name), "utf8")
      const j = JSON.parse(raw)
      if (!j || j.source?.id !== sourceID) continue
      const status = j.version === 2 ? j.status : "committed"
      if (status === "committed" && j.undone !== true) return true
    }
  } catch {}
  return false
}

function activeJobs(jobs: MergeJob[]) {
  return jobs.filter((j) => j.status === "queued" || j.status === "running")
}

function trimJobs(jobs: MergeJob[]) {
  const active = jobs.filter((j) => j.status === "queued" || j.status === "running")
  const done = jobs.filter((j) => j.status !== "queued" && j.status !== "running").sort((a, b) => (b.finishedAt || b.createdAt) - (a.finishedAt || a.createdAt))
  return [...active, ...done.slice(0, HISTORY_LIMIT)]
}

export class MergeQueue {
  private jobs: MergeJob[] = []
  private dir: string
  private dbPath: string
  private timer: any = null
  private pumping = false

  constructor(opts?: { backupDir?: string; dbPath?: string }) {
    this.dir = opts?.backupDir ?? backupDirectory()
    this.dbPath = opts?.dbPath ?? databasePath()
    ensureDir(this.dir)
    this.jobs = loadJobs(this.dir)
    this.recover()
    this.persist()
    this.pumpSoon()
  }

  private persist() {
    saveJobs(this.dir, trimJobs(this.jobs))
  }

  private recover() {
    // reconcile merge state (prepared journals)
    try { reconcileMergeState(this.dbPath, this.dir) } catch {}
    let changed = false
    for (const job of this.jobs) {
      if (job.status === "running") {
        const sourceExists = hasProject(this.dbPath, job.sourceID)
        if (sourceExists) {
          job.status = "failed"
          job.error = "interrompida por reinício"
          job.finishedAt = Date.now()
          changed = true
        } else {
          // source missing: if journal committed -> done, else failed
          const committed = journalCommittedForSource(this.dir, job.sourceID)
          if (committed) {
            job.status = "done"
            job.finishedAt = job.finishedAt || Date.now()
            changed = true
          } else {
            job.status = "failed"
            job.error = "interrompida por reinício"
            job.finishedAt = Date.now()
            changed = true
          }
        }
      }
      // queued stays queued
    }
    this.jobs = trimJobs(this.jobs)
    if (changed) this.persist()
  }

  list(): MergeJob[] {
    return trimJobs(this.jobs).sort((a, b) => {
      const aa = (a.createdAt || 0)
      const bb = (b.createdAt || 0)
      return bb - aa
    })
  }

  enqueue(input: { sourceID: string; targetID: string }): { ok: true; job: MergeJob } | { ok: false; error: { type: string; message: string; [k: string]: any } } {
    const sourceID = String(input.sourceID || "")
    const targetID = String(input.targetID || "")
    if (!VALID_ID.test(sourceID)) return { ok: false, error: { type: "invalid_id", message: "ID de origem inválido.", projectID: sourceID } }
    if (!VALID_ID.test(targetID)) return { ok: false, error: { type: "invalid_id", message: "ID de destino inválido.", projectID: targetID } }
    if (sourceID === targetID) return { ok: false, error: { type: "same_project", message: "A origem e o destino são o mesmo projeto.", sourceID, targetID } }

    // dedupe
    const existing = this.jobs.find((j) => (j.status === "queued" || j.status === "running") && j.sourceID === sourceID)
    if (existing) {
      if (existing.targetID === targetID) return { ok: true, job: existing }
      return { ok: false, error: { type: "source_busy", message: "Já existe uma fusão ativa para esta origem.", sourceID } }
    }

    const active = activeJobs(this.jobs)
    if (active.length >= ACTIVE_LIMIT) {
      return { ok: false, error: { type: "queue_full", message: "A fila de fusões está cheia." } }
    }

    const source = readProject(this.dbPath, sourceID)
    if (!source) return { ok: false, error: { type: "not_found", message: "Projeto de origem não encontrado.", projectID: sourceID } }
    const target = readProject(this.dbPath, targetID)
    if (!target) return { ok: false, error: { type: "not_found", message: "Projeto de destino não encontrado.", projectID: targetID } }

    const job: MergeJob = {
      id: `q-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`,
      sourceID,
      targetID,
      sourceName: nameOf(source),
      targetName: nameOf(target),
      status: "queued",
      createdAt: Date.now(),
    }
    this.jobs.push(job)
    this.jobs = trimJobs(this.jobs)
    this.persist()
    this.pumpSoon()
    return { ok: true, job }
  }

  cancel(id: string): { ok: true; cancelled: true } | { ok: false; error: { type: string; message: string; id?: string } } {
    const job = this.jobs.find((j) => j.id === id)
    if (!job) return { ok: false, error: { type: "not_found", message: "Job não encontrado.", id } }
    if (job.status !== "queued") return { ok: false, error: { type: "not_cancellable", message: "Só é possível cancelar um job na fila." } }
    job.status = "cancelled"
    job.finishedAt = Date.now()
    this.persist()
    return { ok: true, cancelled: true }
  }

  private pumpSoon() {
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      void this.pump()
    }, 0)
  }

  private async pump() {
    if (this.pumping) return
    this.pumping = true
    try {
      while (true) {
        const next = this.jobs.find((j) => j.status === "queued")
        if (!next) break
        next.status = "running"
        next.startedAt = Date.now()
        delete next.error
        delete next.moved
        delete next.backupPath
        delete next.finishedAt
        this.persist()
        try {
          const result = mergeProjects(next.sourceID, next.targetID, this.dbPath, this.dir)
          if (result.ok) {
            next.status = "done"
            next.moved = result.moved
            next.backupPath = result.backupPath
            next.finishedAt = Date.now()
            delete next.error
          } else {
            next.status = "failed"
            next.error = result.error.message
            next.finishedAt = Date.now()
          }
        } catch (cause) {
          next.status = "failed"
          next.error = cause instanceof Error ? cause.message : String(cause)
          next.finishedAt = Date.now()
        }
        this.persist()
      }
    } finally {
      this.pumping = false
      if (this.jobs.some((j) => j.status === "queued")) this.pumpSoon()
    }
  }
}

let singleton: MergeQueue | undefined

export function getMergeQueue(opts?: { backupDir?: string; dbPath?: string }) {
  if (!singleton) singleton = new MergeQueue(opts)
  return singleton
}

export function resetMergeQueueForTests() {
  singleton = undefined
}
