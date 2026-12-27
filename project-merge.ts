import { Database } from "bun:sqlite"
import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs"
import { createHash } from "node:crypto"
import { homedir } from "node:os"
import { basename, dirname, join } from "node:path"
import { databasePath, mapProject, type ProjectRecord } from "./project-archive"
import type { ProjectInfo } from "./rpc"

const VALID_ID = /^(global|[0-9a-f]{40})$/
const JOURNAL_ID = /^merge-[0-9a-f]{8}-[0-9]+$/
const JOURNAL_FILE = /^merge-[0-9a-f]{8}-[0-9]+\.json$/
const BACKUP_FILE = /^merge-[0-9a-f]{8}-[0-9]+\.backup\.json$/
const LEGACY_DB_FILE = /^merge-[0-9a-f]{8}-[0-9]+\.db$/
const TMP_FILE = /^merge-[0-9a-f]{8}-[0-9]+\..*\.tmp$/

const CORE_TABLES = ["session", "session_v2", "permission", "project_directory", "worktree", "automation"] as const
const UPDATE_TABLES = ["session", "session_v2", "permission", "automation"] as const
const OPTIONAL_TABLES = ["artifact", "env_secret"] as const

const RETENTION_MAX_ENTRIES = 20
const RETENTION_MAX_BYTES = 50 * 1024 * 1024
const TMP_MAX_AGE_MS = 24 * 60 * 60 * 1000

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
  artifacts: number
  envSecrets: number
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

type Row = Record<string, unknown>

interface MergeMovedIDs {
  session: string[]
  sessionV2: string[]
  permission: string[]
  automation: string[]
  directories: DirectoryRecord[]
  worktrees: WorktreeRecord[]
  artifact: string[]
  envSecret: string[]
}

export interface MergeBackupMeta {
  kind: "logical"
  version: 1
  file: string
  bytes: number
  sha256: string
}

export interface ProjectIconFields {
  icon_url: string | null
  icon_url_override: string | null
  icon_color: string | null
}

export interface MergeJournal {
  version: 1 | 2
  status?: "prepared" | "committed" | "failed"
  source: ProjectRecord
  targetID: string
  createdAt: number
  backupPath: string
  backup?: MergeBackupMeta
  moved: MergeMovedIDs
  addedToTarget: {
    directories: string[]
    worktrees: string[]
  }
  iconTransfer?: { before: ProjectIconFields; after: ProjectIconFields }
  undone?: boolean
}

interface LogicalBackup {
  version: 1
  createdAt: number
  sourceID: string
  targetID: string
  source: ProjectRecord
  tables: {
    session: Row[]
    session_v2: Row[]
    permission: Row[]
    automation: Row[]
    project_directory: Row[]
    worktree: Row[]
    artifact?: Row[]
    env_secret?: Row[]
  }
  addedToTarget: {
    directories: string[]
    worktrees: string[]
  }
  iconTransfer?: { before: ProjectIconFields; after: ProjectIconFields }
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
  status?: "prepared" | "committed" | "failed"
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

function emptyMoved(): MergeMoved {
  return { sessions: 0, sessionsV2: 0, permissions: 0, directories: 0, worktrees: 0, automations: 0, artifacts: 0, envSecrets: 0 }
}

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

function sha256(text: string) {
  return createHash("sha256").update(text).digest("hex")
}

function hasTable(db: Database, name: string) {
  const row = db.query<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name)
  return !!row?.name
}

function tableColumns(db: Database, table: string) {
  return db.query<{ name: string }>(`PRAGMA table_info(${table})`).all().map((r) => r.name)
}

function count(db: Database, table: string, projectID: string): number {
  const row = db.query<{ n: number }>(`SELECT count(*) AS n FROM "${table}" WHERE project_id = ?`).get(projectID)
  return row?.n ?? 0
}

function counts(db: Database, projectID: string): MergeMoved {
  const moved = emptyMoved()
  moved.sessions = count(db, "session", projectID)
  moved.sessionsV2 = count(db, "session_v2", projectID)
  moved.permissions = count(db, "permission", projectID)
  moved.directories = count(db, "project_directory", projectID)
  moved.worktrees = count(db, "worktree", projectID)
  moved.automations = count(db, "automation", projectID)
  if (hasTable(db, "artifact")) moved.artifacts = count(db, "artifact", projectID)
  if (hasTable(db, "env_secret")) moved.envSecrets = count(db, "env_secret", projectID)
  return moved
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

function iconFieldsOf(row: ProjectRecord | null | undefined): ProjectIconFields {
  return {
    icon_url: row?.icon_url ?? null,
    icon_url_override: row?.icon_url_override ?? null,
    icon_color: row?.icon_color ?? null,
  }
}

function hasIcon(fields: ProjectIconFields): boolean {
  return [fields.icon_url, fields.icon_url_override, fields.icon_color].some(
    (v) => typeof v === "string" && v.trim() !== "",
  )
}

function iconFieldsEqual(a: ProjectIconFields, b: ProjectIconFields): boolean {
  return a.icon_url === b.icon_url && a.icon_url_override === b.icon_url_override && a.icon_color === b.icon_color
}

function isProjectIconFields(value: unknown): value is ProjectIconFields {
  if (!value || typeof value !== "object") return false
  const obj = value as Record<string, unknown>
  for (const key of ["icon_url", "icon_url_override", "icon_color"]) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) return false
    const v = obj[key]
    if (v !== null && typeof v !== "string") return false
  }
  return true
}

function computeIconTransfer(source: ProjectRecord, target: ProjectRecord | null): { before: ProjectIconFields; after: ProjectIconFields } | undefined {
  const after = iconFieldsOf(source)
  const before = iconFieldsOf(target)
  if (!hasIcon(before) && hasIcon(after)) return { before, after }
  return undefined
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
    artifacts: (moved.artifact || []).length,
    envSecrets: (moved.envSecret || []).length,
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

function journalPath(directory: string, id: string) {
  return join(directory, `${id}.json`)
}

function backupPathFor(directory: string, id: string) {
  return join(directory, `${id}.backup.json`)
}

function parseJournal(raw: string): MergeJournal | null {
  try {
    const value = JSON.parse(raw) as MergeJournal
    if (!value || (value.version !== 1 && value.version !== 2)) return null
    if (!value.source || !VALID_ID.test(value.source.id)) return null
    if (!VALID_ID.test(value.targetID)) return null
    if (typeof value.createdAt !== "number" || typeof value.backupPath !== "string") return null
    if (!value.moved || !value.addedToTarget) return null
    for (const key of ["session", "sessionV2", "permission", "automation"] as const) {
      if (!Array.isArray((value.moved as any)[key])) return null
    }
    if (!Array.isArray(value.moved.directories) || !Array.isArray(value.moved.worktrees)) return null
    if (!Array.isArray(value.addedToTarget.directories) || !Array.isArray(value.addedToTarget.worktrees)) return null
    if (value.version === 2) {
      if (value.status && !["prepared", "committed", "failed"].includes(value.status)) return null
    }
    // normalize optional arrays
    if (!Array.isArray((value.moved as any).artifact)) (value.moved as any).artifact = []
    if (!Array.isArray((value.moved as any).envSecret)) (value.moved as any).envSecret = []
    if (value.iconTransfer !== undefined) {
      if (!value.iconTransfer || typeof value.iconTransfer !== "object") return null
      const it = value.iconTransfer as { before?: unknown; after?: unknown }
      if (!isProjectIconFields(it.before) || !isProjectIconFields(it.after)) return null
    }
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

function writeJournal(path: string, journal: MergeJournal) {
  atomicWrite(path, JSON.stringify(journal, null, 2))
}

function readSourceRows(db: Database, table: string, projectID: string): Row[] {
  if (!hasTable(db, table)) return []
  const cols = tableColumns(db, table)
  if (!cols.length) return []
  const selectCols = cols.filter((c) => !(table === "env_secret" && c === "value"))
  const sql = `SELECT ${selectCols.map((c) => '"' + c + '"').join(", ")} FROM "${table}" WHERE project_id = ?`
  return db.query<Row>(sql).all(projectID) as Row[]
}

function collectMoved(db: Database, sourceID: string): MergeMovedIDs {
  const ids = (table: string) => {
    if (!hasTable(db, table)) return [] as string[]
    return db.query<{ id: string }>(`SELECT id FROM "${table}" WHERE project_id = ?`).all(sourceID).map((row) => row.id)
  }

  return {
    session: ids("session"),
    sessionV2: ids("session_v2"),
    permission: ids("permission"),
    automation: ids("automation"),
    directories: hasTable(db, "project_directory")
      ? db.query<DirectoryRecord>(
          "SELECT directory, type, strategy, time_created FROM project_directory WHERE project_id = ?",
        ).all(sourceID)
      : [],
    worktrees: hasTable(db, "worktree")
      ? db.query<WorktreeRecord>("SELECT directory, strategy, time_created FROM worktree WHERE project_id = ?").all(sourceID)
      : [],
    artifact: ids("artifact"),
    envSecret: ids("env_secret"),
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

function buildLogicalBackup(db: Database, source: ProjectRecord, targetID: string, createdAt: number): LogicalBackup {
  const sourceID = source.id
  const moved = collectMoved(db, sourceID)
  const target = projectRow(db, targetID)
  const backup: LogicalBackup = {
    version: 1,
    createdAt,
    sourceID,
    targetID,
    source,
    tables: {
      session: readSourceRows(db, "session", sourceID),
      session_v2: readSourceRows(db, "session_v2", sourceID),
      permission: readSourceRows(db, "permission", sourceID),
      automation: readSourceRows(db, "automation", sourceID),
      project_directory: readSourceRows(db, "project_directory", sourceID),
      worktree: readSourceRows(db, "worktree", sourceID),
    },
    addedToTarget: addedToTarget(db, targetID, moved),
  }
  if (hasTable(db, "artifact")) backup.tables.artifact = readSourceRows(db, "artifact", sourceID)
  if (hasTable(db, "env_secret")) backup.tables.env_secret = readSourceRows(db, "env_secret", sourceID)
  const iconTransfer = computeIconTransfer(source, target)
  if (iconTransfer) backup.iconTransfer = iconTransfer
  return backup
}

function writeBackup(directory: string, id: string, backup: LogicalBackup): MergeBackupMeta {
  const file = backupPathFor(directory, id)
  const content = JSON.stringify(backup)
  atomicWrite(file, content)
  const bytes = Buffer.byteLength(content)
  return { kind: "logical", version: 1, file, bytes, sha256: sha256(content) }
}

function removeFile(path: string) {
  try { unlinkSync(path) } catch {}
}

function isPrepared(j: MergeJournal) {
  return j.version === 2 && j.status === "prepared"
}
function isCommitted(j: MergeJournal) {
  return j.version === 1 || (j.version === 2 && j.status === "committed")
}

function reconcilePrepared(directory: string, db: Database | undefined) {
  if (!existsSync(directory)) return
  let names: string[] = []
  try { names = readdirSync(directory) } catch { return }
  for (const name of names) {
    if (!JOURNAL_FILE.test(name)) continue
    const id = name.replace(/\.json$/, "")
    const parsed = readJournal(directory, id)
    if (!parsed) continue
    const { journal, path } = parsed
    if (!isPrepared(journal)) continue
    const sourceExists = db ? !!project(db, journal.source.id) : false
    if (sourceExists) {
      // not committed: clean partials
      removeFile(journal.backupPath)
      if (journal.backup?.file && journal.backup.file !== journal.backupPath) removeFile(journal.backup.file)
      removeFile(path)
    } else {
      // committed but journal not marked
      try {
        writeJournal(path, { ...journal, version: 2, status: "committed" })
      } catch {}
    }
  }
}

function listJournalFiles(directory: string) {
  if (!existsSync(directory)) return [] as string[]
  try {
    return readdirSync(directory).filter((n) => JOURNAL_FILE.test(n)).map((n) => n.replace(/\.json$/, ""))
  } catch {
    return []
  }
}

function sweepOrphans(directory: string, known: Set<string>) {
  if (!existsSync(directory)) return
  let names: string[] = []
  try { names = readdirSync(directory) } catch { return }
  const now = Date.now()
  for (const name of names) {
    const full = join(directory, name)
    // clean old tmp files
    if (name.endsWith(".tmp")) {
      try {
        const st = statSync(full)
        if (now - st.mtimeMs > TMP_MAX_AGE_MS) removeFile(full)
      } catch {}
      continue
    }
    // orphan backup.json without journal
    if (BACKUP_FILE.test(name)) {
      const id = name.replace(/\.backup\.json$/, "")
      if (!known.has(id)) removeFile(full)
      continue
    }
    // orphan journal? keep (it's the source of truth) - but if it's broken we'll ignore
    // legacy .db backups are NOT auto-deleted
  }
}

function retention(directory: string) {
  if (!existsSync(directory)) return
  // collect journal entries with their backup files
  const ids = listJournalFiles(directory)
  const entries: { id: string; time: number; bytes: number; journalPath: string; backupPath: string | null; status: string | null }[] = []
  for (const id of ids) {
    const parsed = readJournal(directory, id)
    if (!parsed) continue
    const j = parsed.journal
    const status = j.version === 2 ? (j.status ?? null) : "committed"
    // never delete prepared journals during normal retention
    if (status === "prepared") continue
    let bytes = 0
    try { bytes = statSync(parsed.path).size } catch {}
    let bpath: string | null = null
    const bp = j.backup?.file || j.backupPath
    if (bp && existsSync(bp) && !bp.endsWith(".db")) {
      bpath = bp
      try { bytes += statSync(bp).size } catch {}
    }
    entries.push({ id, time: j.createdAt || 0, bytes, journalPath: parsed.path, backupPath: bpath, status })
  }
  entries.sort((a, b) => b.time - a.time)

  const keep = new Set<string>()
  let total = 0
  for (const e of entries) {
    const nextCount = keep.size + 1
    const nextBytes = total + e.bytes
    if (nextCount <= RETENTION_MAX_ENTRIES && nextBytes <= RETENTION_MAX_BYTES) {
      keep.add(e.id)
      total = nextBytes
    } else {
      // this entry and all older ones must be discarded
      break
    }
  }
  // remove entries not kept (oldest beyond limits)
  for (const e of entries) {
    if (keep.has(e.id)) continue
    if (e.backupPath) removeFile(e.backupPath)
    removeFile(e.journalPath)
  }

  // also enforce count/bytes by removing oldest kept? no, we built keep by limits.
  // but if a single entry is huge (> limit) we still kept the newest ones that fit; large old ones removed.
  // ensure we don't keep more than limit
  const kept = entries.filter((e) => keep.has(e.id))
  // recompute to be safe (already ok)

  const known = new Set(listJournalFiles(directory))
  sweepOrphans(directory, known)
}

export function reconcileMergeState(dbPath = databasePath(), backupDir = backupDirectory()) {
  ensureDir(backupDir)
  let db: Database | undefined
  try {
    if (existsSync(dbPath)) {
      db = new Database(dbPath, { readonly: true })
      db.exec("PRAGMA busy_timeout = 5000")
    }
  } catch { db = undefined }
  try {
    reconcilePrepared(backupDir, db)
  } finally {
    db?.close()
  }
  retention(backupDir)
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
    db.exec("PRAGMA busy_timeout = 5000")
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

function moveTableIds(db: Database, table: string, sourceID: string, targetID: string, expected: number) {
  if (!hasTable(db, table)) {
    if (expected !== 0) throw new Error(`${table}: tabela ausente mas esperado ${expected}.`)
    return
  }
  const result = db.query(`UPDATE "${table}" SET project_id = ? WHERE project_id = ?`).run(targetID, sourceID)
  if (result.changes !== expected) {
    throw new Error(`${table}: esperado ${expected}, atualizado ${result.changes}.`)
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

  ensureDir(backupDir)

  // pre-check
  let checkDb: Database | undefined
  try {
    checkDb = new Database(dbPath, { readonly: true })
    checkDb.exec("PRAGMA busy_timeout = 5000")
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

  // reconcile any stale prepared journals first (best effort)
  try { reconcileMergeState(dbPath, backupDir) } catch {}

  const epoch = Date.now()
  const short = sourceID.slice(0, 8)
  const id = `merge-${short}-${epoch}`
  const jPath = journalPath(backupDir, id)

  let journal: MergeJournal | undefined
  let backupMeta: MergeBackupMeta | undefined

  // snapshot of icon fields before transaction (read-only)
  let snapshotSourceIcons: ProjectIconFields | undefined
  let snapshotTargetIcons: ProjectIconFields | undefined

  // 1) logical backup
  try {
    const db = new Database(dbPath, { readonly: true })
    db.exec("PRAGMA busy_timeout = 5000")
    try {
      const source = projectRow(db, sourceID)
      if (!source) throw new Error("Projeto de origem não encontrado.")
      const target = projectRow(db, targetID)
      snapshotSourceIcons = iconFieldsOf(source)
      snapshotTargetIcons = iconFieldsOf(target)
      const moved = collectMoved(db, sourceID)
      const backup = buildLogicalBackup(db, source, targetID, epoch)
      backupMeta = writeBackup(backupDir, id, backup)
      journal = {
        version: 2,
        status: "prepared",
        source,
        targetID,
        createdAt: epoch,
        backupPath: backupMeta.file,
        backup: backupMeta,
        moved,
        addedToTarget: backup.addedToTarget,
        iconTransfer: backup.iconTransfer,
      }
    } finally {
      db.close()
    }
  } catch (cause) {
    // cleanup partial backup
    try { removeFile(backupPathFor(backupDir, id)) } catch {}
    return {
      ok: false,
      error: { type: "backup_failed", message: cause instanceof Error ? cause.message : String(cause) },
    }
  }

  // 2) journal prepared
  try {
    writeJournal(jPath, journal)
  } catch (cause) {
    try { removeFile(backupMeta.file) } catch {}
    return {
      ok: false,
      error: { type: "journal_failed", message: cause instanceof Error ? cause.message : String(cause) },
    }
  }

  // 3) transaction
  let db: Database | undefined
  try {
    db = new Database(dbPath)
    db.exec("PRAGMA busy_timeout = 5000")
    db.exec("BEGIN IMMEDIATE")

    try {
      if (!project(db, sourceID)) throw new Error("Projeto de origem não encontrado.")
      if (!project(db, targetID)) throw new Error("Projeto de destino não encontrado.")

      const curSource = projectRow(db, sourceID)
      const curTarget = projectRow(db, targetID)
      if (!curSource || !curTarget) throw new Error("Projeto não encontrado.")
      if (
        !iconFieldsEqual(iconFieldsOf(curSource), snapshotSourceIcons!) ||
        !iconFieldsEqual(iconFieldsOf(curTarget), snapshotTargetIcons!)
      ) {
        throw new Error("Ícone do projeto mudou durante a fusão; tente novamente.")
      }

      const moved = manifestCounts(journal.moved)

      for (const table of UPDATE_TABLES) {
        const expected = ({ session: moved.sessions, session_v2: moved.sessionsV2, permission: moved.permissions, automation: moved.automations } as any)[table] as number
        moveTableIds(db, table, sourceID, targetID, expected)
      }
      // optional tables
      moveTableIds(db, "artifact", sourceID, targetID, moved.artifacts)
      moveTableIds(db, "env_secret", sourceID, targetID, moved.envSecrets)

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

      if (journal.iconTransfer) {
        const updIcon = db
          .query("UPDATE project SET icon_url=?, icon_url_override=?, icon_color=? WHERE id=?")
          .run(
            journal.iconTransfer.after.icon_url,
            journal.iconTransfer.after.icon_url_override,
            journal.iconTransfer.after.icon_color,
            targetID,
          )
        if (updIcon.changes !== 1) {
          throw new Error(`project icon: esperado 1, atualizado ${updIcon.changes}.`)
        }
      }

      const removedProject = db.query("DELETE FROM project WHERE id = ?").run(sourceID)
      if (removedProject.changes !== 1) {
        throw new Error(`project: esperado 1, removido ${removedProject.changes}.`)
      }

      db.exec("COMMIT")

      // 4) journal committed
      try {
        writeJournal(jPath, { ...journal, status: "committed" })
      } catch {
        // commit already happened; reconcile will mark committed on next pass
      }

      // 5) retention
      try { retention(backupDir) } catch {}

      return { ok: true, moved, backupPath: backupMeta.file }
    } catch (cause) {
      try { db.exec("ROLLBACK") } catch {}
      // failure before commit: clean journal/backup partials
      try { removeFile(jPath) } catch {}
      try { removeFile(backupMeta.file) } catch {}
      return {
        ok: false,
        error: { type: "write_failed", message: cause instanceof Error ? cause.message : String(cause) },
      }
    }
  } catch (cause) {
    try { removeFile(jPath) } catch {}
    try { removeFile(backupMeta!.file) } catch {}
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

  ensureDir(backupDir)

  let db: Database | undefined
  try {
    if (existsSync(dbPath)) {
      db = new Database(dbPath, { readonly: true })
      db.exec("PRAGMA busy_timeout = 5000")
    }
  } catch {
    db = undefined
  }

  try {
    // reconcile prepared journals opportunistically
    try { reconcilePrepared(backupDir, db) } catch {}

    const entries: MergeEntry[] = []
    for (const name of readdirSync(backupDir)) {
      if (!JOURNAL_FILE.test(name)) continue
      const id = name.replace(/\.json$/, "")
      const parsed = readJournal(backupDir, id)
      if (!parsed) continue
      const { journal } = parsed
      const sourceExists = db ? !!project(db, journal.source.id) : false
      const target = db ? projectRow(db, journal.targetID) : null
      const status = journal.version === 2 ? (journal.status ?? "prepared") : "committed"
      const backupFile = journal.backup?.file || journal.backupPath
      const restorable = !!db && journal.undone !== true && !sourceExists && status === "committed"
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
        backupPath: backupFile,
        backupExists: existsSync(backupFile),
        undone: journal.undone === true,
        restorable,
        status: status as any,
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
  if (!ids.length) return 0
  if (!hasTable(db, table)) return 0
  let moved = 0
  for (const chunk of chunks(ids, 400)) {
    const placeholders = chunk.map(() => "?").join(", ")
    const result = db
      .query(`UPDATE "${table}" SET project_id = ? WHERE project_id = ? AND id IN (${placeholders})`)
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
  const status = journal.version === 2 ? (journal.status ?? "prepared") : "committed"
  if (status !== "committed" || journal.undone === true) {
    return { ok: false, error: { type: "write_failed", message: "Esta fusão não pode ser desfeita." } }
  }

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

      const sessions = moveBack(db, "session", journal.moved.session || [], sourceID, targetID)
      const sessionsV2 = moveBack(db, "session_v2", journal.moved.sessionV2 || [], sourceID, targetID)
      const permissions = moveBack(db, "permission", journal.moved.permission || [], sourceID, targetID)
      const automations = moveBack(db, "automation", journal.moved.automation || [], sourceID, targetID)
      moveBack(db, "artifact", journal.moved.artifact || [], sourceID, targetID)
      moveBack(db, "env_secret", journal.moved.envSecret || [], sourceID, targetID)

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

      if (journal.iconTransfer) {
        const targetRow = projectRow(db, targetID)
        const cur = iconFieldsOf(targetRow)
        if (iconFieldsEqual(cur, journal.iconTransfer.after)) {
          db.query("UPDATE project SET icon_url=?, icon_url_override=?, icon_color=? WHERE id=?").run(
            journal.iconTransfer.before.icon_url,
            journal.iconTransfer.before.icon_url_override,
            journal.iconTransfer.before.icon_color,
            targetID,
          )
        }
      }

      writeJournal(path, { ...journal, undone: true })
      journalWritten = true

      const restoredRow = projectRow(db, sourceID)
      if (!restoredRow) throw new Error("Projeto restaurado não encontrado.")

      db.exec("COMMIT")
      const backupFile = journal.backup?.file || journal.backupPath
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
        backupPath: backupFile,
      }
    } catch (cause) {
      try { db.exec("ROLLBACK") } catch {}
      if (journalWritten) {
        try { writeFileSync(path, raw) } catch {}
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

export function readLogicalBackup(file: string): LogicalBackup | null {
  try {
    const raw = readFileSync(file, "utf8")
    const data = JSON.parse(raw) as LogicalBackup
    if (!data || data.version !== 1) return null
    if (!data.source || !VALID_ID.test(data.source.id)) return null
    if (data.iconTransfer !== undefined) {
      if (!data.iconTransfer || typeof data.iconTransfer !== "object") return null
      const it = data.iconTransfer as { before?: unknown; after?: unknown }
      if (!isProjectIconFields(it.before) || !isProjectIconFields(it.after)) return null
    }
    return data
  } catch {
    return null
  }
}

export function restoreLogicalBackup(file: string, dbPath = databasePath()): { ok: true } | { ok: false; message: string } {
  const backup = readLogicalBackup(file)
  if (!backup) return { ok: false, message: "Backup inválido." }
  if (!existsSync(dbPath)) return { ok: false, message: "Banco não encontrado." }
  let db: Database | undefined
  try {
    db = new Database(dbPath)
    db.exec("PRAGMA busy_timeout = 5000")
    db.exec("BEGIN IMMEDIATE")
    try {
      const sourceID = backup.source.id
      if (project(db, sourceID)) throw new Error("Projeto de origem já existe.")
      const values = PROJECT_COLUMNS.map((column) => (backup.source as unknown as Record<string, unknown>)[column])
      db.query(`INSERT INTO project (${PROJECT_COLUMNS.join(", ")}) VALUES (${PROJECT_COLUMNS.map(() => "?").join(", ")})`).run(...values)

      const restoreRows = (table: string, rows: Row[]) => {
        if (!rows.length) return
        if (!hasTable(db!, table)) return
        const cols = tableColumns(db!, table)
        for (const row of rows) {
          const present = cols.filter((c) => Object.prototype.hasOwnProperty.call(row, c))
          if (!present.length) continue
          const id = (row as any).id
          if (id !== undefined && cols.includes("id")) {
            // move existing row back if it was moved to target
            const set = present.filter((c) => c !== "id").map((c) => '"' + c + '"=?').join(", ")
            if (set) {
              const params = present.filter((c) => c !== "id").map((c) => (row as any)[c])
              db!.query(`UPDATE "${table}" SET ${set} WHERE id = ?`).run(...params, id)
            }
            // insert if missing
            const sql = `INSERT OR IGNORE INTO "${table}" (${present.map((c) => '"' + c + '"').join(",")}) VALUES (${present.map(() => "?").join(",")})`
            db!.query(sql).run(...present.map((c) => (row as any)[c]))
          } else {
            const sql = `INSERT OR IGNORE INTO "${table}" (${present.map((c) => '"' + c + '"').join(",")}) VALUES (${present.map(() => "?").join(",")})`
            db!.query(sql).run(...present.map((c) => (row as any)[c]))
          }
        }
      }

      restoreRows("session", backup.tables.session || [])
      restoreRows("session_v2", backup.tables.session_v2 || [])
      restoreRows("permission", backup.tables.permission || [])
      restoreRows("automation", backup.tables.automation || [])
      // directory/worktree keyed by (project_id,directory)
      const restoreDirLike = (table: string, rows: Row[]) => {
        if (!rows.length || !hasTable(db!, table)) return
        for (const row of rows) {
          const dir = (row as any).directory
          if (!dir) continue
          // remove from target if it was added there
          db!.query(`DELETE FROM "${table}" WHERE project_id = ? AND directory = ?`).run(backup.targetID, dir)
          // insert back to source
          const cols = tableColumns(db!, table)
          const present = cols.filter((c) => Object.prototype.hasOwnProperty.call(row, c))
          const sql = `INSERT OR IGNORE INTO "${table}" (${present.map((c) => '"' + c + '"').join(",")}) VALUES (${present.map(() => "?").join(",")})`
          db!.query(sql).run(...present.map((c) => (row as any)[c]))
        }
      }
      restoreDirLike("project_directory", backup.tables.project_directory || [])
      restoreDirLike("worktree", backup.tables.worktree || [])
      if (backup.tables.artifact) restoreRows("artifact", backup.tables.artifact)
      // env_secret: backup has no value column by design; cannot restore secret values.

      // remove rows that were added to target (belong to source)
      for (const dir of backup.addedToTarget.directories || []) {
        db!.query("DELETE FROM project_directory WHERE project_id = ? AND directory = ?").run(backup.targetID, dir)
      }
      for (const dir of backup.addedToTarget.worktrees || []) {
        db!.query("DELETE FROM worktree WHERE project_id = ? AND directory = ?").run(backup.targetID, dir)
      }

      if (backup.iconTransfer) {
        const targetRow = projectRow(db!, backup.targetID)
        const cur = iconFieldsOf(targetRow)
        if (iconFieldsEqual(cur, backup.iconTransfer.after)) {
          db!.query("UPDATE project SET icon_url=?, icon_url_override=?, icon_color=? WHERE id=?").run(
            backup.iconTransfer.before.icon_url,
            backup.iconTransfer.before.icon_url_override,
            backup.iconTransfer.before.icon_color,
            backup.targetID,
          )
        }
      }

      db.exec("COMMIT")
      return { ok: true }
    } catch (cause) {
      try { db.exec("ROLLBACK") } catch {}
      return { ok: false, message: cause instanceof Error ? cause.message : String(cause) }
    }
  } catch (cause) {
    return { ok: false, message: cause instanceof Error ? cause.message : String(cause) }
  } finally {
    db?.close()
  }
}
