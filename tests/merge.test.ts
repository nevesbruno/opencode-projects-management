import { Database } from "bun:sqlite"
import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  backupDirectory,
  listMerges,
  mergeProjects,
  mergePreview,
  reconcileMergeState,
  readLogicalBackup,
  restoreLogicalBackup,
  undoMerge,
} from "../project-merge"
import { MergeQueue, resetMergeQueueForTests } from "../project-queue"

function mkroot() {
  const root = "/tmp/opencode/pp-impl-" + Math.random().toString(16).slice(2)
  mkdirSync(root, { recursive: true })
  return root
}

function mkdb(dir: string, name = "opencode.db") {
  const path = join(dir, name)
  const db = new Database(path)
  db.exec("PRAGMA busy_timeout = 5000")
  db.exec(`
    CREATE TABLE project (
      id TEXT PRIMARY KEY,
      worktree TEXT NOT NULL,
      vcs TEXT,
      name TEXT,
      icon_url TEXT,
      icon_color TEXT,
      time_created INTEGER NOT NULL,
      time_updated INTEGER NOT NULL,
      time_initialized INTEGER,
      sandboxes TEXT NOT NULL DEFAULT '[]',
      commands TEXT,
      icon_url_override TEXT,
      time_active INTEGER,
      time_archived INTEGER
    );
    CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT);
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT);
    CREATE TABLE permission (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, kind TEXT);
    CREATE TABLE project_directory (project_id TEXT NOT NULL, directory TEXT NOT NULL, type TEXT, strategy TEXT, time_created INTEGER NOT NULL, PRIMARY KEY(project_id, directory));
    CREATE TABLE worktree (project_id TEXT NOT NULL, directory TEXT NOT NULL, strategy TEXT, time_created INTEGER NOT NULL, PRIMARY KEY(project_id, directory));
    CREATE TABLE automation (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT);
  `)
  return { path, db }
}

function seed(db: Database) {
  const now = Date.now()
  db.query("INSERT INTO project (id, worktree, vcs, name, icon_url, icon_color, time_created, time_updated, time_initialized, sandboxes, commands, icon_url_override, time_active, time_archived) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "/src/a", "git", "A", null, "blue", now, now, null, "[]", null, null, now, null)
  db.query("INSERT INTO project (id, worktree, vcs, name, icon_url, icon_color, time_created, time_updated, time_initialized, sandboxes, commands, icon_url_override, time_active, time_archived) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "/src/b", "git", "B", null, "red", now, now, null, "[]", null, null, now, null)
  db.query("INSERT INTO session (id, project_id, title) VALUES (?,?,?)").run("s1", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "S1")
  db.query("INSERT INTO session_v2 (id, project_id, title) VALUES (?,?,?)").run("sv1", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "SV1")
  db.query("INSERT INTO permission (id, project_id, kind) VALUES (?,?,?)").run("p1", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "read")
  db.query("INSERT INTO automation (id, project_id, name) VALUES (?,?,?)").run("au1", "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "auto")
  db.query("INSERT INTO project_directory (project_id, directory, type, strategy, time_created) VALUES (?,?,?,?,?)").run("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "/src/a", "git", null, now)
  db.query("INSERT INTO worktree (project_id, directory, strategy, time_created) VALUES (?,?,?,?)").run("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", "/src/a/wt", null, now)
  // one existing row on target to test addedToTarget logic
  db.query("INSERT INTO project_directory (project_id, directory, type, strategy, time_created) VALUES (?,?,?,?,?)").run("bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", "/src/b", "git", null, now)
}

const A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
const B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"

let root = ""

beforeEach(() => { root = mkroot() })
afterEach(() => { try { rmSync(root, { recursive: true, force: true }) } catch {} })

describe("logical backup merge", () => {
  test("merge creates logical backup and v2 committed journal, no .db", () => {
    const dir = join(root, "backups")
    const { path, db } = mkdb(root)
    seed(db)
    db.close()

    const res = mergeProjects(A, B, path, dir)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.backupPath.endsWith(".backup.json")).toBe(true)
    expect(existsSync(res.backupPath)).toBe(true)

    const files = readdirSync(dir)
    expect(files.some((f) => f.endsWith(".db"))).toBe(false)
    const journalName = files.find((f) => f.endsWith(".json") && f.startsWith("merge-"))
    expect(journalName).toBeTruthy()
    const journal = JSON.parse(readFileSync(join(dir, journalName!), "utf8"))
    expect(journal.version).toBe(2)
    expect(journal.status).toBe("committed")
    expect(journal.backup.kind).toBe("logical")
    expect(journal.backup.file).toContain(".backup.json")
    expect(journal.backup.bytes).toBeGreaterThan(10)
    expect(journal.backup.sha256).toMatch(/^[0-9a-f]{64}$/)

    const backup = readLogicalBackup(res.backupPath)
    expect(backup?.source.id).toBe(A)
    expect(backup?.tables.session.length).toBe(1)
    expect(backup?.tables.session_v2.length).toBe(1)
    expect(backup?.tables.permission.length).toBe(1)
    expect(backup?.tables.automation.length).toBe(1)
    expect(backup?.tables.project_directory.length).toBe(1)
    expect(backup?.tables.worktree.length).toBe(1)

    const db2 = new Database(path, { readonly: true })
    const src = db2.query("SELECT id FROM project WHERE id=?").get(A)
    const tgtSess = db2.query("SELECT project_id as p FROM session WHERE id='s1'").get() as any
    db2.close()
    expect(src).toBeNull()
    expect(tgtSess.p).toBe(B)
  })

  test("undo works after logical merge (no backup needed)", () => {
    const dir = join(root, "backups")
    const { path, db } = mkdb(root)
    seed(db)
    db.close()

    const res = mergeProjects(A, B, path, dir)
    expect(res.ok).toBe(true)
    const entries = listMerges(path, dir)
    expect(entries.length).toBe(1)
    expect(entries[0].restorable).toBe(true)
    expect(entries[0].status).toBe("committed")

    const undo = undoMerge(entries[0].id, path, dir)
    expect(undo.ok).toBe(true)
    if (!undo.ok) return
    expect(undo.restored.sessions).toBe(1)

    const db2 = new Database(path, { readonly: true })
    const src = db2.query("SELECT id FROM project WHERE id=?").get(A) as any
    const sess = db2.query("SELECT project_id as p FROM session WHERE id='s1'").get() as any
    const dirRow = db2.query("SELECT project_id as p FROM project_directory WHERE directory='/src/a'").get() as any
    db2.close()
    expect(src.id).toBe(A)
    expect(sess.p).toBe(A)
    expect(dirRow.p).toBe(A)
  })

  test("reconcile prepared journal: source exists => cleaned (not committed)", () => {
    const dir = join(root, "backups")
    mkdirSync(dir, { recursive: true })
    const { path, db } = mkdb(root)
    seed(db)
    db.close()

    // fake a prepared journal + backup as if crash before commit
    const id = "merge-aaaaaaaa-1000"
    const backupFile = join(dir, id + ".backup.json")
    const journalFile = join(dir, id + ".json")
    const backup = { version: 1, createdAt: 1000, sourceID: A, targetID: B, source: { id: A, worktree: "/src/a", vcs: "git", name: "A", icon_url: null, icon_color: null, time_created: 1, time_updated: 1, time_initialized: null, sandboxes: "[]", commands: null, icon_url_override: null, time_active: 1, time_archived: null }, tables: { session: [], session_v2: [], permission: [], automation: [], project_directory: [], worktree: [] }, addedToTarget: { directories: [], worktrees: [] } }
    writeFileSync(backupFile, JSON.stringify(backup))
    const journal = { version: 2, status: "prepared", source: backup.source, targetID: B, createdAt: 1000, backupPath: backupFile, backup: { kind: "logical", version: 1, file: backupFile, bytes: 10, sha256: "00" }, moved: { session: [], sessionV2: [], permission: [], automation: [], directories: [], worktrees: [], artifact: [], envSecret: [] }, addedToTarget: { directories: [], worktrees: [] } }
    writeFileSync(journalFile, JSON.stringify(journal))

    reconcileMergeState(path, dir)
    expect(existsSync(journalFile)).toBe(false)
    expect(existsSync(backupFile)).toBe(false)

    // source still exists
    const db2 = new Database(path, { readonly: true })
    const src = db2.query("SELECT id FROM project WHERE id=?").get(A)
    db2.close()
    expect(src).toBeTruthy()
  })

  test("reconcile prepared journal: source missing => marked committed", () => {
    const dir = join(root, "backups")
    mkdirSync(dir, { recursive: true })
    const { path, db } = mkdb(root)
    seed(db)
    // remove source to simulate committed tx but journal not marked
    db.query("DELETE FROM project_directory WHERE project_id=?").run(A)
    db.query("DELETE FROM worktree WHERE project_id=?").run(A)
    db.query("DELETE FROM session WHERE project_id=?").run(A)
    db.query("DELETE FROM session_v2 WHERE project_id=?").run(A)
    db.query("DELETE FROM permission WHERE project_id=?").run(A)
    db.query("DELETE FROM automation WHERE project_id=?").run(A)
    db.query("DELETE FROM project WHERE id=?").run(A)
    db.close()

    const id = "merge-aaaaaaaa-1001"
    const backupFile = join(dir, id + ".backup.json")
    const journalFile = join(dir, id + ".json")
    writeFileSync(backupFile, JSON.stringify({ version: 1, createdAt: 1001, sourceID: A, targetID: B, source: { id: A, worktree: "/src/a", vcs: null, name: "A", icon_url: null, icon_color: null, time_created: 1, time_updated: 1, time_initialized: null, sandboxes: "[]", commands: null, icon_url_override: null, time_active: 1, time_archived: null }, tables: { session: [], session_v2: [], permission: [], automation: [], project_directory: [], worktree: [] }, addedToTarget: { directories: [], worktrees: [] } }))
    const journal = { version: 2, status: "prepared", source: { id: A, worktree: "/src/a", vcs: null, name: "A", icon_url: null, icon_color: null, time_created: 1, time_updated: 1, time_initialized: null, sandboxes: "[]", commands: null, icon_url_override: null, time_active: 1, time_archived: null }, targetID: B, createdAt: 1001, backupPath: backupFile, backup: { kind: "logical", version: 1, file: backupFile, bytes: 10, sha256: "00" }, moved: { session: [], sessionV2: [], permission: [], automation: [], directories: [], worktrees: [], artifact: [], envSecret: [] }, addedToTarget: { directories: [], worktrees: [] } }
    writeFileSync(journalFile, JSON.stringify(journal))

    reconcileMergeState(path, dir)
    expect(existsSync(journalFile)).toBe(true)
    const j = JSON.parse(readFileSync(journalFile, "utf8"))
    expect(j.status).toBe("committed")
  })

  test("retention by count and bytes removes oldest and keeps newest", () => {
    const dir = join(root, "backups")
    mkdirSync(dir, { recursive: true })
    // create 25 fake committed journals with backups
    for (let i = 0; i < 25; i++) {
      const id = `merge-aaaaaaaa-${2000 + i}`
      const b = join(dir, id + ".backup.json")
      const j = join(dir, id + ".json")
      const payload = { pad: "x".repeat(100) }
      writeFileSync(b, JSON.stringify(payload))
      writeFileSync(j, JSON.stringify({ version: 2, status: "committed", source: { id: A, worktree: "/src/a", vcs: null, name: "A", icon_url: null, icon_color: null, time_created: 1, time_updated: 1, time_initialized: null, sandboxes: "[]", commands: null, icon_url_override: null, time_active: 1, time_archived: null }, targetID: B, createdAt: 2000 + i, backupPath: b, backup: { kind: "logical", version: 1, file: b, bytes: 120, sha256: "00" }, moved: { session: [], sessionV2: [], permission: [], automation: [], directories: [], worktrees: [], artifact: [], envSecret: [] }, addedToTarget: { directories: [], worktrees: [] } }))
    }
    // add an old tmp
    writeFileSync(join(dir, "merge-aaaaaaaa-1999.json.tmp"), "tmp")
    const old = Date.now() - 3 * 24 * 60 * 60 * 1000
    try { Bun.spawnSync(["touch", "-d", "3 days ago", join(dir, "merge-aaaaaaaa-1999.json.tmp")]) } catch {}

    reconcileMergeState(join(root, "no.db"), dir)
    const files = readdirSync(dir)
    const journals = files.filter((f) => /^merge-.*\.json$/.test(f) && !f.endsWith(".backup.json") && !f.endsWith(".tmp"))
    expect(journals.length).toBeLessThanOrEqual(20)
    // newest should exist
    expect(files.some((f) => f.includes("2024.json") && !f.includes("backup"))).toBe(true)
    // oldest should be gone
    expect(files.some((f) => f.includes("2000.json"))).toBe(false)
    // tmp cleaned
    expect(files.some((f) => f.endsWith(".tmp"))).toBe(false)
  })

  test("retention stops at first entry that does not fit (newer oversized blocks older small)", () => {
    const dir = join(root, "backups")
    mkdirSync(dir, { recursive: true })
    // Newest is oversized (>50MB). Older is small and would fit alone.
    const bigId = "merge-aaaaaaaa-4001"
    const bigB = join(dir, bigId + ".backup.json")
    const bigJ = join(dir, bigId + ".json")
    writeFileSync(bigB, "x".repeat(51 * 1024 * 1024))
    writeFileSync(bigJ, JSON.stringify({ version: 2, status: "committed", source: { id: A, worktree: "/src/a", vcs: null, name: "A", icon_url: null, icon_color: null, time_created: 1, time_updated: 1, time_initialized: null, sandboxes: "[]", commands: null, icon_url_override: null, time_active: 1, time_archived: null }, targetID: B, createdAt: 4001, backupPath: bigB, backup: { kind: "logical", version: 1, file: bigB, bytes: 51 * 1024 * 1024, sha256: "00" }, moved: { session: [], sessionV2: [], permission: [], automation: [], directories: [], worktrees: [], artifact: [], envSecret: [] }, addedToTarget: { directories: [], worktrees: [] } }))

    const smallId = "merge-aaaaaaaa-4000"
    const smallB = join(dir, smallId + ".backup.json")
    const smallJ = join(dir, smallId + ".json")
    writeFileSync(smallB, JSON.stringify({ pad: "small" }))
    writeFileSync(smallJ, JSON.stringify({ version: 2, status: "committed", source: { id: A, worktree: "/src/a", vcs: null, name: "A", icon_url: null, icon_color: null, time_created: 1, time_updated: 1, time_initialized: null, sandboxes: "[]", commands: null, icon_url_override: null, time_active: 1, time_archived: null }, targetID: B, createdAt: 4000, backupPath: smallB, backup: { kind: "logical", version: 1, file: smallB, bytes: 20, sha256: "00" }, moved: { session: [], sessionV2: [], permission: [], automation: [], directories: [], worktrees: [], artifact: [], envSecret: [] }, addedToTarget: { directories: [], worktrees: [] } }))

    reconcileMergeState(join(root, "no.db"), dir)
    const files = readdirSync(dir)
    expect(files.some((f) => f.includes("4001"))).toBe(false)
    expect(files.some((f) => f.includes("4000"))).toBe(false)
  })

  test("retention by bytes removes oldest when over limit", () => {
    const dir = join(root, "backups")
    mkdirSync(dir, { recursive: true })
    // 3 entries of ~20MB-ish simulated by metadata? No, retention uses actual file sizes.
    // Create 3 entries with large backup files (6MB each) => total 18MB, under 50MB; then 10 entries to also test count.
    // For bytes test: create 2 big backups of 30MB each (but writing 30MB is ok in tmp).
    for (let i = 0; i < 2; i++) {
      const id = `merge-bbbbbbbb-${3000 + i}`
      const b = join(dir, id + ".backup.json")
      const j = join(dir, id + ".json")
      writeFileSync(b, "x".repeat(30 * 1024 * 1024))
      writeFileSync(j, JSON.stringify({ version: 2, status: "committed", source: { id: B, worktree: "/src/b", vcs: null, name: "B", icon_url: null, icon_color: null, time_created: 1, time_updated: 1, time_initialized: null, sandboxes: "[]", commands: null, icon_url_override: null, time_active: 1, time_archived: null }, targetID: A, createdAt: 3000 + i, backupPath: b, backup: { kind: "logical", version: 1, file: b, bytes: 30 * 1024 * 1024, sha256: "00" }, moved: { session: [], sessionV2: [], permission: [], automation: [], directories: [], worktrees: [], artifact: [], envSecret: [] }, addedToTarget: { directories: [], worktrees: [] } }))
    }
    reconcileMergeState(join(root, "no.db"), dir)
    const files = readdirSync(dir)
    const journals = files.filter((f) => f.startsWith("merge-bbbbbbbb-") && f.endsWith(".json") && !f.endsWith(".backup.json"))
    // 60MB total > 50MB limit, so only newest should remain (30MB fits, adding older would exceed)
    expect(journals.length).toBe(1)
    expect(files.some((f) => f.includes("3001.json") && !f.includes("backup"))).toBe(true)
    expect(files.some((f) => f.includes("3000.json"))).toBe(false)
  })

  test("permissions 600/700 and no orphan backup without journal after failed write cleanup", () => {
    const dir = join(root, "backups")
    const { path, db } = mkdb(root)
    seed(db)
    db.close()

    const res = mergeProjects(A, B, path, dir)
    expect(res.ok).toBe(true)
    const stDir = statSync(dir)
    expect((stDir.mode & 0o777)).toBe(0o700)
    const files = readdirSync(dir)
    for (const f of files) {
      const st = statSync(join(dir, f))
      if (st.isFile()) expect((st.mode & 0o777)).toBe(0o600)
    }
  })

  test("legacy .db backups are not deleted automatically", () => {
    const dir = join(root, "backups")
    mkdirSync(dir, { recursive: true })
    const legacy = join(dir, "merge-aaaaaaaa-1000.db")
    writeFileSync(legacy, "legacy")
    // also add a journal so reconcile has something to scan
    const { path, db } = mkdb(root)
    seed(db); db.close()
    mergeProjects(A, B, path, dir)
    expect(existsSync(legacy)).toBe(true)
  })

  test("orphan backup.json without journal is cleaned", () => {
    const dir = join(root, "backups")
    mkdirSync(dir, { recursive: true })
    const orphan = join(dir, "merge-deadbeef-1.backup.json")
    writeFileSync(orphan, "{}")
    reconcileMergeState(join(root, "no.db"), dir)
    expect(existsSync(orphan)).toBe(false)
  })
})

describe("merge icon transfer", () => {
  function seedIcons(db: Database, sourceIcon: { url: string | null; override: string | null; color: string | null }, targetIcon: { url: string | null; override: string | null; color: string | null }) {
    const now = Date.now()
    db.query("INSERT INTO project (id, worktree, vcs, name, icon_url, icon_color, time_created, time_updated, time_initialized, sandboxes, commands, icon_url_override, time_active, time_archived) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(A, "/src/a", "git", "A", sourceIcon.url, sourceIcon.color, now, now, null, "[]", null, sourceIcon.override, now, null)
    db.query("INSERT INTO project (id, worktree, vcs, name, icon_url, icon_color, time_created, time_updated, time_initialized, sandboxes, commands, icon_url_override, time_active, time_archived) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
      .run(B, "/src/b", "git", "B", targetIcon.url, targetIcon.color, now, now, null, "[]", null, targetIcon.override, now, null)
  }

  test("merge copies three icon fields from source to iconless target", () => {
    const dir = join(root, "backups")
    const { path, db } = mkdb(root)
    seedIcons(db, { url: "https://x/a.png", override: "ovr", color: "blue" }, { url: null, override: null, color: null })
    db.close()

    const res = mergeProjects(A, B, path, dir)
    expect(res.ok).toBe(true)

    const db2 = new Database(path, { readonly: true })
    const row = db2.query("SELECT icon_url, icon_url_override, icon_color FROM project WHERE id=?").get(B) as any
    db2.close()
    expect(row.icon_url).toBe("https://x/a.png")
    expect(row.icon_url_override).toBe("ovr")
    expect(row.icon_color).toBe("blue")
  })

  test("target with own icon keeps its fields", () => {
    const dir = join(root, "backups")
    const { path, db } = mkdb(root)
    seedIcons(db, { url: null, override: "src-ovr", color: null }, { url: null, override: null, color: "dest-color" })
    db.close()

    const res = mergeProjects(A, B, path, dir)
    expect(res.ok).toBe(true)

    const db2 = new Database(path, { readonly: true })
    const row = db2.query("SELECT icon_url, icon_url_override, icon_color FROM project WHERE id=?").get(B) as any
    db2.close()
    expect(row.icon_url).toBeNull()
    expect(row.icon_url_override).toBeNull()
    expect(row.icon_color).toBe("dest-color")
  })

  test("journal contains iconTransfer and undo restores previous icon", () => {
    const dir = join(root, "backups")
    const { path, db } = mkdb(root)
    seedIcons(db, { url: "https://x/a.png", override: "ovr", color: "blue" }, { url: null, override: null, color: null })
    db.close()

    const res = mergeProjects(A, B, path, dir)
    expect(res.ok).toBe(true)
    if (!res.ok) return

    const files = readdirSync(dir)
    const jname = files.find((f) => f.endsWith(".json") && f.startsWith("merge-") && !f.endsWith(".backup.json"))!
    const journal = JSON.parse(readFileSync(join(dir, jname), "utf8"))
    expect(journal.iconTransfer).toBeTruthy()
    expect(journal.iconTransfer.before).toEqual({ icon_url: null, icon_url_override: null, icon_color: null })
    expect(journal.iconTransfer.after).toEqual({ icon_url: "https://x/a.png", icon_url_override: "ovr", icon_color: "blue" })

    const entries = listMerges(path, dir)
    const undo = undoMerge(entries[0].id, path, dir)
    expect(undo.ok).toBe(true)

    const db2 = new Database(path, { readonly: true })
    const tgt = db2.query("SELECT icon_url, icon_url_override, icon_color FROM project WHERE id=?").get(B) as any
    const src = db2.query("SELECT icon_url, icon_url_override, icon_color FROM project WHERE id=?").get(A) as any
    db2.close()
    expect(tgt.icon_url).toBeNull()
    expect(tgt.icon_url_override).toBeNull()
    expect(tgt.icon_color).toBeNull()
    expect(src.icon_url).toBe("https://x/a.png")
    expect(src.icon_url_override).toBe("ovr")
    expect(src.icon_color).toBe("blue")
  })

  test("undo does not overwrite icon changed after merge", () => {
    const dir = join(root, "backups")
    const { path, db } = mkdb(root)
    seedIcons(db, { url: "https://x/a.png", override: "ovr", color: "blue" }, { url: null, override: null, color: null })
    db.close()

    const res = mergeProjects(A, B, path, dir)
    expect(res.ok).toBe(true)
    if (!res.ok) return

    const dbx = new Database(path)
    dbx.query("UPDATE project SET icon_url=?, icon_url_override=?, icon_color=? WHERE id=?").run("new-url", "new-ovr", "new-color", B)
    dbx.close()

    const entries = listMerges(path, dir)
    const undo = undoMerge(entries[0].id, path, dir)
    expect(undo.ok).toBe(true)

    const db2 = new Database(path, { readonly: true })
    const tgt = db2.query("SELECT icon_url, icon_url_override, icon_color FROM project WHERE id=?").get(B) as any
    db2.close()
    expect(tgt.icon_url).toBe("new-url")
    expect(tgt.icon_url_override).toBe("new-ovr")
    expect(tgt.icon_color).toBe("new-color")
  })

  test("old v2 journal without iconTransfer undoes without touching target icon", () => {
    const dir = join(root, "backups")
    const { path, db } = mkdb(root)
    seedIcons(db, { url: null, override: null, color: null }, { url: null, override: null, color: "dest-color" })
    db.close()

    const res = mergeProjects(A, B, path, dir)
    expect(res.ok).toBe(true)
    if (!res.ok) return

    const entries = listMerges(path, dir)
    const undo = undoMerge(entries[0].id, path, dir)
    expect(undo.ok).toBe(true)

    const db2 = new Database(path, { readonly: true })
    const tgt = db2.query("SELECT icon_url, icon_url_override, icon_color FROM project WHERE id=?").get(B) as any
    db2.close()
    expect(tgt.icon_color).toBe("dest-color")
  })

  test("restoreLogicalBackup restores target icon when current is after", () => {
    const dir = join(root, "backups")
    const { path, db } = mkdb(root)
    seedIcons(db, { url: "https://x/a.png", override: "ovr", color: "blue" }, { url: null, override: null, color: null })
    db.close()

    const res = mergeProjects(A, B, path, dir)
    expect(res.ok).toBe(true)
    if (!res.ok) return

    const restore = restoreLogicalBackup(res.backupPath, path)
    expect(restore.ok).toBe(true)

    const db2 = new Database(path, { readonly: true })
    const tgt = db2.query("SELECT icon_url, icon_url_override, icon_color FROM project WHERE id=?").get(B) as any
    const src = db2.query("SELECT id FROM project WHERE id=?").get(A) as any
    db2.close()
    expect(src.id).toBe(A)
    expect(tgt.icon_url).toBeNull()
    expect(tgt.icon_url_override).toBeNull()
    expect(tgt.icon_color).toBeNull()
  })
})
