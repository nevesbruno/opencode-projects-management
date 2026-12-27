"use strict";

const data = require("./data");

const NONE_KEY = "none";

const FILTERS = [
  { key: "all", label: "Todos" },
  { key: "duplicates", label: "Duplicados" },
  { key: "stopped", label: "Parados" },
  { key: "archived", label: "Arquivados" },
  { key: "catchall", label: "Catch-all" },
  { key: "nogroup", label: "Sem grupo" },
];

function createPage(app) {
  const uiBase = require("@opencode/ui");

  function cleanChildren(children) {
    if (!Array.isArray(children)) return children;
    const out = [];
    for (const item of children) {
      if (item === null || item === undefined) continue;
      if (Array.isArray(item)) out.push.apply(out, cleanChildren(item));
      else out.push(item);
    }
    return out;
  }

  const ui = Object.create(uiBase);
  ["col", "row", "box", "frame", "tooltip"].forEach(function (name) {
    ui[name] = function (props, children) {
      return uiBase[name](props, cleanChildren(children));
    };
  });

  function lastOf(row) {
    return data.lastActivity(row.project, row.metrics);
  }

  function duplicateSet() {
    const counts = new Map();
    for (const row of app.state.rows) {
      counts.set(row.project.canonical, (counts.get(row.project.canonical) || 0) + 1);
    }
    const set = new Set();
    counts.forEach(function (count, canonical) {
      if (count > 1) set.add(canonical);
    });
    return set;
  }

  function matches(row, text) {
    if (!text) return true;
    const needle = text.toLowerCase();
    const name = data.displayName(row.project).toLowerCase();
    const canonical = String(row.project.canonical || "").toLowerCase();
    const id = String(row.project.id || "").toLowerCase();
    return name.indexOf(needle) >= 0 || canonical.indexOf(needle) >= 0 || id.indexOf(needle) >= 0;
  }

  function visibleRows() {
    const prefs = app.readPrefs();
    const text = app.editors.search.Text().trim();
    const dups = duplicateSet();
    const home = app.state.home;
    const filter = app.state.filter;
    const out = [];
    for (const row of app.state.rows) {
      const archived = data.isArchived(row.project);
      const last = lastOf(row);
      const stopped = !archived && data.isStopped(last);
      const catchAll = data.isCatchAll(row.project, home);
      const group = prefs.groups[row.project.id] || "";
      if (filter === "archived") {
        if (!archived) continue;
      } else if (filter === "duplicates") {
        if (!dups.has(row.project.canonical)) continue;
      } else if (filter === "stopped") {
        if (!stopped) continue;
      } else if (filter === "catchall") {
        if (!catchAll) continue;
      } else if (filter === "nogroup") {
        if (group) continue;
      } else if (archived && !prefs.showArchived) {
        continue;
      }
      if (!matches(row, text)) continue;
      out.push({ row: row, archived: archived, stopped: stopped, catchAll: catchAll, group: group, last: last });
    }
    out.sort(function (a, b) {
      return b.last - a.last;
    });
    return out;
  }

  function groupItems(items, prefs) {
    const map = new Map();
    for (const item of items) {
      const key = item.group || NONE_KEY;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(item);
    }
    const order = [];
    for (const name of prefs.names) {
      if (map.has(name)) order.push(name);
    }
    const rest = Array.from(map.keys()).filter(function (key) {
      return key !== NONE_KEY && order.indexOf(key) < 0;
    });
    rest.sort(function (a, b) {
      const left = String(a).toLowerCase();
      const right = String(b).toLowerCase();
      return left < right ? -1 : left > right ? 1 : 0;
    });
    order.push.apply(order, rest);
    if (map.has(NONE_KEY)) order.push(NONE_KEY);
    return order.map(function (key) {
      return { key: key, name: key === NONE_KEY ? "Sem grupo" : key, items: map.get(key) };
    });
  }

  function entries() {
    const prefs = app.readPrefs();
    const items = visibleRows();
    if (!prefs.grouped) {
      return items.map(function (item) {
        return { kind: "row", item: item };
      });
    }
    const out = [];
    for (const group of groupItems(items, prefs)) {
      out.push({ kind: "group", group: group });
      if (prefs.collapsed.indexOf("g:" + group.key) >= 0) continue;
      for (const item of group.items) out.push({ kind: "row", item: item });
    }
    return out;
  }

  function rowVersion(item) {
    const project = item.row.project;
    const time = project.time || {};
    const expanded = app.state.expandedID === project.id;
    return [
      project.id,
      time.updated || 0,
      time.archived || 0,
      project.name || "",
      project.icon && project.icon.color ? project.icon.color : "",
      expanded ? "e" + app.state.sessionLimit + ":" + app.editors.sessionSearch.Version() : "",
      app.state.selected.has(project.id) ? "s" : "",
      app.state.talking === project.id ? "t" : "",
      app.state.copiedId === project.id ? "c" : "",
    ].join(":");
  }

  function entryVersion(entry) {
    if (entry.kind === "group") {
      const collapsed = app.readPrefs().collapsed.indexOf("g:" + entry.group.key) >= 0;
      return "g:" + entry.group.key + ":" + entry.group.items.length + ":" + collapsed;
    }
    return rowVersion(entry.item);
  }

  function entryKey(entry) {
    if (entry.kind === "group") return "group:" + entry.group.key;
    return "row:" + entry.item.row.project.id;
  }

  function metric(label, value, color) {
    return ui.col({ gap: 2 }, [
      ui.text(String(value), { size: 16, weight: "semibold", color: color || "text-strong", tabular: true }),
      ui.text(label, { size: 10, color: "text-faint" }),
    ]);
  }

  function badgesFor(item, dups) {
    const out = [];
    if (dups.has(item.row.project.canonical)) out.push(ui.badge({ text: "Duplicado", variant: "warning" }));
    if (item.catchAll) out.push(ui.badge({ text: "Catch-all", variant: "subtle" }));
    if (item.archived) out.push(ui.badge({ text: "Arquivado", variant: "neutral" }));
    if (item.stopped) out.push(ui.badge({ text: "Parado", variant: "danger" }));
    return out;
  }

  function smallButton(view, label, icon, onPress, extra) {
    return ui.button(Object.assign({
      text: label,
      icon: icon,
      size: "small",
      variant: "ghost-muted",
      onPress: view.Handler(onPress),
    }, extra || {}));
  }

  function groupOptions(prefs) {
    const names = prefs.names.slice();
    const seen = new Set(names);
    for (const key of Object.keys(prefs.groups)) {
      const name = prefs.groups[key];
      if (name && !seen.has(name)) {
        seen.add(name);
        names.push(name);
      }
    }
    const options = [{ value: "", label: "Sem grupo" }];
    for (const name of names) options.push({ value: name, label: name });
    return options;
  }

  function renderGroup(view, group) {
    const prefs = app.readPrefs();
    const collapsed = prefs.collapsed.indexOf("g:" + group.key) >= 0;
    return ui.row({ w: "full", gap: 8, align: "center", pad: 4 }, [
      ui.box({ grow: 1, onPress: view.Handler(function () { app.toggleGroup("g:" + group.key); }) }, [
        ui.row({ gap: 6, align: "center" }, [
          ui.icon(collapsed ? "chevron-right" : "chevron-down", { size: 12, color: "text-weak" }),
          ui.text(group.name, { size: 12, weight: "semibold", color: "text-weak" }),
          ui.badge({ text: String(group.items.length), variant: "subtle" }),
        ]),
      ]),
      group.key !== NONE_KEY
        ? ui.iconButton({ icon: "pencil-line", size: "small", variant: "ghost-muted", onPress: view.Handler(function () { app.renameGroup(group.key); }) })
        : null,
    ]);
  }

  function renderSessions(view, item) {
    const all = app.state.sessionsByProject.get(item.row.project.id) || [];
    const query = app.editors.sessionSearch.Text().trim().toLowerCase();
    const filtered = query
      ? all.filter(function (session) {
          const title = String(session.title || "").toLowerCase();
          return title.indexOf(query) >= 0 || String(session.id).toLowerCase().indexOf(query) >= 0;
        })
      : all;
    const limit = app.state.sessionLimit || 20;
    const shown = filtered.slice(0, limit);

    const months = data.activityMonths(all);
    let max = 1;
    for (const month of months) max = Math.max(max, month.count);
    const chart = ui.row({ gap: 6, align: "end", h: 56 }, months.map(function (month) {
      const height = month.count ? Math.max(3, Math.round((month.count / max) * 40)) : 2;
      return ui.col({ gap: 2, align: "center", justify: "end" }, [
        ui.box({ w: 14, h: height, fill: month.count ? "accent" : "surface-3", radius: 2 }),
        ui.text(month.label.slice(0, 3), { size: 9, color: "text-faint" }),
      ]);
    }));

    const groups = [];
    const map = new Map();
    for (const session of shown) {
      const updated = session.time && session.time.updated ? session.time.updated : 0;
      const label = updated ? data.monthLabel(new Date(updated)) : "Sem data";
      if (!map.has(label)) {
        map.set(label, []);
        groups.push(label);
      }
      map.get(label).push(session);
    }

    const rows = [];
    for (const label of groups) {
      rows.push(ui.text(label, { size: 11, weight: "semibold", color: "text-weak" }));
      for (const session of map.get(label)) {
        rows.push(ui.row({ w: "full", gap: 8, align: "center" }, [
          ui.text(session.title || "(sem título)", { size: 12, grow: 1, truncate: true }),
          ui.text(data.formatCost(session.cost || 0), { size: 10, color: "text-faint", tabular: true }),
          ui.iconButton({ icon: "copy", size: "small", variant: "ghost-muted", onPress: view.Handler(function () { app.copyText(session.id); }) }),
          ui.iconButton({ icon: "arrow-up-right", size: "small", variant: "ghost-muted", onPress: view.Handler(function () { app.openSession(session); }) }),
        ]));
      }
    }

    const total = all.reduce(function (sum, session) { return sum + (session.cost || 0); }, 0);

    return ui.col({ w: "full", gap: 10, pad: 12, fill: "surface-2", radius: 6 }, [
      ui.row({ gap: 12, wrap: true, align: "center" }, [
        ui.text(data.formatSessions(all.length), { size: 11, weight: "semibold" }),
        ui.text(data.formatCost(total), { size: 11, color: "text-weak", tabular: true }),
        ui.text("Atividade em 12 meses", { size: 11, color: "text-faint" }),
      ]),
      chart,
      ui.field({ editor: app.editors.sessionSearch, placeholder: "Buscar sessões", size: "small", clearable: true }),
    ].concat(rows).concat([
      filtered.length > shown.length
        ? ui.button({ text: "Mostrar mais (" + (filtered.length - shown.length) + ")", size: "small", variant: "ghost-muted", onPress: view.Handler(function () { app.moreSessions(); }) })
        : null,
      all.length === 0 ? ui.text("Nenhuma sessão encontrada para este projeto.", { size: 11, color: "text-faint" }) : null,
    ]));
  }

  function renderCard(view, item) {
    const project = item.row.project;
    const dups = duplicateSet();
    const expanded = app.state.expandedID === project.id;
    const selected = app.state.selected.has(project.id);
    const talking = app.state.talking === project.id;

    const actions = ui.row({ gap: 4, wrap: true, align: "center" }, [
      smallButton(view, "Renomear", "pencil-line", function () { app.rename(item.row); }),
      smallButton(view, "Caminho", "link", function () { app.openPath(item.row); }),
      smallButton(view, "Cor", "dot-grid", function () { app.openColor(item.row); }),
      smallButton(view, app.state.copiedId === project.id ? "Copiado" : "Copiar", app.state.copiedId === project.id ? "check" : "copy", function () { app.copyText(project.id); }),
      smallButton(view, item.archived ? "Desarquivar" : "Arquivar", item.archived ? "outline-undo" : "archive", function () { app.archive(item.row, !item.archived); }),
      dups.has(project.canonical)
        ? smallButton(view, "Fundir", "outline-dots", function () { app.openMerge(item.row); })
        : null,
      smallButton(view, talking ? "Abrindo…" : "Falar sobre", "comment", function () { app.talkAbout(item.row); }, { disabled: talking }),
    ].filter(Boolean));

    return ui.frame({ w: "full", direction: "col", gap: 8, pad: 10, radius: 8, border: "border-weak", borderWidth: 1, fill: selected ? "surface-selected" : "surface-1" }, [
      ui.row({ w: "full", gap: 10, align: "center" }, [
        ui.checkbox({ text: "", checked: selected, onChange: view.Handler(function () { app.toggleSelect(project.id); }) }),
        ui.box({ grow: 1, onPress: view.Handler(function () { app.setExpanded(project.id); }) }, [
          ui.col({ gap: 3 }, [
            ui.row({ gap: 8, align: "center", wrap: true }, [
              ui.icon(expanded ? "chevron-down" : "chevron-right", { size: 12, color: "text-weak" }),
              ui.icon("folder", { size: 14, color: project.icon && project.icon.color ? "accent" : "icon-weak" }),
              ui.text(data.displayName(project), { size: 13, weight: "semibold", color: "text-strong" }),
            ].concat(badgesFor(item, dups))),
            ui.tooltip({}, [
              ui.text(project.canonical, { size: 11, color: "text-weak", truncate: true }),
              ui.text(project.canonical, { size: 11 }),
            ]),
            ui.row({ gap: 12, wrap: true, align: "center" }, [
              ui.text(data.formatSessions(item.row.metrics.sessions), { size: 11, color: "text-weak" }),
              ui.text(data.formatCost(item.row.metrics.cost), { size: 11, color: "text-weak", tabular: true }),
              ui.text(item.last ? data.formatFullDate(item.last) : "sem atividade", { size: 11, color: "text-faint" }),
            ]),
          ]),
        ]),
        ui.text(data.formatRelative(item.last), { size: 11, color: "text-faint" }),
      ]),
      actions,
      expanded ? renderSessions(view, item) : null,
    ]);
  }

  function mergeLabel(entry) {
    const source = entry.sourceName || (entry.source && (entry.source.name || entry.source.canonical)) || entry.sourceID || entry.from || "";
    const target = entry.targetName || (entry.target && (entry.target.name || entry.target.canonical)) || entry.targetID || entry.to || "";
    if (source || target) return String(source) + " → " + String(target);
    return entry.label || entry.name || entry.id || "Fusão";
  }

  function mergeDate(entry) {
    let value = entry.createdAt || entry.at || entry.time;
    if (value && typeof value === "object") value = value.created || value.updated;
    if (typeof value !== "number" || !value) return entry.id ? "Id " + entry.id : "";
    return data.formatFullDate(value);
  }

  function jobStatusLabel(status) {
    if (status === "queued") return "Na fila";
    if (status === "running") return "Fundindo";
    if (status === "done") return "Concluída";
    if (status === "failed") return "Falhou";
    if (status === "cancelled") return "Cancelada";
    return String(status || "");
  }

  function jobStatusColor(status) {
    if (status === "queued") return "text-weak";
    if (status === "running") return "status-warning";
    if (status === "done") return "status-success";
    if (status === "failed") return "status-danger";
    if (status === "cancelled") return "text-faint";
    return "text-weak";
  }

  function renderJobs(view) {
    const jobs = app.state.jobs || [];
    if (!jobs.length && !app.state.jobsError) return null;
    return ui.col({ w: "full", gap: 8 }, [
      ui.row({ gap: 6, align: "center" }, [
        ui.icon("list", { size: 12, color: "text-weak" }),
        ui.text("Fila de fusões", { size: 12, weight: "semibold", color: "text-weak" }),
        ui.badge({ text: String(jobs.length), variant: "subtle" }),
        jobs.some(function (j) { return j.status === "queued" || j.status === "running"; })
          ? ui.row({ gap: 6, align: "center" }, [ui.loader({}), ui.text("Processando", { size: 10, color: "text-faint" })])
          : null,
      ]),
      app.state.jobsError ? ui.text(app.state.jobsError, { size: 11, color: "status-danger" }) : null,
      ui.col({ w: "full", gap: 4 }, jobs.map(function (job) {
        const label = (job.sourceName || job.sourceID || "") + " → " + (job.targetName || job.targetID || "");
        const when = job.finishedAt || job.startedAt || job.createdAt;
        return ui.row({ w: "full", gap: 8, align: "center", pad: 6, fill: "surface-1", radius: 6 }, [
          ui.icon(job.status === "running" ? "loader" : (job.status === "done" ? "check" : (job.status === "failed" ? "circle-x" : (job.status === "cancelled" ? "circle-x" : "clock"))), { size: 12, color: jobStatusColor(job.status) }),
          ui.col({ grow: 1, gap: 2 }, [
            ui.text(label, { size: 11, weight: "semibold", truncate: true }),
            ui.row({ gap: 8, wrap: true, align: "center" }, [
              ui.text(jobStatusLabel(job.status), { size: 10, color: jobStatusColor(job.status) }),
              when ? ui.text(data.formatFullDate(when), { size: 10, color: "text-faint" }) : null,
            ]),
            job.status === "failed" && job.error ? ui.text(String(job.error), { size: 10, color: "status-danger" }) : null,
          ]),
          job.status === "queued"
            ? ui.button({ text: "Cancelar", size: "small", variant: "ghost-muted", onPress: view.Handler(function () { app.cancelMergeJob(job.id); }) })
            : null,
        ]);
      })),
    ]);
  }

  function renderMergesBody(view) {
    if (app.state.mergesLoading) {
      return ui.row({ gap: 8, align: "center" }, [ui.loader({}), ui.text("Carregando fusões…", { size: 11, color: "text-weak" })]);
    }
    if (app.state.mergesError) return ui.text(app.state.mergesError, { size: 11, color: "status-danger" });
    if (app.state.merges.length === 0) return ui.text("Nenhuma fusão registrada", { size: 11, color: "text-faint" });
    return ui.col({ w: "full", gap: 4 }, app.state.merges.map(function (entry) {
      const restorable = entry.restorable !== false && !entry.undone && !entry.restoredAt;
      return ui.row({ w: "full", gap: 8, align: "center", pad: 6, fill: "surface-1", radius: 6 }, [
        ui.icon("outline-undo", { size: 12, color: "text-faint" }),
        ui.col({ grow: 1, gap: 2 }, [
          ui.text(mergeLabel(entry), { size: 11, weight: "semibold", truncate: true }),
          ui.text(mergeDate(entry), { size: 10, color: "text-faint" }),
        ]),
        ui.button({ text: "Desfazer", size: "small", variant: "ghost-muted", disabled: !restorable, onPress: view.Handler(function () { app.undoMerge(entry); }) }),
      ]);
    }));
  }

  function renderMerges(view) {
    return ui.col({ w: "full", gap: 8 }, [
      ui.box({ w: "full", onPress: view.Handler(function () { app.toggleMerges(); }) }, [
        ui.row({ gap: 6, align: "center" }, [
          ui.icon(app.state.mergesOpen ? "chevron-down" : "chevron-right", { size: 12, color: "text-weak" }),
          ui.text("Fusões", { size: 12, weight: "semibold", color: "text-weak" }),
          ui.badge({ text: String(app.state.merges.length), variant: "subtle" }),
        ]),
      ]),
      app.state.mergesOpen ? renderMergesBody(view) : null,
    ]);
  }

  function build(view, props) {
    app.ensureLoaded();
    const prefs = app.readPrefs();
    const rows = app.state.rows;
    const dups = duplicateSet();
    const home = app.state.home;
    const archivedCount = rows.filter(function (row) { return data.isArchived(row.project); }).length;
    const stoppedCount = rows.filter(function (row) {
      return !data.isArchived(row.project) && data.isStopped(lastOf(row));
    }).length;
    const dupCount = rows.filter(function (row) { return dups.has(row.project.canonical); }).length;
    const cost = rows.reduce(function (sum, row) { return sum + row.metrics.cost; }, 0);
    const list = entries();
    const selectedIDs = Array.from(app.state.selected);

    const header = ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
      ui.text("Manutenção de projetos", { size: 16, weight: "semibold", grow: 1 }),
      ui.switch({ key: "switch-archived", checked: prefs.showArchived, onChange: view.Handler(function (ev) {
        app.mutatePrefs(function (draft) { draft.showArchived = !!ev.checked; });
      }) }),
      ui.text("Mostrar arquivados", { size: 11, color: "text-weak" }),
      ui.switch({ key: "switch-grouped", checked: prefs.grouped, onChange: view.Handler(function (ev) { app.setGrouped(ev.checked); }) }),
      ui.text("Agrupar", { size: 11, color: "text-weak" }),
      ui.button({ text: "Atualizar", size: "small", variant: "ghost-muted", icon: "refresh", loading: app.state.loading, onPress: view.Handler(function () { app.refresh(); }) }),
    ]);

    const search = ui.field({ editor: app.editors.search, placeholder: "Buscar por nome, caminho ou id", clearable: true });

    const summary = ui.row({ gap: 20, wrap: true, align: "center" }, [
      metric("projetos ativos", Math.max(0, rows.length - archivedCount)),
      metric("duplicados", dupCount, dupCount ? "status-warning" : undefined),
      metric("parados", stoppedCount),
      metric("arquivados", archivedCount),
      metric("custo acumulado", data.formatCost(cost)),
    ]);

    const counts = {
      all: prefs.showArchived ? rows.length : Math.max(0, rows.length - archivedCount),
      duplicates: dupCount,
      stopped: stoppedCount,
      archived: archivedCount,
      catchall: rows.filter(function (row) { return data.isCatchAll(row.project, home); }).length,
      nogroup: rows.filter(function (row) { return !prefs.groups[row.project.id]; }).length,
    };

    const chips = ui.row({ gap: 6, wrap: true }, FILTERS.map(function (filter) {
      return ui.button({
        text: filter.label + " · " + counts[filter.key],
        size: "small",
        variant: app.state.filter === filter.key ? "contrast" : "ghost-muted",
        onPress: view.Handler(function () { app.setFilter(filter.key); }),
      });
    }));

    const bulk = selectedIDs.length > 0
      ? ui.frame({ direction: "row", w: "full", gap: 8, align: "center", pad: 8, radius: 6, border: "border-weak", fill: "surface-2", wrap: true }, [
          ui.text(selectedIDs.length === 1 ? "1 selecionado" : selectedIDs.length + " selecionados", { size: 11, weight: "semibold" }),
          ui.button({ text: "Arquivar", size: "small", variant: "ghost-muted", icon: "archive", onPress: view.Handler(function () { app.archiveMany(selectedIDs, true); }) }),
          ui.button({ text: "Desarquivar", size: "small", variant: "ghost-muted", icon: "outline-undo", onPress: view.Handler(function () { app.archiveMany(selectedIDs, false); }) }),
          ui.select({ value: app.state.bulkGroup, placeholder: "Grupo", options: groupOptions(prefs), onChange: view.Handler(function (ev) { app.setBulkGroup(ev.value); }) }),
          ui.button({ text: "Atribuir", size: "small", variant: "ghost-muted", onPress: view.Handler(function () { app.bulkAssign(app.state.bulkGroup); }) }),
          ui.button({ text: "Limpar", size: "small", variant: "ghost", onPress: view.Handler(function () { app.clearSelection(); }) }),
        ])
      : null;

    const tools = ui.row({ w: "full", gap: 8, align: "center", wrap: true }, [
      ui.checkbox({
        text: "Selecionar todos",
        checked: rows.length > 0 && selectedIDs.length === rows.length,
        indeterminate: selectedIDs.length > 0 && selectedIDs.length < rows.length,
        onChange: view.Handler(function () {
          const all = rows.length > 0 && app.state.selected.size === rows.length;
          app.state.selected = all ? new Set() : new Set(rows.map(function (row) { return row.project.id; }));
          app.state.bulkGroup = "";
          app.changed.Fire();
        }),
      }),
      ui.spacer(),
      ui.field({ editor: app.editors.newGroup, placeholder: "Novo grupo", size: "small", w: 160, onSubmit: view.Handler(function () { app.createGroup(app.editors.newGroup.Text()); }) }),
      ui.button({ text: "Criar grupo", size: "small", variant: "ghost-muted", onPress: view.Handler(function () { app.createGroup(app.editors.newGroup.Text()); }) }),
    ]);

    let listBody;
    if (app.state.error) {
      listBody = ui.col({ w: "full", gap: 8, pad: 16, align: "center" }, [
        ui.text(app.state.error, { size: 12, color: "status-danger" }),
        ui.button({ text: "Tentar de novo", size: "small", variant: "ghost-muted", onPress: view.Handler(function () { app.refresh(); }) }),
      ]);
    } else if (app.state.loading && !app.state.loaded) {
      listBody = ui.row({ w: "full", pad: 24, gap: 8, align: "center", justify: "center" }, [ui.loader({}), ui.text("Carregando projetos…", { size: 12, color: "text-weak" })]);
    } else if (list.length === 0) {
      listBody = ui.col({ w: "full", pad: 24, align: "center" }, [ui.text("Nenhum projeto encontrado para este filtro.", { size: 12, color: "text-faint" })]);
    } else {
      const capped = list.slice(0, app.state.projectLimit);
      listBody = ui.col({ w: "full", gap: 6 }, capped.map(function (entry, index) {
        try {
          if (entry.kind === "group") return renderGroup(view, entry.group);
          return renderCard(view, entry.item);
        } catch (cause) {
          console.error("projects-panel row:", cause);
          return ui.text("Erro na linha: " + (cause && cause.message ? cause.message : String(cause)) + " " + String(cause && cause.stack ? cause.stack : "").slice(0, 600), { size: 10, color: "status-danger", mono: true });
        }
      }).concat([
        list.length > capped.length
          ? ui.button({ text: "Mostrar mais (" + (list.length - capped.length) + ")", size: "small", variant: "ghost-muted", onPress: view.Handler(function () { app.moreProjects(); }) })
          : null,
      ]));
    }

    return ui.col({ w: "full", h: "full", gap: 12, pad: 8 }, [
      app.state.lastError
        ? ui.frame({ direction: "row", w: "full", gap: 8, align: "start", pad: 8, radius: 6, border: "border-weak", fill: "status-danger-bg", wrap: true }, [
            ui.text(app.state.lastError, { size: 10, color: "status-danger", mono: true, grow: 1 }),
            ui.button({ text: "Limpar", size: "small", variant: "ghost", onPress: view.Handler(function () { app.clearError(); }) }),
          ])
        : null,
      header,
      search,
      summary,
      chips,
      bulk,
      tools,
      ui.col({ w: "full", grow: 1, minH: 160 }, [listBody]),
      renderJobs(view),
      renderMerges(view),
    ]);
  }

  function render(view, props) {
    try {
        const version = [
          "v2",
          app.changed.Version(),
          app.prefs.Version(),
          app.editors.search.Version(),
          app.editors.newGroup.Version(),
          String(app.state.jobs.length),
          String(app.state.jobsLoading),
          String(app.state.jobsError || ""),
          (app.state.jobs || []).map(function(j){return j.id+":"+j.status;}).join(","),
          app.editors.sessionSearch.Version(),
          app.state.loading,
          app.state.loaded,
          app.state.error,
          app.state.filter,
          Array.from(app.state.selected).join(","),
          app.state.talking,
          app.state.copiedId,
          app.state.mergesOpen,
          app.state.mergesLoading,
          app.state.mergesError,
          app.state.merges.length,
          app.state.mergesLoaded,
          app.state.expandedID,
        ].join("|");
        return view.Memo("projects-panel-page", version, function () {
          try {
            return build(view, props);
          } catch (cause) {
            console.error("projects-panel render:", cause);
            return ui.col({ w: "full", gap: 6, pad: 12 }, [
              ui.text("Erro no render: " + (cause && cause.message ? cause.message : String(cause)), { size: 12, color: "status-danger", weight: "semibold" }),
              ui.text(String(cause && cause.stack ? cause.stack : "").slice(0, 1200), { size: 10, color: "text-weak", mono: true }),
            ]);
          }
        });
    } catch (cause) {
      console.error("projects-panel render outer:", cause);
      return ui.col({ w: "full", gap: 6, pad: 12 }, [
        ui.text("Erro no render: " + (cause && cause.message ? cause.message : String(cause)), { size: 12, color: "status-danger", weight: "semibold" }),
        ui.text(String(cause && cause.stack ? cause.stack : "").slice(0, 1200), { size: 10, color: "text-weak", mono: true }),
      ]);
    }
  }
  return { render: render };
}

module.exports = { createPage };
