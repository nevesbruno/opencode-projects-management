import { Database } from "bun:sqlite"
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join } from "node:path"
import { databasePath, mapProject, type ProjectRecord } from "./project-archive"
import type { ProjectInfo } from "./rpc"

const VALID_ID = /^(global|[0-9a-f]{40})$/
const JOURNAL_ID = /^merge-[0-9a-f]{8}-[0-9]+$/
const JOURNAL_FILE = /^merge-[0-9a-f]{8}-[0-9]+\.json$/

const TABLES = ["session", "session_v2", "permission", "project_directory", "worktree", "automation"] as const

const UPDATE_TABLES = ["session", "session_v2", "permission", "automation"] as const

const PROJECT_COLUMNS = [
  "id",
  "worktree",
  "vcs",
  "name",
  "icon_url",
  "icon_color",
  "time_created",
  "time_updated",
  "time_initialized",
  "sandboxes",
  "commands",
  "icon_url_override",
  "time_active",
  "time_archived",
] as const

export interface MergeMoved {
  sessions: number
  sessionsV2: number
  permissions: number
  directories: number
  worktrees: number
  automations: number
}

export interface MergePreview extends MergeMoved {
  sourceArchived: boolean
  targetArchived: boolean
}

interface DirectoryRecord {
  directory: string
  type: string | null
  strategy: string | null
  time_created: number
}

interface WorktreeRecord {
  directory: string
  strategy: string | null
  time_created: number
}

interface MergeMovedIDs {
  session: string[]
  sessionV2: string[]
  permission: string[]
  automation: string[]
  directories: DirectoryRecord[]
  worktrees: WorktreeRecord[]
}

export interface MergeJournal {
  version: 1
  source: ProjectRecord
  targetID: string
  createdAt: number
  backupPath: string
  moved: MergeMovedIDs
  addedToTarget: {
    directories: string[]
    worktrees: string[]
  }
  undone?: boolean
}

export interface MergeEntry {
  id: string
  createdAt: number
  sourceID: string
  sourceName: string
  sourcePath: string
  targetID: string
  targetName: string
  targetPath: string
  counts: MergeMoved
  backupPath: string
  backupExists: boolean
  undone: boolean
  restorable: boolean
}

export type MergeFailure =
  | { type: "invalid_id"; message: string; projectID: string }
  | { type: "same_project"; message: string; sourceID: string; targetID: string }
  | { type: "not_found"; message: string; projectID: string }
  | { type: "database_missing"; message: string; path: string }
  | { type: "write_failed"; message: string }
  | { type: "backup_failed"; message: string }
  | { type: "journal_failed"; message: string }

export type MergePreviewResult = { ok: true; preview: MergePreview } | { ok: false; error: MergeFailure }
export type MergeResult =
  | { ok: true; moved: MergeMoved; backupPath: string }
  | { ok: false; error: MergeFailure }

export type UndoFailure =
  | { type: "invalid_id"; message: string; id: string }
  | { type: "journal_missing"; message: string; id: string }
  | { type: "source_exists"; message: string; sourceID: string }
  | { type: "target_missing"; message: string; targetID: string }
  | { type: "write_failed"; message: string }

export interface UndoRestored {
  project: ProjectInfo
  sessions: number
  sessionsV2: number
  permissions: number
  automations: number
  directories: number
  worktrees: number
}

export type UndoResult =
  | { ok: true; restored: UndoRestored; backupPath: string }
  | { ok: false; error: UndoFailure }

function count(db: Database, table: (typeof TABLES)[number], projectID: string): number {
  const row = db.query<{ n: number }>(`SELECT count(*) AS n FROM ${table} WHERE project_id = ?`).get(projectID)
  return row?.n ?? 0
}

function counts(db: Database, projectID: string): MergeMoved {
  return {
    sessions: count(db, "session", projectID),
    sessionsV2: count(db, "session_v2", projectID),
    permissions: count(db, "permission", projectID),
    directories: count(db, "project_directory", projectID),
    worktrees: count(db, "worktree", projectID),
    automations: count(db, "automation", projectID),
  }
}

interface ProjectState {
  id: string
  time_archived: number | null
}

function project(db: Database, projectID: string): ProjectState | null {
  return db.query<ProjectState>("SELECT id, time_archived FROM project WHERE id = ?").get(projectID)
}

function projectRow(db: Database, projectID: string): ProjectRecord | null {
  return db.query<ProjectRecord>(`SELECT ${PROJECT_COLUMNS.join(", ")} FROM project WHERE id = ?`).get(projectID)
}

function nameOf(row: { name: string | null; worktree: string }): string {
  if (row.name && row.name.trim()) return row.name.trim()
  const clean = row.worktree.replace(/\/+$/, "")
  return basename(clean) || clean || row.worktree
}

function manifestCounts(moved: MergeMovedIDs): MergeMoved {
  return {
    sessions: moved.session.length,
    sessionsV2: moved.sessionV2.length,
    permissions: moved.permission.length,
    directories: moved.directories.length,
    worktrees: moved.worktrees.length,
    automations: moved.automation.length,
  }
}

function validate(sourceID: string, targetID: string): MergeFailure | null {
  if (!VALID_ID.test(sourceID)) {
    return { type: "invalid_id", message: "ID de origem inválido.", projectID: sourceID }
  }
  if (!VALID_ID.test(targetID)) {
    return { type: "invalid_id", message: "ID de destino inválido.", projectID: targetID }
  }
  if (sourceID === targetID) {
    return {
      type: "same_project",
      message: "A origem e o destino são o mesmo projeto.",
      sourceID,
      targetID,
    }
  }
  return null
}

export function backupDirectory(): string {
  return join(homedir(), ".local", "share", "opencode", "backups", "projects-panel")
}

function retention(directory: string) {
  try {
    const groups = new Map<string, { files: string[]; time: number }>()
    for (const name of readdirSync(directory)) {
      if (!/^merge-[0-9a-f]{8}-[0-9]+\.(db|json)$/.test(name)) continue
      const base = name.replace(/\.(db|json)$/, "")
      const path = join(directory, name)
      const time = statSync(path).mtimeMs
      const group = groups.get(base) ?? { files: [], time: 0 }
      group.files.push(path)
      group.time = Math.max(group.time, time)
      groups.set(base, group)
    }

    const ordered = [...groups.values()].sort((a, b) => b.time - a.time)
    for (const group of ordered.slice(5)) {
      for (const file of group.files) unlinkSync(file)
    }
  } catch {
    // Cleanup is best effort; the files of this merge already exist.
  }
}

function createBackup(dbPath: string, backupPath: string) {
  mkdirSync(dirname(backupPath), { recursive: true })
  const escaped = backupPath.replace(/'/g, "''")
  const db = new Database(dbPath, { readonly: true })
  try {
    db.exec(`VACUUM INTO '${escaped}'`)
  } finally {
    db.close()
  }
}

function journalPath(directory: string, id: string) {
  return join(directory, `${id}.json`)
}

function writeJournal(path: string, journal: MergeJournal) {
  const temp = `${path}.tmp`
  try {
    writeFileSync(temp, JSON.stringify(journal, null, 2))
    renameSync(temp, path)
  } catch (cause) {
    try {
      unlinkSync(temp)
    } catch {
      // The temporary file may not exist.
    }
    throw cause
  }
}

function parseJournal(raw: string): MergeJournal | null {
  try {
    const value = JSON.parse(raw) as MergeJournal
    if (!value || value.version !== 1) return null
    if (!value.source || !VALID_ID.test(value.source.id)) return null
    if (!VALID_ID.test(value.targetID)) return null
    if (typeof value.createdAt !== "number" || typeof value.backupPath !== "string") return null
    if (!value.moved || !value.addedToTarget) return null
    for (const key of ["session", "sessionV2", "permission", "automation"] as const) {
      if (!Array.isArray(value.moved[key])) return null
    }
    if (!Array.isArray(value.moved.directories) || !Array.isArray(value.moved.worktrees)) return null
    if (!Array.isArray(value.addedToTarget.directories) || !Array.isArray(value.addedToTarget.worktrees)) return null
    return value
  } catch {
    return null
  }
}

function readJournal(directory: string, id: string): { path: string; journal: MergeJournal; raw: string } | null {
  const path = journalPath(directory, id)
  if (!existsSync(path)) return null
  const raw = readFileSync(path, "utf8")
  const journal = parseJournal(raw)
  return journal ? { path, journal, raw } : null
}

function collectMoved(db: Database, sourceID: string): MergeMovedIDs {
  const ids = (table: (typeof UPDATE_TABLES)[number]) =>
    db.query<{ id: string }>(`SELECT id FROM ${table} WHERE project_id = ?`).all(sourceID).map((row) => row.id)

  return {
    session: ids("session"),
    sessionV2: ids("session_v2"),
    permission: ids("permission"),
    automation: ids("automation"),
    directories: db
      .query<DirectoryRecord>(
        "SELECT directory, type, strategy, time_created FROM project_directory WHERE project_id = ?",
      )
      .all(sourceID),
    worktrees: db
      .query<WorktreeRecord>("SELECT directory, strategy, time_created FROM worktree WHERE project_id = ?")
      .all(sourceID),
  }
}

function addedToTarget(db: Database, targetID: string, moved: MergeMovedIDs) {
  const directories = new Set(
    db
      .query<{ directory: string }>("SELECT directory FROM project_directory WHERE project_id = ?")
      .all(targetID)
      .map((row) => row.directory),
  )
  const worktrees = new Set(
    db
      .query<{ directory: string }>("SELECT directory FROM worktree WHERE project_id = ?")
      .all(targetID)
      .map((row) => row.directory),
  )

  return {
    directories: moved.directories.filter((row) => !directories.has(row.directory)).map((row) => row.directory),
    worktrees: moved.worktrees.filter((row) => !worktrees.has(row.directory)).map((row) => row.directory),
  }
}

export function mergePreview(
  sourceID: string,
  targetID: string,
  dbPath = databasePath(),
): MergePreviewResult {
  const invalid = validate(sourceID, targetID)
  if (invalid) return { ok: false, error: invalid }

  if (!existsSync(dbPath)) {
    return { ok: false, error: { type: "database_missing", message: "Banco de dados não encontrado.", path: dbPath } }
  }

  let db: Database | undefined
  try {
    db = new Database(dbPath, { readonly: true })
    const source = project(db, sourceID)
    if (!source) {
      return { ok: false, error: { type: "not_found", message: "Projeto de origem não encontrado.", projectID: sourceID } }
    }
    const target = project(db, targetID)
    if (!target) {
      return {
        ok: false,
        error: { type: "not_found", message: "Projeto de destino não encontrado.", projectID: targetID },
      }
    }

    return {
      ok: true,
      preview: {
        ...counts(db, sourceID),
        sourceArchived: source.time_archived !== null,
        targetArchived: target.time_archived !== null,
      },
    }
  } catch (cause) {
    return {
      ok: false,
      error: { type: "write_failed", message: cause instanceof Error ? cause.message : String(cause) },
    }
  } finally {
    db?.close()
  }
}

export function mergeProjects(
  sourceID: string,
  targetID: string,
  dbPath = databasePath(),
  backupDir = backupDirectory(),
): MergeResult {
  const invalid = validate(sourceID, targetID)
  if (invalid) return { ok: false, error: invalid }

  if (!existsSync(dbPath)) {
    return { ok: false, error: { type: "database_missing", message: "Banco de dados não encontrado.", path: dbPath } }
  }

  let checkDb: Database | undefined
  try {
    checkDb = new Database(dbPath, { readonly: true })
    if (!project(checkDb, sourceID)) {
      return { ok: false, error: { type: "not_found", message: "Projeto de origem não encontrado.", projectID: sourceID } }
    }
    if (!project(checkDb, targetID)) {
      return {
        ok: false,
        error: { type: "not_found", message: "Projeto de destino não encontrado.", projectID: targetID },
      }
    }
  } catch (cause) {
    return {
      ok: false,
      error: { type: "write_failed", message: cause instanceof Error ? cause.message : String(cause) },
    }
  } finally {
    checkDb?.close()
  }

  const epoch = Date.now()
  const short = sourceID.slice(0, 8)
  const id = `merge-${short}-${epoch}`
  const backupPath = join(backupDir, `${id}.db`)
  const path = journalPath(backupDir, id)

  try {
    createBackup(dbPath, backupPath)
  } catch (cause) {
    return {
      ok: false,
      error: { type: "backup_failed", message: cause instanceof Error ? cause.message : String(cause) },
    }
  }

  let journal: MergeJournal
  try {
    const db = new Database(dbPath, { readonly: true })
    try {
      const source = projectRow(db, sourceID)
      if (!source) throw new Error("Projeto de origem não encontrado.")
      const moved = collectMoved(db, sourceID)
      journal = {
        version: 1,
        source,
        targetID,
        createdAt: epoch,
        backupPath,
        moved,
        addedToTarget: addedToTarget(db, targetID, moved),
      }
    } finally {
      db.close()
    }
    writeJournal(path, journal)
  } catch (cause) {
    return {
      ok: false,
      error: { type: "journal_failed", message: cause instanceof Error ? cause.message : String(cause) },
    }
  }

  let db: Database | undefined

  try {
    db = new Database(dbPath)
    db.exec("PRAGMA busy_timeout = 5000")
    db.exec("BEGIN IMMEDIATE")

    try {
      if (!project(db, sourceID)) throw new Error("Projeto de origem não encontrado.")
      if (!project(db, targetID)) throw new Error("Projeto de destino não encontrado.")

      const moved = manifestCounts(journal.moved)
      const expected = {
        session: moved.sessions,
        session_v2: moved.sessionsV2,
        permission: moved.permissions,
        automation: moved.automations,
      }

      for (const table of UPDATE_TABLES) {
        const result = db.query(`UPDATE ${table} SET project_id = ? WHERE project_id = ?`).run(targetID, sourceID)
        if (result.changes !== expected[table]) {
          throw new Error(`${table}: esperado ${expected[table]}, atualizado ${result.changes}.`)
        }
      }

      const directories = db
        .query(
          "INSERT OR IGNORE INTO project_directory (project_id, directory, type, strategy, time_created) SELECT ?, directory, type, strategy, time_created FROM project_directory WHERE project_id = ?",
        )
        .run(targetID, sourceID)
      if (directories.changes > moved.directories) {
        throw new Error("project_directory: inserção acima do esperado.")
      }
      const removedDirectories = db.query("DELETE FROM project_directory WHERE project_id = ?").run(sourceID)
      if (removedDirectories.changes !== moved.directories) {
        throw new Error("project_directory: remoção diferente do esperado.")
      }

      const worktrees = db
        .query(
          "INSERT OR IGNORE INTO worktree (project_id, directory, strategy, time_created) SELECT ?, directory, strategy, time_created FROM worktree WHERE project_id = ?",
        )
        .run(targetID, sourceID)
      if (worktrees.changes > moved.worktrees) {
        throw new Error("worktree: inserção acima do esperado.")
      }
      const removedWorktrees = db.query("DELETE FROM worktree WHERE project_id = ?").run(sourceID)
      if (removedWorktrees.changes !== moved.worktrees) {
        throw new Error("worktree: remoção diferente do esperado.")
      }

      const removedProject = db.query("DELETE FROM project WHERE id = ?").run(sourceID)
      if (removedProject.changes !== 1) {
        throw new Error(`project: esperado 1, removido ${removedProject.changes}.`)
      }

      db.exec("COMMIT")
      retention(backupDir)
      return { ok: true, moved, backupPath }
    } catch (cause) {
      try {
        db.exec("ROLLBACK")
      } catch {
        // The transaction may already be closed.
      }
      try {
        unlinkSync(path)
      } catch {
        // The journal may not exist.
      }
      return {
        ok: false,
        error: { type: "write_failed", message: cause instanceof Error ? cause.message : String(cause) },
      }
    }
  } catch (cause) {
    try {
      unlinkSync(path)
    } catch {
      // The journal may not exist.
    }
    return {
      ok: false,
      error: { type: "write_failed", message: cause instanceof Error ? cause.message : String(cause) },
    }
  } finally {
    db?.close()
  }
}

export function listMerges(dbPath = databasePath(), backupDir = backupDirectory()): MergeEntry[] {
  if (!existsSync(backupDir)) return []

  let db: Database | undefined
  try {
    if (existsSync(dbPath)) db = new Database(dbPath, { readonly: true })
  } catch {
    db = undefined
  }

  try {
    const entries: MergeEntry[] = []
    for (const name of readdirSync(backupDir)) {
      if (!JOURNAL_FILE.test(name)) continue
      const id = name.replace(/\.json$/, "")
      const parsed = readJournal(backupDir, id)
      if (!parsed) continue
      const { journal } = parsed
      const sourceExists = db ? !!project(db, journal.source.id) : false
      const target = db ? projectRow(db, journal.targetID) : null
      entries.push({
        id,
        createdAt: journal.createdAt,
        sourceID: journal.source.id,
        sourceName: nameOf(journal.source),
        sourcePath: journal.source.worktree,
        targetID: journal.targetID,
        targetName: target ? nameOf(target) : "",
        targetPath: target?.worktree ?? "",
        counts: manifestCounts(journal.moved),
        backupPath: journal.backupPath,
        backupExists: existsSync(journal.backupPath),
        undone: journal.undone === true,
        restorable: !!db && journal.undone !== true && !sourceExists,
      })
    }
    return entries.sort((a, b) => b.createdAt - a.createdAt)
  } finally {
    db?.close()
  }
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size))
  return out
}

function moveBack(db: Database, table: string, ids: string[], sourceID: string, targetID: string): number {
  let moved = 0
  for (const chunk of chunks(ids, 400)) {
    const placeholders = chunk.map(() => "?").join(", ")
    const result = db
      .query(`UPDATE ${table} SET project_id = ? WHERE project_id = ? AND id IN (${placeholders})`)
      .run(sourceID, targetID, ...chunk)
    moved += result.changes
  }
  return moved
}

export function undoMerge(
  id: string,
  dbPath = databasePath(),
  backupDir = backupDirectory(),
): UndoResult {
  if (!JOURNAL_ID.test(id)) {
    return { ok: false, error: { type: "invalid_id", message: "ID de diário inválido.", id } }
  }

  let read: { path: string; journal: MergeJournal; raw: string } | null = null
  try {
    read = readJournal(backupDir, id)
  } catch (cause) {
    return {
      ok: false,
      error: { type: "write_failed", message: cause instanceof Error ? cause.message : String(cause) },
    }
  }
  if (!read) {
    return { ok: false, error: { type: "journal_missing", message: "Diário da fusão não encontrado.", id } }
  }

  if (!existsSync(dbPath)) {
    return { ok: false, error: { type: "write_failed", message: "Banco de dados não encontrado." } }
  }

  const { path, journal, raw } = read
  const sourceID = journal.source.id
  const targetID = journal.targetID
  let db: Database | undefined
  let journalWritten = false

  try {
    db = new Database(dbPath)
    db.exec("PRAGMA busy_timeout = 5000")
    db.exec("BEGIN IMMEDIATE")

    try {
      if (project(db, sourceID)) {
        db.exec("ROLLBACK")
        return {
          ok: false,
          error: { type: "source_exists", message: "O projeto de origem já existe.", sourceID },
        }
      }
      if (!project(db, targetID)) {
        db.exec("ROLLBACK")
        return {
          ok: false,
          error: { type: "target_missing", message: "O projeto de destino não existe.", targetID },
        }
      }

      const values = PROJECT_COLUMNS.map(
        (column) => (journal.source as unknown as Record<string, unknown>)[column],
      )
      db.query(
        `INSERT INTO project (${PROJECT_COLUMNS.join(", ")}) VALUES (${PROJECT_COLUMNS.map(() => "?").join(", ")})`,
      ).run(...values)

      const sessions = moveBack(db, "session", journal.moved.session, sourceID, targetID)
      const sessionsV2 = moveBack(db, "session_v2", journal.moved.sessionV2, sourceID, targetID)
      const permissions = moveBack(db, "permission", journal.moved.permission, sourceID, targetID)
      const automations = moveBack(db, "automation", journal.moved.automation, sourceID, targetID)

      for (const directory of journal.moved.directories) {
        db.query(
          "INSERT OR IGNORE INTO project_directory (project_id, directory, type, strategy, time_created) VALUES (?, ?, ?, ?, ?)",
        ).run(sourceID, directory.directory, directory.type, directory.strategy, directory.time_created)
      }
      for (const directory of journal.addedToTarget.directories) {
        db.query("DELETE FROM project_directory WHERE project_id = ? AND directory = ?").run(targetID, directory)
      }

      for (const worktree of journal.moved.worktrees) {
        db.query(
          "INSERT OR IGNORE INTO worktree (project_id, directory, strategy, time_created) VALUES (?, ?, ?, ?)",
        ).run(sourceID, worktree.directory, worktree.strategy, worktree.time_created)
      }
      for (const directory of journal.addedToTarget.worktrees) {
        db.query("DELETE FROM worktree WHERE project_id = ? AND directory = ?").run(targetID, directory)
      }

      writeJournal(path, { ...journal, undone: true })
      journalWritten = true

      const restoredRow = projectRow(db, sourceID)
      if (!restoredRow) throw new Error("Projeto restaurado não encontrado.")

      db.exec("COMMIT")
      return {
        ok: true,
        restored: {
          project: mapProject(restoredRow),
          sessions,
          sessionsV2,
          permissions,
          automations,
          directories: journal.moved.directories.length,
          worktrees: journal.moved.worktrees.length,
        },
        backupPath: journal.backupPath,
      }
    } catch (cause) {
      try {
        db.exec("ROLLBACK")
      } catch {
        // The transaction may already be closed.
      }
      if (journalWritten) {
        try {
          writeFileSync(path, raw)
        } catch {
          // The journal may be left as undone; the merge data still rolled back.
        }
      }
      return {
        ok: false,
        error: { type: "write_failed", message: cause instanceof Error ? cause.message : String(cause) },
      }
    }
  } catch (cause) {
    return {
      ok: false,
      error: { type: "write_failed", message: cause instanceof Error ? cause.message : String(cause) },
    }
  } finally {
    db?.close()
  }
}
