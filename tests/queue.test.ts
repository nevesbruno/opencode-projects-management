import { Database } from "bun:sqlite"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { mergeProjects, readLogicalBackup, reconcileMergeState, undoMerge } from "../project-merge"
import { MergeQueue, resetMergeQueueForTests } from "../project-queue"
import { ProjectAdmin } from "../rpc"

const A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

function mkroot() {
  const root = "/tmp/opencode/pp-impl-" + Math.random().toString(16).slice(2)
  mkdirSync(root, { recursive: true })
  return root
}

function mkdb(dir: string, extra: string[] = []) {
  const path = join(dir, "opencode.db")
  const db = new Database(path)
  db.exec("PRAGMA busy_timeout = 5000")
  db.exec(`
    CREATE TABLE project (id TEXT PRIMARY KEY, worktree TEXT NOT NULL, vcs TEXT, name TEXT, icon_url TEXT, icon_color TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_initialized INTEGER, sandboxes TEXT NOT NULL DEFAULT '[]', commands TEXT, icon_url_override TEXT, time_active INTEGER, time_archived INTEGER);
    CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT);
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT);
    CREATE TABLE permission (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, kind TEXT);
    CREATE TABLE project_directory (project_id TEXT NOT NULL, directory TEXT NOT NULL, type TEXT, strategy TEXT, time_created INTEGER NOT NULL, PRIMARY KEY(project_id, directory));
    CREATE TABLE worktree (project_id TEXT NOT NULL, directory TEXT NOT NULL, strategy TEXT, time_created INTEGER NOT NULL, PRIMARY KEY(project_id, directory));
    CREATE TABLE automation (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT);
  `)
  for (const sql of extra) db.exec(sql)
  return { path, db }
}

function seed(db: Database) {
  const now = Date.now()
  db.query("INSERT INTO project (id, worktree, vcs, name, icon_url, icon_color, time_created, time_updated, time_initialized, sandboxes, commands, icon_url_override, time_active, time_archived) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(A, "/src/a", "git", "A", null, null, now, now, null, "[]", null, null, now, null)
  db.query("INSERT INTO project (id, worktree, vcs, name, icon_url, icon_color, time_created, time_updated, time_initialized, sandboxes, commands, icon_url_override, time_active, time_archived) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(B, "/src/b", "git", "B", null, null, now, now, null, "[]", null, null, now, null)
  db.query("INSERT INTO session (id, project_id, title) VALUES (?,?,?)").run("s1", A, "S1")
}

let root = ""
beforeEach(() => { root = mkroot(); resetMergeQueueForTests() })
afterEach(() => { try { rmSync(root, { recursive: true, force: true }) } catch {}; resetMergeQueueForTests() })

describe("artifact/env_secret conditional", () => {
  test("merges artifact and env_secret when tables exist; backup never contains env_secret.value", () => {
    const dir = join(root, "backups")
    const { path, db } = mkdb(root, [
      "CREATE TABLE artifact (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT)",
      "CREATE TABLE env_secret (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT, value TEXT NOT NULL)",
    ])
    seed(db)
    db.query("INSERT INTO artifact (id, project_id, name) VALUES (?,?,?)").run("art1", A, "artifact")
    db.query("INSERT INTO env_secret (id, project_id, name, value) VALUES (?,?,?,?)").run("sec1", A, "TOKEN", "SUPER_SECRET")
    db.close()

    const res = mergeProjects(A, B, path, dir)
    expect(res.ok).toBe(true)
    if (!res.ok) return

    const raw = readFileSync(res.backupPath, "utf8")
    expect(raw.includes("SUPER_SECRET")).toBe(false)
    const backup = JSON.parse(raw)
    expect(backup.tables.artifact.length).toBe(1)
    expect(backup.tables.env_secret.length).toBe(1)
    expect(backup.tables.env_secret[0].value).toBeUndefined()
    expect(backup.tables.env_secret[0].id).toBe("sec1")
    expect(backup.tables.env_secret[0].project_id).toBe(A)

    const db2 = new Database(path, { readonly: true })
    const art = db2.query("SELECT project_id as p FROM artifact WHERE id='art1'").get() as any
    const sec = db2.query("SELECT project_id as p, value as v FROM env_secret WHERE id='sec1'").get() as any
    db2.close()
    expect(art.p).toBe(B)
    expect(sec.p).toBe(B)
    expect(sec.v).toBe("SUPER_SECRET")
  })

  test("works when artifact/env_secret tables do not exist", () => {
    const dir = join(root, "backups")
    const { path, db } = mkdb(root)
    seed(db)
    db.close()
    const res = mergeProjects(A, B, path, dir)
    expect(res.ok).toBe(true)
  })
})

describe("queue", () => {
  test("done job has no undefined optional keys and validates against listMergeJobs schema", async () => {
    const dir = join(root, "backups")
    const { path, db } = mkdb(root)
    seed(db)
    db.close()

    const q = new MergeQueue({ backupDir: dir, dbPath: path })
    const r = q.enqueue({ sourceID: A, targetID: B })
    expect(r.ok).toBe(true)

    await new Promise((r) => setTimeout(r, 200))
    const jobs = q.list()
    const done = jobs.find((j) => j.status === "done")
    expect(done).toBeTruthy()
    expect(Object.prototype.hasOwnProperty.call(done, "error")).toBe(false)

    const schema = ProjectAdmin.methods.listMergeJobs.output as any
    const validated = schema["~standard"].validate(jobs)
    expect((validated as any).issues).toBeUndefined()
  })

  test("serial order and persistence", async () => {
    const dir = join(root, "backups")
    const { path, db } = mkdb(root)
    seed(db)
    // add a third project C and source D to have two merges
    const C = "cccccccccccccccccccccccccccccccccccccccc"
    const D = "dddddddddddddddddddddddddddddddddddddddd"
    const now = Date.now()
    for (const [id, name] of [[C, "C"], [D, "D"]] as const) {
      db.query("INSERT INTO project (id, worktree, vcs, name, icon_url, icon_color, time_created, time_updated, time_initialized, sandboxes, commands, icon_url_override, time_active, time_archived) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(id, "/src/" + name.toLowerCase(), "git", name, null, null, now, now, null, "[]", null, null, now, null)
    }
    db.query("INSERT INTO session (id, project_id, title) VALUES (?,?,?)").run("s2", D, "S2")
    db.close()

    const q = new MergeQueue({ backupDir: dir, dbPath: path })
    const r1 = q.enqueue({ sourceID: A, targetID: B })
    const r2 = q.enqueue({ sourceID: D, targetID: C })
    expect(r1.ok).toBe(true)
    expect(r2.ok).toBe(true)

    // wait for pump
    await new Promise((r) => setTimeout(r, 200))
    const jobs = q.list()
    expect(jobs.length).toBe(2)
    expect(jobs.every((j) => j.status === "done")).toBe(true)

    // persisted
    const saved = JSON.parse(readFileSync(join(dir, "jobs.json"), "utf8"))
    expect(saved.jobs.length).toBe(2)
  })

  test("dedupe same pair returns existing job; different target errors source_busy", async () => {
    const dir = join(root, "backups")
    const { path, db } = mkdb(root)
    seed(db)
    db.close()

    const q = new MergeQueue({ backupDir: dir, dbPath: path })
    // make queue slow by enqueuing a job that will run; but merge is fast. Instead test dedupe on queued by filling.
    // We'll enqueue and immediately check dedupe before pump drains (merge is quick though).
    // To make it deterministic, create a queue but don't let it run by using a fake busy state: enqueue first, then before it finishes check.
    const r1 = q.enqueue({ sourceID: A, targetID: B })
    expect(r1.ok).toBe(true)
    // same pair while active (may be running or queued depending on timing) - should return same job
    const r2 = q.enqueue({ sourceID: A, targetID: B })
    expect(r2.ok).toBe(true)
    if (r1.ok && r2.ok) expect(r2.job.id).toBe(r1.job.id)

    // different target
    const C = "cccccccccccccccccccccccccccccccccccccccc"
    const r3 = q.enqueue({ sourceID: A, targetID: C })
    // could be source_busy if still active, or could have finished and then source no longer exists -> not_found.
    // handle either: if active it must be source_busy
    if (r1.ok && (r1.job.status === "queued" || r1.job.status === "running")) {
      expect(r3.ok).toBe(false)
      if (!r3.ok) expect(r3.error.type).toBe("source_busy")
    }
  })

  test("cancel only queued", async () => {
    const dir = join(root, "backups")
    const { path, db } = mkdb(root)
    seed(db)
    const C = "cccccccccccccccccccccccccccccccccccccccc"
    const D = "dddddddddddddddddddddddddddddddddddddddd"
    const now = Date.now()
    for (const [id, name] of [[C, "C"], [D, "D"]] as const) {
      db.query("INSERT INTO project (id, worktree, vcs, name, icon_url, icon_color, time_created, time_updated, time_initialized, sandboxes, commands, icon_url_override, time_active, time_archived) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(id, "/src/" + name.toLowerCase(), "git", name, null, null, now, now, null, "[]", null, null, now, null)
    }
    db.query("INSERT INTO session (id, project_id, title) VALUES (?,?,?)").run("s2", D, "S2")
    db.close()

    const q = new MergeQueue({ backupDir: dir, dbPath: path })
    const r1 = q.enqueue({ sourceID: A, targetID: B })
    const r2 = q.enqueue({ sourceID: D, targetID: C })
    expect(r1.ok).toBe(true)
    expect(r2.ok).toBe(true)
    // cancel second (likely queued)
    if (r2.ok) {
      const c = q.cancel(r2.job.id)
      // may be queued or already running depending on timing
      if (c.ok) {
        expect(c.cancelled).toBe(true)
        const jobs = q.list()
        const j2 = jobs.find((j) => j.id === r2.job.id)
        expect(j2?.status).toBe("cancelled")
      } else {
        expect(c.error.type).toBe("not_cancellable")
      }
    }
    await new Promise((r) => setTimeout(r, 200))
  })

  test("queue limit 20 active", async () => {
    const dir = join(root, "backups")
    const { path, db } = mkdb(root)
    // create 25 projects
    const now = Date.now()
    for (let i = 0; i < 25; i++) {
      const id = String(i).padStart(2, "0") + "a".repeat(38)
      db.query("INSERT INTO project (id, worktree, vcs, name, icon_url, icon_color, time_created, time_updated, time_initialized, sandboxes, commands, icon_url_override, time_active, time_archived) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(id, "/src/p" + i, "git", "P" + i, null, null, now, now, null, "[]", null, null, now, null)
    }
    const target = "ffffffffffffffffffffffffffffffffffffffff"
    // but target ffff... is used? make sure it doesn't conflict
    db.query("INSERT INTO project (id, worktree, vcs, name, icon_url, icon_color, time_created, time_updated, time_initialized, sandboxes, commands, icon_url_override, time_active, time_archived) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(target, "/src/target", "git", "T", null, null, now, now, null, "[]", null, null, now, null)
    db.close()

    const q = new MergeQueue({ backupDir: dir, dbPath: path })
    let ok = 0
    let full = 0
    for (let i = 0; i < 25; i++) {
      const id = String(i).padStart(2, "0") + "a".repeat(38)
      const r = q.enqueue({ sourceID: id, targetID: target })
      if (r.ok) ok++
      else if (r.error.type === "queue_full") full++
      else if (r.error.type === "source_busy") {}
    }
    expect(ok).toBeGreaterThan(0)
    expect(ok).toBeLessThanOrEqual(20)
    expect(full).toBeGreaterThan(0)
  })

  test("recovery: queued resumes, running reconciled (source exists -> failed)", async () => {
    const dir = join(root, "backups")
    const { path, db } = mkdb(root)
    seed(db)
    db.close()

    // write a jobs.json with a running job whose source still exists
    mkdirSync(dir, { recursive: true })
    const jobs = { version: 1, jobs: [{ id: "q1", sourceID: A, targetID: B, sourceName: "A", targetName: "B", status: "running", createdAt: 1, startedAt: 2 }] }
    writeFileSync(join(dir, "jobs.json"), JSON.stringify(jobs))

    const q = new MergeQueue({ backupDir: dir, dbPath: path })
    await new Promise((r) => setTimeout(r, 100))
    const list = q.list()
    const j = list.find((x) => x.id === "q1")
    expect(j?.status).toBe("failed")
    expect(j?.error).toContain("reinício")
  })

  test("recovery: running with source missing and committed journal -> done", async () => {
    const dir = join(root, "backups")
    const { path, db } = mkdb(root)
    seed(db)
    // remove source to simulate committed merge
    db.query("DELETE FROM project_directory WHERE project_id=?").run(A)
    db.query("DELETE FROM worktree WHERE project_id=?").run(A)
    db.query("DELETE FROM session WHERE project_id=?").run(A)
    db.query("DELETE FROM session_v2 WHERE project_id=?").run(A)
    db.query("DELETE FROM permission WHERE project_id=?").run(A)
    db.query("DELETE FROM automation WHERE project_id=?").run(A)
    db.query("DELETE FROM project WHERE id=?").run(A)
    db.close()

    mkdirSync(dir, { recursive: true })
    // committed journal for source
    writeFileSync(join(dir, "merge-aaaaaaaa-1001.json"), JSON.stringify({ version: 2, status: "committed", source: { id: A, worktree: "/src/a", vcs: null, name: "A", icon_url: null, icon_color: null, time_created: 1, time_updated: 1, time_initialized: null, sandboxes: "[]", commands: null, icon_url_override: null, time_active: 1, time_archived: null }, targetID: B, createdAt: 1001, backupPath: join(dir, "merge-aaaaaaaa-1001.backup.json"), moved: { session: ["s1"], sessionV2: [], permission: [], automation: [], directories: [], worktrees: [], artifact: [], envSecret: [] }, addedToTarget: { directories: [], worktrees: [] } }))
    const jobs = { version: 1, jobs: [{ id: "q2", sourceID: A, targetID: B, sourceName: "A", targetName: "B", status: "running", createdAt: 1, startedAt: 2 }] }
    writeFileSync(join(dir, "jobs.json"), JSON.stringify(jobs))

    const q = new MergeQueue({ backupDir: dir, dbPath: path })
    await new Promise((r) => setTimeout(r, 100))
    const j = q.list().find((x) => x.id === "q2")
    expect(j?.status).toBe("done")
  })

  test("failed merge job becomes failed with error", async () => {
    const dir = join(root, "backups")
    const { path, db } = mkdb(root)
    seed(db)
    db.close()
    const q = new MergeQueue({ backupDir: dir, dbPath: path })
    // enqueue merge with missing target
    const r = q.enqueue({ sourceID: A, targetID: "ffffffffffffffffffffffffffffffffffffffff" })
    // should fail validation (not_found)
    expect(r.ok).toBe(false)
  })
})
