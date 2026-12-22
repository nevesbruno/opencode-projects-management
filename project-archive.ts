import { Database } from "bun:sqlite"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { ProjectInfo } from "./rpc"

export interface ProjectRecord {
  id: string
  worktree: string
  vcs: string | null
  name: string | null
  icon_url: string | null
  icon_color: string | null
  icon_url_override: string | null
  commands: string | null
  sandboxes: string
  time_created: number
  time_updated: number
  time_initialized: number | null
  time_active: number
  time_archived: number | null
}

export type ArchiveFailure =
  | { type: "invalid_id"; message: string; projectID: string }
  | { type: "database_missing"; message: string; path: string }
  | { type: "not_found"; message: string; projectID: string }
  | { type: "write_failed"; message: string }

export type ArchiveResult =
  | { ok: true; project: ProjectInfo; changes: number }
  | { ok: false; error: ArchiveFailure }

export type BatchArchiveFailure =
  | { type: "invalid_id"; message: string; projectID: string }
  | { type: "database_missing"; message: string; path: string }
  | { type: "write_failed"; message: string }

export type BatchArchiveResult =
  | { ok: true; updated: number }
  | { ok: false; error: BatchArchiveFailure }

const VALID_ID = /^(global|[0-9a-f]{40})$/

export function databasePath(): string {
  const data = process.env.XDG_DATA_HOME?.trim()
  if (data) return join(data, "opencode", "opencode.db")
  return join(homedir(), ".local", "share", "opencode", "opencode.db")
}

function parseSandboxes(raw: string): string[] {
  try {
    const value: unknown = JSON.parse(raw)
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []
  } catch {
    return []
  }
}

function parseCommands(raw: string | null): ProjectInfo["commands"] {
  if (!raw) return undefined
  try {
    const value: unknown = JSON.parse(raw)
    if (!value || typeof value !== "object") return undefined
    const start = (value as { start?: unknown }).start
    return typeof start === "string" ? { start } : undefined
  } catch {
    return undefined
  }
}

export function mapProject(row: ProjectRecord): ProjectInfo {
  const icon =
    row.icon_url || row.icon_url_override || row.icon_color
      ? {
          ...(row.icon_url ? { url: row.icon_url } : {}),
          ...(row.icon_url_override ? { override: row.icon_url_override } : {}),
          ...(row.icon_color ? { color: row.icon_color } : {}),
        }
      : undefined

  const commands = parseCommands(row.commands)

  return {
    id: row.id,
    canonical: row.worktree,
    ...(row.vcs ? { vcs: row.vcs } : {}),
    ...(row.name ? { name: row.name } : {}),
    ...(icon ? { icon } : {}),
    ...(commands ? { commands } : {}),
    time: {
      created: row.time_created,
      updated: row.time_updated,
      active: row.time_active,
      ...(row.time_archived !== null ? { archived: row.time_archived } : {}),
    },
    sandboxes: parseSandboxes(row.sandboxes),
  }
}

const SELECT = `SELECT id, worktree, vcs, name, icon_url, icon_color, icon_url_override,
  commands, sandboxes, time_created, time_updated, time_active, time_archived
  FROM project WHERE id = ?`

export function setProjectArchived(projectID: string, archived: boolean, dbPath = databasePath()): ArchiveResult {
  if (!VALID_ID.test(projectID)) {
    return { ok: false, error: { type: "invalid_id", message: "ID de projeto inválido.", projectID } }
  }

  if (!existsSync(dbPath)) {
    return { ok: false, error: { type: "database_missing", message: "Banco de dados não encontrado.", path: dbPath } }
  }

  let db: Database | undefined

  try {
    db = new Database(dbPath)
    db.exec("PRAGMA busy_timeout = 5000")
    db.exec("BEGIN IMMEDIATE")

    try {
      const now = Date.now()
      const update = db
        .query("UPDATE project SET time_archived = ?, time_updated = ? WHERE id = ?")
        .run(archived ? now : null, now, projectID)

      if (update.changes !== 1) {
        db.exec("ROLLBACK")
        return {
          ok: false,
          error: { type: "not_found", message: "Projeto não encontrado.", projectID },
        }
      }

      const row = db.query<ProjectRecord>(SELECT).get(projectID)
      if (!row) {
        db.exec("ROLLBACK")
        return {
          ok: false,
          error: { type: "not_found", message: "Projeto não encontrado após a atualização.", projectID },
        }
      }

      db.exec("COMMIT")
      return { ok: true, project: mapProject(row), changes: update.changes }
    } catch (cause) {
      try {
        db.exec("ROLLBACK")
      } catch {
        // The transaction may already be closed.
      }
      throw cause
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

export function setProjectsArchived(
  projectIDs: readonly string[],
  archived: boolean,
  dbPath = databasePath(),
): BatchArchiveResult {
  for (const projectID of projectIDs) {
    if (!VALID_ID.test(projectID)) {
      return { ok: false, error: { type: "invalid_id", message: "ID de projeto inválido.", projectID } }
    }
  }

  const ids = [...new Set(projectIDs)]
  if (ids.length === 0) return { ok: true, updated: 0 }

  if (!existsSync(dbPath)) {
    return { ok: false, error: { type: "database_missing", message: "Banco de dados não encontrado.", path: dbPath } }
  }

  let db: Database | undefined

  try {
    db = new Database(dbPath)
    db.exec("PRAGMA busy_timeout = 5000")
    db.exec("BEGIN IMMEDIATE")

    try {
      const now = Date.now()
      const update = db.query("UPDATE project SET time_archived = ?, time_updated = ? WHERE id = ?")
      for (const projectID of ids) {
        const result = update.run(archived ? now : null, now, projectID)
        if (result.changes !== 1) {
          throw new Error(`Projeto não encontrado: ${projectID}`)
        }
      }

      db.exec("COMMIT")
      return { ok: true, updated: ids.length }
    } catch (cause) {
      try {
        db.exec("ROLLBACK")
      } catch {
        // The transaction may already be closed.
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
