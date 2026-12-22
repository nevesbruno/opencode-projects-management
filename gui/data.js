"use strict";

const EMPTY = { sessions: 0, cost: 0, last: 0 };
const DAY = 24 * 60 * 60 * 1000;

function displayName(project) {
  if (project.name && project.name.trim()) return project.name.trim();
  const clean = String(project.canonical || "").replace(/\/+$/, "");
  if (!clean) return "/";
  return clean.slice(clean.lastIndexOf("/") + 1) || clean;
}

function isCatchAll(project, home) {
  const path = String(project.canonical || "").replace(/\/+$/, "") || "/";
  const catchAll = new Set(["/", "~", "/tmp", "/tmp/opencode"]);
  if (home) catchAll.add(String(home).replace(/\/+$/, "") || "/");
  return catchAll.has(path);
}

function isStopped(last, now) {
  const current = now === undefined ? Date.now() : now;
  return last > 0 && current - last > 60 * DAY;
}

function isArchived(project) {
  return !!(project.time && typeof project.time.archived === "number");
}

function lastActivity(project, metrics) {
  const time = project.time || {};
  return metrics.last || time.active || time.updated || 0;
}

function pad2(value) {
  return value < 10 ? "0" + value : String(value);
}

function formatCost(cost) {
  const value = Number(cost) || 0;
  const fixed = Math.abs(value).toFixed(2).split(".");
  const whole = fixed[0].replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  return (value < 0 ? "-US$ " : "US$ ") + whole + "," + fixed[1];
}

function formatSessions(count) {
  return count === 1 ? "1 sessão" : (count || 0) + " sessões";
}

function formatRelative(timestamp, now) {
  if (!timestamp) return "sem atividade";
  const current = now === undefined ? Date.now() : now;
  const diff = Math.max(0, current - timestamp);
  if (diff < 60000) return "agora";
  const minutes = Math.floor(diff / 60000);
  if (minutes < 60) return minutes === 1 ? "há 1 min" : "há " + minutes + " min";
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return hours === 1 ? "há 1 h" : "há " + hours + " h";
  const days = Math.floor(hours / 24);
  if (days < 30) return days === 1 ? "há 1 dia" : "há " + days + " dias";
  const months = Math.floor(days / 30);
  if (months < 12) return months === 1 ? "há 1 mês" : "há " + months + " meses";
  const years = Math.floor(months / 12);
  return years === 1 ? "há 1 ano" : "há " + years + " anos";
}

function formatFullDate(timestamp) {
  if (!timestamp) return "Sem atividade registrada";
  const date = new Date(timestamp);
  return pad2(date.getDate()) + "/" + pad2(date.getMonth() + 1) + "/" + date.getFullYear() + " " + pad2(date.getHours()) + ":" + pad2(date.getMinutes());
}

function monthKey(date) {
  return date.getFullYear() + "-" + date.getMonth();
}

const MONTH_NAMES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"];

function monthLabel(date) {
  return MONTH_NAMES[date.getMonth()] + " de " + date.getFullYear();
}

function activityMonths(sessions, now) {
  const reference = now || new Date();
  const counts = new Map();
  for (const session of sessions) {
    const updated = session.time && session.time.updated ? session.time.updated : 0;
    if (!updated) continue;
    const key = monthKey(new Date(updated));
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const out = [];
  for (let index = 0; index < 12; index++) {
    const date = new Date(reference.getFullYear(), reference.getMonth() - 11 + index, 1);
    const key = monthKey(date);
    out.push({ key, label: monthLabel(date), count: counts.get(key) || 0 });
  }
  return out;
}

function buildData(projects, sessions) {
  const metrics = new Map();
  const sessionsByProject = new Map();

  for (const session of sessions) {
    if (!session || !session.projectID) continue;
    const entry = metrics.get(session.projectID) || { sessions: 0, cost: 0, last: 0 };
    entry.sessions += 1;
    entry.cost += session.cost || 0;
    const updated = session.time && session.time.updated ? session.time.updated : 0;
    entry.last = Math.max(entry.last, updated);
    metrics.set(session.projectID, entry);

    const bucket = sessionsByProject.get(session.projectID);
    if (bucket) bucket.push(session);
    else sessionsByProject.set(session.projectID, [session]);
  }

  for (const bucket of sessionsByProject.values()) {
    bucket.sort((a, b) => ((b.time && b.time.updated) || 0) - ((a.time && a.time.updated) || 0));
  }

  const rows = (projects || []).map((project) => ({
    project,
    metrics: metrics.get(project.id) || { sessions: 0, cost: 0, last: 0 },
  }));

  return { rows, sessionsByProject };
}

module.exports = {
  EMPTY,
  displayName,
  isCatchAll,
  isStopped,
  isArchived,
  lastActivity,
  formatCost,
  formatSessions,
  formatRelative,
  formatFullDate,
  monthKey,
  monthLabel,
  activityMonths,
  buildData,
};
