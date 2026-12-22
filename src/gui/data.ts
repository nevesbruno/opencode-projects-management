import type { OpenCodeClient } from "@opencode/client/promise"
import type { Project, SessionInfo } from "@opencode/client/promise"

export interface Metrics {
  sessions: number
  cost: number
  last: number
}

export interface ProjectRow {
  project: Project
  metrics: Metrics
}

export type SessionsByProject = Map<string, SessionInfo[]>

export interface ProjectData {
  rows: ProjectRow[]
  sessionsByProject: SessionsByProject
}

const EMPTY: Metrics = { sessions: 0, cost: 0, last: 0 }

async function allSessions(client: OpenCodeClient, signal: AbortSignal): Promise<SessionInfo[]> {
  const sessions: SessionInfo[] = []

  for (const archived of [false, true]) {
    let cursor: string | undefined
    for (let page = 0; page < 40; page++) {
      const result = await client.session.list({ limit: 500, order: "desc", archived, cursor }, { signal })
      sessions.push(...result.data)
      const next = result.cursor.next ?? undefined
      if (!next || result.data.length === 0 || next === cursor) break
      cursor = next
    }
  }

  return sessions
}

export async function loadRows(client: OpenCodeClient, signal: AbortSignal): Promise<ProjectData> {
  const [projects, sessions] = await Promise.all([client.project.list({ archived: true }, { signal }), allSessions(client, signal)])

  const metrics = new Map<string, Metrics>()
  const sessionsByProject: SessionsByProject = new Map()

  for (const session of sessions) {
    const entry = metrics.get(session.projectID) ?? { ...EMPTY }
    entry.sessions += 1
    entry.cost += session.cost ?? 0
    entry.last = Math.max(entry.last, session.time.updated ?? 0)
    metrics.set(session.projectID, entry)

    const bucket = sessionsByProject.get(session.projectID)
    if (bucket) bucket.push(session)
    else sessionsByProject.set(session.projectID, [session])
  }

  for (const bucket of sessionsByProject.values()) {
    bucket.sort((a, b) => (b.time.updated ?? 0) - (a.time.updated ?? 0))
  }

  return {
    rows: projects.map((project) => ({
      project,
      metrics: metrics.get(project.id) ?? { ...EMPTY },
    })),
    sessionsByProject,
  }
}

export function displayName(project: { name?: string; canonical: string }): string {
  if (project.name && project.name.trim()) return project.name.trim()
  const clean = project.canonical.replace(/\/+$/, "")
  if (!clean) return "/"
  return clean.slice(clean.lastIndexOf("/") + 1) || clean
}

export function isCatchAll(project: Project, home: string): boolean {
  const path = project.canonical.replace(/\/+$/, "") || "/"
  const catchAll = new Set(["/", "~", "/tmp", "/tmp/opencode"])
  if (home) catchAll.add(home.replace(/\/+$/, "") || "/")
  return catchAll.has(path)
}

export function isStopped(last: number, now = Date.now()): boolean {
  return last > 0 && now - last > 60 * 24 * 60 * 60 * 1000
}

export function isArchived(project: Project): boolean {
  return typeof project.time.archived === "number"
}

export function lastActivity(project: Project, metrics: Metrics): number {
  return metrics.last || project.time.active || project.time.updated || 0
}

export function formatCost(cost: number): string {
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cost)
}

export function formatSessions(count: number): string {
  return count === 1 ? "1 sessão" : `${count} sessões`
}

export function formatRelative(timestamp: number, now = Date.now()): string {
  if (!timestamp) return "sem atividade"
  const diff = Math.max(0, now - timestamp)
  if (diff < 60_000) return "agora"

  const minutes = Math.floor(diff / 60_000)
  if (minutes < 60) return minutes === 1 ? "há 1 min" : `há ${minutes} min`

  const hours = Math.floor(minutes / 60)
  if (hours < 24) return hours === 1 ? "há 1 h" : `há ${hours} h`

  const days = Math.floor(hours / 24)
  if (days < 30) return days === 1 ? "há 1 dia" : `há ${days} dias`

  const months = Math.floor(days / 30)
  if (months < 12) return months === 1 ? "há 1 mês" : `há ${months} meses`

  const years = Math.floor(months / 12)
  return years === 1 ? "há 1 ano" : `há ${years} anos`
}

export function formatFullDate(timestamp: number): string {
  if (!timestamp) return "Sem atividade registrada"
  return new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" }).format(new Date(timestamp))
}
