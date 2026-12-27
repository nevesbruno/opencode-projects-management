"use strict";

const data = require("./data");
const { createInspect } = require("./inspect");

const DEFAULT_PREFS = { groups: {}, names: [], collapsed: [], showArchived: false, grouped: true };
const DEFAULT_HOME = "";

function messageOf(cause) {
  if (cause instanceof Error && cause.message) return cause.message;
  if (typeof cause === "string") return cause;
  if (cause && typeof cause === "object" && typeof cause.message === "string") return cause.message;
  try {
    return String(cause);
  } catch (error) {
    return "Erro desconhecido.";
  }
}

function errorOfResponse(res) {
  if (!res) return "Falha na requisição.";
  if (res.json && typeof res.json === "string") return res.json;
  if (res.json && typeof res.json === "object") {
    const body = res.json;
    if (body.error && typeof body.error === "object" && typeof body.error.message === "string") return body.error.message;
    if (typeof body.error === "string" && body.error) return body.error;
    if (typeof body.message === "string" && body.message) return body.message;
  }
  if (typeof res.error === "string" && res.error) return res.error;
  if (typeof res.text === "string" && res.text.trim()) return res.text.trim();
  if (res.status) return "HTTP " + res.status;
  return "Falha na requisição.";
}

function sourceLabel(source) {
  if (source === "opencode") return "arquivo opencode";
  if (source === "remote") return "remote origin";
  if (source === "root") return "commit raiz";
  return "desconhecida";
}

function createApp(ctx) {
  const Server = ctx.GetService("Server");
  const Store = ctx.GetService("Store");
  const Dialog = ctx.GetService("Dialog");
  const Tabs = ctx.GetService("Tabs");
  const Toast = ctx.GetService("Toast");
  const System = ctx.GetService("System");
  const Process = ctx.GetService("Process");
  const inspect = createInspect(Process);

  const changed = ctx.CreateSignal();
  const prefs = Store.Value("prefs", DEFAULT_PREFS);
  const editors = {
    search: ctx.CreateEditor(""),
    newGroup: ctx.CreateEditor(""),
    sessionSearch: ctx.CreateEditor(""),
    path: ctx.CreateEditor(""),
  };

  const state = {
    rows: [],
    sessionsByProject: new Map(),
    home: "",
    loading: false,
    loaded: false,
    error: "",
    lastError: "",
    filter: "all",
    selected: new Set(),
    bulkGroup: "",
    merges: [],
    mergesOpen: false,
    mergesLoaded: false,
    mergesLoading: false,
    mergesError: "",
    jobs: [],
    jobsLoaded: false,
    jobsLoading: false,
    jobsError: "",
    jobsPoll: null,
    jobsGen: 0,
    jobsLast: {},
    expandedID: "",
    sessionLimit: 20,
    copiedId: "",
    talking: "",
    dialog: {
      merge: { source: null, candidates: [], targetID: "", preview: null, loading: false, error: "", merging: false, token: 0 },
      color: { project: null, saving: false },
      path: { project: null, info: null, checking: false, saving: false },
    },
  };

  let generation = 0;
  let talkInFlight = false;

  function enc(value) {
    return encodeURIComponent(String(value));
  }

  function readPrefs() {
    let raw = null;
    try {
      raw = prefs.Get();
    } catch (error) {
      raw = null;
    }
    if (!raw || typeof raw !== "object") raw = {};
    const groups = raw.groups && typeof raw.groups === "object" && !Array.isArray(raw.groups) ? Object.assign({}, raw.groups) : {};
    return {
      groups,
      names: Array.isArray(raw.names) ? raw.names.slice() : [],
      collapsed: Array.isArray(raw.collapsed) ? raw.collapsed.slice() : [],
      showArchived: !!raw.showArchived,
      grouped: raw.grouped !== false,
    };
  }

  function mutatePrefs(change) {
    const next = readPrefs();
    change(next);
    prefs.Set(next);
    changed.Fire();
  }

  async function loadAllSessions() {
    const sessions = [];
    for (const archived of [false, true]) {
      let cursor = "";
      for (let page = 0; page < 40; page++) {
        let path = "/api/session?limit=500&order=desc&archived=" + archived;
        if (cursor) path += "&cursor=" + enc(cursor);
        const res = await Server.RequestAsync("GET", path);
        if (!res || !res.ok) throw new Error(errorOfResponse(res));
        const body = res.json || {};
        const list = Array.isArray(body.data) ? body.data : [];
        sessions.push.apply(sessions, list);
        const next = body.cursor && body.cursor.next ? body.cursor.next : "";
        if (!next || list.length === 0 || next === cursor) break;
        cursor = next;
      }
    }
    return sessions;
  }

  async function reload() {
    const run = ++generation;
    try {
      const results = await Promise.all([
        Server.RequestAsync("GET", "/api/project?archived=true"),
        loadAllSessions(),
      ]);
      const projectsRes = results[0];
      const sessions = results[1];
      if (run !== generation) return;
      if (!projectsRes || !projectsRes.ok) throw new Error(errorOfResponse(projectsRes));
      const projects = Array.isArray(projectsRes.json) ? projectsRes.json : [];
      const built = data.buildData(projects, sessions);
      state.rows = built.rows;
      state.sessionsByProject = built.sessionsByProject;
      state.error = "";
      state.loaded = true;
    } catch (cause) {
      if (run !== generation) return;
      state.error = messageOf(cause);
      state.lastError = state.error + "\n" + String(cause && cause.stack ? cause.stack : "").slice(0, 900);
    } finally {
      if (run === generation) {
        state.loading = false;
        changed.Fire();
      }
    }
  }

  function ensureLoaded() {
    if (state.loaded || state.loading) return;
    state.loading = true;
    task.spawn(async () => {
      if (!state.home) {
        try {
          state.home = await inspect.homeDir();
        } catch (cause) {
          state.home = DEFAULT_HOME;
        }
      }
      await reload();
      await loadJobs();
    });
  }

  function clearError() {
    state.lastError = "";
    changed.Fire();
  }

  function refresh() {
    if (state.loading) return;
    task.spawn(async () => {
      await reload();
      await loadJobs();
      if (state.mergesOpen) await loadMerges();
      else state.mergesLoaded = false;
    });
  }

  async function requestJson(method, path, body) {
    const res = await Server.RequestAsync(method, path, body);
    if (!res || !res.ok) throw new Error(errorOfResponse(res));
    return res.json;
  }

  async function rpc(method, input) {
    try {
      return await Server.RpcAsync("projects-panel", method, input);
    } catch (cause) {
      return { ok: false, status: 0, text: "", error: messageOf(cause), json: undefined };
    }
  }

  async function rpcJson(method, input) {
    const res = await rpc(method, input);
    if (!res || !res.ok) throw new Error(errorOfResponse(res));
    return res.json;
  }

  function applyProject(updated) {
    if (!updated || !updated.id) return;
    state.rows = state.rows.map((row) => (row.project.id === updated.id ? Object.assign({}, row, { project: updated }) : row));
    changed.Fire();
  }

  async function applyUpdate(project, input, message) {
    try {
      const updated = await requestJson("PATCH", "/api/project/" + enc(project.id), input);
      applyProject(updated);
      Toast.Show({ title: message, variant: "success" });
      return true;
    } catch (cause) {
      Toast.Show({ title: "Não foi possível salvar", description: messageOf(cause), variant: "error" });
      return false;
    }
  }

  function setFilter(key) {
    state.filter = key;
    state.projectLimit = 60;
    state.selected = new Set();
    state.bulkGroup = "";
    changed.Fire();
  }

  function toggleSelect(id) {
    const next = new Set(state.selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    state.selected = next;
    changed.Fire();
  }

  function clearSelection() {
    state.selected = new Set();
    state.bulkGroup = "";
    changed.Fire();
  }

  function setBulkGroup(value) {
    state.bulkGroup = value || "";
    changed.Fire();
  }

  function setGrouped(value) {
    mutatePrefs((draft) => {
      draft.grouped = !!value;
    });
  }

  function assignGroup(id, group) {
    mutatePrefs((draft) => {
      if (!group) delete draft.groups[id];
      else draft.groups[id] = group;
    });
  }

  function bulkAssign(group) {
    const ids = Array.from(state.selected);
    if (ids.length === 0) return;
    mutatePrefs((draft) => {
      for (const id of ids) {
        if (!group) delete draft.groups[id];
        else draft.groups[id] = group;
      }
    });
    state.selected = new Set();
    state.bulkGroup = "";
    changed.Fire();
    Toast.Show({
      title: ids.length === 1 ? "1 projeto atribuído a " + (group || "Sem grupo") : ids.length + " projetos atribuídos a " + (group || "Sem grupo"),
      variant: "success",
    });
  }

  function createGroup(text) {
    const name = String(text || "").trim();
    if (!name) return;
    if (readPrefs().names.includes(name)) {
      Toast.Show({ title: "Grupo já existe", description: name, variant: "error" });
      return;
    }
    mutatePrefs((draft) => {
      draft.names.push(name);
    });
    editors.newGroup.SetText("");
    changed.Fire();
  }

  async function renameGroup(name) {
    const next = await Dialog.PromptAsync({ title: "Renomear grupo", initial: name, placeholder: name, confirmLabel: "Renomear" });
    if (next === null || next === undefined) return;
    const trimmed = String(next).trim();
    if (!trimmed || trimmed === name) return;
    if (readPrefs().names.includes(trimmed)) {
      Toast.Show({ title: "Grupo já existe", description: trimmed, variant: "error" });
      return;
    }
    mutatePrefs((draft) => {
      draft.names = draft.names.map((item) => (item === name ? trimmed : item));
      for (const key of Object.keys(draft.groups)) {
        if (draft.groups[key] === name) draft.groups[key] = trimmed;
      }
      draft.collapsed = draft.collapsed.map((item) => (item === "g:" + name ? "g:" + trimmed : item));
    });
  }

  function toggleGroup(key) {
    mutatePrefs((draft) => {
      const index = draft.collapsed.indexOf(key);
      if (index >= 0) draft.collapsed.splice(index, 1);
      else draft.collapsed.push(key);
    });
  }

  function setExpanded(id) {
    if (state.expandedID === id) {
      state.expandedID = "";
    } else {
      state.expandedID = id || "";
      state.sessionLimit = 20;
      editors.sessionSearch.SetText("");
    }
    changed.Fire();
  }

  function moreSessions() {
    state.sessionLimit = Math.min((state.sessionLimit || 20) + 20, 200);
    changed.Fire();
  }

  async function archive(row, archived) {
    const next = !!archived;
    const confirmed = await Dialog.ConfirmAsync({
      title: next ? "Arquivar projeto" : "Desarquivar projeto",
      body: next
        ? "O projeto sai da lista do app. As sessões e o histórico continuam preservados; nada é apagado."
        : "O projeto volta para a lista do app. As sessões e o histórico continuam preservados.",
      confirmLabel: next ? "Arquivar" : "Desarquivar",
      destructive: next,
    });
    if (!confirmed) return;
    try {
      await rpcJson("setArchived", { projectID: row.project.id, archived: next });
      if (next) {
        const selected = new Set(state.selected);
        selected.delete(row.project.id);
        state.selected = selected;
        if (state.expandedID === row.project.id) state.expandedID = "";
      }
      Toast.Show({ title: next ? "Projeto arquivado" : "Projeto desarquivado", variant: "success" });
      await reload();
    } catch (cause) {
      Toast.Show({ title: "Não foi possível alterar o arquivamento", description: messageOf(cause), variant: "error" });
    }
  }

  async function archiveMany(ids, archived) {
    if (!ids || ids.length === 0) return;
    const next = !!archived;
    const count = ids.length === 1 ? "1 projeto" : ids.length + " projetos";
    const confirmed = await Dialog.ConfirmAsync({
      title: next ? "Arquivar projetos" : "Desarquivar projetos",
      body: next
        ? count + (ids.length === 1 ? " sai" : " saem") + " da lista do app. As sessões e o histórico continuam preservados; nada é apagado."
        : count + (ids.length === 1 ? " volta" : " voltam") + " para a lista do app. As sessões e o histórico continuam preservados.",
      confirmLabel: next ? "Arquivar" : "Desarquivar",
      destructive: next,
    });
    if (!confirmed) return;
    try {
      const result = await rpcJson("setArchivedMany", { projectIDs: ids, archived: next });
      const updated = result && typeof result.updated === "number" ? result.updated : ids.length;
      state.selected = new Set();
      state.bulkGroup = "";
      if (next && ids.includes(state.expandedID)) state.expandedID = "";
      await reload();
      const archivedCount = state.rows.filter((row) => data.isArchived(row.project)).length;
      Toast.Show({
        title: next
          ? (updated === 1 ? "1 projeto arquivado" : updated + " projetos arquivados")
          : (updated === 1 ? "1 projeto desarquivado" : updated + " projetos desarquivados"),
        description: archivedCount + " arquivados na base.",
        variant: "success",
      });
    } catch (cause) {
      Toast.Show({ title: "Não foi possível alterar o arquivamento em lote", description: messageOf(cause), variant: "error" });
    }
  }

  async function rename(row) {
    const current = data.displayName(row.project);
    const next = await Dialog.PromptAsync({
      title: "Renomear projeto",
      body: row.project.canonical,
      initial: current,
      placeholder: current,
      confirmLabel: "Renomear",
    });
    if (next === null || next === undefined) return;
    const name = String(next).trim();
    if (!name || name === current) return;
    await applyUpdate(row.project, { name }, "Projeto renomeado");
  }

  function copyText(text) {
    try {
      System.CopyText(text);
    } catch (cause) {
      Toast.Show({ title: "Não foi possível copiar", description: messageOf(cause), variant: "error" });
      return;
    }
    state.copiedId = text;
    changed.Fire();
    task.delay(1.2, () => {
      if (state.copiedId === text) {
        state.copiedId = "";
        changed.Fire();
      }
    });
  }

  function openSession(session) {
    const tab = Tabs.Open({ sessionId: session.id, focus: true });
    if (tab === null || tab === undefined) {
      Toast.Show({ title: "Não foi possível abrir a sessão", description: "O app não abriu a sessão.", variant: "error" });
    }
  }

  function duplicatesSet() {
    const counts = new Map();
    for (const row of state.rows) counts.set(row.project.canonical, (counts.get(row.project.canonical) || 0) + 1);
    const set = new Set();
    for (const entry of counts) {
      if (entry[1] > 1) set.add(entry[0]);
    }
    return set;
  }

  function buildTalkContext(row) {
    const last = data.lastActivity(row.project, row.metrics);
    const archived = data.isArchived(row.project);
    const stopped = !archived && data.isStopped(last);
    const status = archived ? "arquivado" : stopped ? "parado há " + data.formatRelative(last).replace(/^há /, "") : "ativo";

    const flags = [];
    if (duplicatesSet().has(row.project.canonical)) flags.push("duplicado");
    if (data.isCatchAll(row.project, state.home)) flags.push("catch-all");

    const bucket = state.sessionsByProject.get(row.project.id) || [];
    const titles = bucket
      .map((session) => (session.title ? session.title.replace(/\s+/g, " ").trim() : ""))
      .filter((title) => title.length > 0)
      .slice(0, 3)
      .map((title) => {
        const short = title.length > 60 ? title.slice(0, 59) + "…" : title;
        return short.replace(/"/g, "'");
      });

    return [
      "Contexto do projeto (vindo do painel de manutenção do OpenCode):",
      "Nome: " + data.displayName(row.project),
      "Caminho: " + row.project.canonical,
      "Estado: " + status + ", " + data.formatSessions(row.metrics.sessions) + ", " + data.formatCost(row.metrics.cost) + " acumulados, última atividade " + (last ? data.formatFullDate(last) : "sem atividade"),
      "Sinalizações: " + (flags.length > 0 ? flags.join(", ") : "nenhuma"),
      "Últimas sessões: " + (titles.length > 0 ? titles.map((title) => '"' + title + '"').join(", ") : "nenhuma"),
      "",
      "Quero falar sobre este projeto.",
    ].join("\n");
  }

  async function talkAbout(row) {
    if (talkInFlight) return;
    talkInFlight = true;
    state.talking = row.project.id;
    changed.Fire();
    try {
      let home = state.home;
      if (!home) {
        try {
          home = await inspect.homeDir();
        } catch (cause) {
          home = DEFAULT_HOME;
        }
        state.home = home;
      }
      if (!home) {
        Toast.Show({ title: "Não foi possível detectar a pasta home", description: "Abra a sessão manualmente na pasta do projeto.", variant: "error" });
        return;
      }
      const text = buildTalkContext(row);
      const created = await requestJson("POST", "/api/session", {
        location: { directory: home },
        title: "Sobre: " + data.displayName(row.project),
      });
      const id = created && created.id;
      if (!id) throw new Error("A sessão foi criada sem id.");
      const tab = Tabs.Open({ sessionId: id, focus: true });
      if (tab === null || tab === undefined) {
        Toast.Show({ title: "Não foi possível abrir a sessão", description: "A sessão foi criada, mas o app não a abriu.", variant: "error" });
        return;
      }
      await requestJson("POST", "/api/session/" + enc(id) + "/prompt", { text });
      task.spawn(async () => {
        await reload();
      });
    } catch (cause) {
      Toast.Show({ title: "Não foi possível iniciar a conversa", description: messageOf(cause), variant: "error" });
    } finally {
      talkInFlight = false;
      state.talking = "";
      changed.Fire();
    }
  }


  function jobsActive(list) {
    return (list || []).some(function (job) { return job.status === "queued" || job.status === "running"; });
  }

  function stopJobsPoll() {
    state.jobsGen += 1;
    if (state.jobsPoll) {
      try { task.cancel(state.jobsPoll); } catch (e) {}
      state.jobsPoll = null;
    }
  }

  function scheduleJobsPoll() {
    if (!jobsActive(state.jobs)) {
      stopJobsPoll();
      return;
    }
    const gen = ++state.jobsGen;
    if (state.jobsPoll) {
      try { task.cancel(state.jobsPoll); } catch (e) {}
      state.jobsPoll = null;
    }
    state.jobsPoll = task.delay(1, function () {
      state.jobsPoll = null;
      if (gen !== state.jobsGen) return;
      task.spawn(async function () {
        await loadJobs({ silent: true, poll: true, gen: gen });
      });
    });
  }

  async function loadJobs(opts) {
    const options = opts || {};
    if (state.jobsLoading && !options.poll) return;
    if (!options.silent) {
      state.jobsLoading = true;
      changed.Fire();
    }
    try {
      const res = await rpc("listMergeJobs");
      if (!res || !res.ok) throw new Error(errorOfResponse(res));
      const list = Array.isArray(res.json) ? res.json : [];
      const prev = state.jobsLast || {};
      const next = {};
      let shouldReload = false;
      for (const job of list) {
        next[job.id] = job.status;
        const before = prev[job.id];
        if (before && before !== job.status) {
          if (job.status === "done") {
            Toast.Show({ title: "Fusão concluída", description: job.sourceName + " → " + job.targetName, variant: "success" });
            shouldReload = true;
          } else if (job.status === "failed") {
            Toast.Show({ title: "Fusão falhou", description: (job.sourceName + " → " + job.targetName + (job.error ? ": " + job.error : "")), variant: "error" });
            shouldReload = true;
          } else if (job.status === "cancelled") {
            shouldReload = true;
          }
        }
      }
      // also detect first-seen done/failed when not loaded before? no, only transitions.
      state.jobs = list;
      state.jobsLast = next;
      state.jobsLoaded = true;
      state.jobsError = "";
      if (shouldReload) {
        task.spawn(async function () { await reload(); });
        if (state.mergesOpen) task.spawn(async function () { await loadMerges(); });
        else state.mergesLoaded = false;
      }
      if (jobsActive(list)) {
        if (!options.poll || options.gen === state.jobsGen) scheduleJobsPoll();
      } else {
        stopJobsPoll();
      }
    } catch (cause) {
      state.jobsError = messageOf(cause);
      if (jobsActive(state.jobs)) scheduleJobsPoll();
    } finally {
      if (!options.silent) state.jobsLoading = false;
      changed.Fire();
    }
  }

  async function cancelMergeJob(id) {
    try {
      const res = await rpc("cancelMergeJob", { id: id });
      if (!res || !res.ok) throw new Error(errorOfResponse(res));
      Toast.Show({ title: "Fusão cancelada", variant: "success" });
      await loadJobs();
    } catch (cause) {
      Toast.Show({ title: "Não foi possível cancelar", description: messageOf(cause), variant: "error" });
    }
  }

  function closeDialog() {
    Dialog.Close();
  }

  function openColor(row) {
    state.dialog.color = { project: row.project, saving: false };
    Dialog.Open("color");
    changed.Fire();
  }

  async function chooseColor(color) {
    const dialog = state.dialog.color;
    const project = dialog.project;
    if (!project || dialog.saving) return;
    dialog.saving = true;
    changed.Fire();
    try {
      const updated = await requestJson("PATCH", "/api/project/" + enc(project.id), { icon: { color: color || "" } });
      applyProject(updated);
      dialog.project = updated;
      Dialog.Close();
    } catch (cause) {
      Toast.Show({ title: "Não foi possível salvar a cor", description: messageOf(cause), variant: "error" });
    } finally {
      dialog.saving = false;
      changed.Fire();
    }
  }

  function openPath(row) {
    state.dialog.path = { project: row.project, info: null, checking: false, saving: false };
    editors.path.SetText(row.project.canonical || "");
    Dialog.Open("path");
    changed.Fire();
  }

  function pathStatus() {
    const dialog = state.dialog.path;
    const info = dialog.info;
    const project = dialog.project;
    if (!info) {
      return { tone: "muted", title: "Verifique o caminho antes de salvar.", detail: "A verificação confere se a pasta existe e qual id de projeto ela resolve.", canSave: false };
    }
    if (!info.exists) return { tone: "error", title: "Caminho não encontrado.", detail: info.error || "", canSave: false };
    if (!info.isDirectory) return { tone: "error", title: "O caminho não é uma pasta.", detail: info.error || "", canSave: false };
    if (info.resolvedId && project && info.resolvedId === project.id) {
      return { tone: "ok", title: "Caminho confirmado para este projeto.", detail: "Id " + info.resolvedId + " (" + sourceLabel(info.source) + ").", canSave: true };
    }
    if (info.resolvedId) {
      return {
        tone: "error",
        title: "O caminho resolve para outro id.",
        detail: "Encontrado " + info.resolvedId + " (" + sourceLabel(info.source) + "); esperado " + (project ? project.id : "?") + ". Salvar apontaria o projeto para outro repositório e a próxima abertura criaria um projeto novo.",
        canSave: false,
      };
    }
    return {
      tone: "warning",
      title: "Não foi possível resolver o id deste caminho.",
      detail: "Sem arquivo opencode, sem remote origin e sem commit raiz. Salvar é possível, mas a próxima abertura pode criar um projeto novo.",
      canSave: true,
    };
  }

  async function checkPath() {
    const dialog = state.dialog.path;
    if (!dialog.project || dialog.checking) return;
    const target = editors.path.Text().trim();
    if (!target) return;
    dialog.checking = true;
    changed.Fire();
    try {
      const result = await inspect.inspectPath({ path: target }, state.home);
      editors.path.SetText(result.path);
      dialog.info = result;
    } catch (cause) {
      Toast.Show({ title: "Não foi possível verificar o caminho", description: messageOf(cause), variant: "error" });
    } finally {
      dialog.checking = false;
      changed.Fire();
    }
  }

  async function savePath() {
    const dialog = state.dialog.path;
    const project = dialog.project;
    if (!project || dialog.saving) return;
    const status = pathStatus();
    if (!status.canSave || !dialog.info) return;
    const target = dialog.info.path;
    const warning = status.tone === "warning" ? "\n\nO id não pôde ser confirmado; a próxima abertura pode criar um projeto novo." : "";
    const confirmed = await Dialog.ConfirmAsync({
      title: "Alterar caminho do projeto",
      body: project.canonical + " → " + target + warning,
      confirmLabel: "Alterar caminho",
    });
    if (!confirmed) return;
    dialog.saving = true;
    changed.Fire();
    try {
      const updated = await requestJson("PATCH", "/api/project/" + enc(project.id), { canonical: target });
      applyProject(updated);
      dialog.project = updated;
      Toast.Show({ title: "Caminho atualizado", description: target, variant: "success" });
      Dialog.Close();
    } catch (cause) {
      Toast.Show({ title: "Não foi possível salvar o caminho", description: messageOf(cause), variant: "error" });
    } finally {
      dialog.saving = false;
      changed.Fire();
    }
  }

  function openMerge(row) {
    const candidates = state.rows
      .filter((item) => item.project.id !== row.project.id && item.project.canonical === row.project.canonical)
      .sort((a, b) => data.lastActivity(b.project, b.metrics) - data.lastActivity(a.project, a.metrics));
    if (candidates.length === 0) {
      Toast.Show({ title: "Nenhum projeto duplicado", description: "Não há outro projeto com o mesmo caminho.", variant: "error" });
      return;
    }
    const list = candidates.map((item) => ({
      id: item.project.id,
      name: data.displayName(item.project),
      canonical: item.project.canonical,
      label: data.displayName(item.project) + " · " + item.project.id.slice(0, 8) + " · " + data.formatRelative(data.lastActivity(item.project, item.metrics)),
    }));
    const dialog = state.dialog.merge;
    dialog.source = { id: row.project.id, name: data.displayName(row.project), canonical: row.project.canonical };
    dialog.candidates = list;
    dialog.targetID = list[0].id;
    Dialog.Open("merge");
    changed.Fire();
    loadMergePreview(list[0].id);
  }

  function loadMergePreview(targetID) {
    const dialog = state.dialog.merge;
    dialog.targetID = targetID || "";
    const token = ++dialog.token;
    dialog.preview = null;
    dialog.error = "";
    dialog.loading = !!dialog.targetID;
    changed.Fire();
    if (!dialog.targetID || !dialog.source) return;
    const sourceID = dialog.source.id;
    const target = dialog.targetID;
    task.spawn(async () => {
      try {
        const res = await rpc("mergePreview", { sourceID, targetID: target });
        if (dialog.token !== token) return;
        if (!res || !res.ok) throw new Error(errorOfResponse(res));
        dialog.preview = res.json;
      } catch (cause) {
        if (dialog.token === token) dialog.error = messageOf(cause);
      } finally {
        if (dialog.token === token) {
          dialog.loading = false;
          changed.Fire();
        }
      }
    });
  }

    async function runMerge() {
    const dialog = state.dialog.merge;
    const source = dialog.source;
    if (!source || !dialog.targetID || !dialog.preview || dialog.merging) return;
    dialog.merging = true;
    changed.Fire();
    try {
      const res = await rpc("enqueueMerge", { sourceID: source.id, targetID: dialog.targetID });
      if (!res || !res.ok) throw new Error(errorOfResponse(res));
      const job = res.json || {};
      const target = dialog.candidates.find(function (c) { return c.id === dialog.targetID; });
      const targetName = (job && job.targetName) || (target ? target.name : dialog.targetID);
      Toast.Show({
        title: "Fusão enfileirada",
        description: source.name + " → " + targetName + ". Acompanhe na fila de fusões.",
        variant: "success",
      });
      Dialog.Close();
      state.dialog.merge = { source: null, candidates: [], targetID: "", preview: null, loading: false, error: "", merging: false, token: dialog.token + 1 };
      state.mergesLoaded = false;
      await loadJobs();
      if (state.mergesOpen) await loadMerges();
    } catch (cause) {
      dialog.error = messageOf(cause);
      Toast.Show({ title: "Não foi possível enfileirar a fusão", description: messageOf(cause), variant: "error" });
    } finally {
      dialog.merging = false;
      changed.Fire();
    }
  }
  function toggleMerges() {
    state.mergesOpen = !state.mergesOpen;
    changed.Fire();
    if (state.mergesOpen) {
      task.spawn(async () => {
        await loadMerges();
      });
    }
  }

  async function loadMerges() {
    state.mergesLoading = true;
    state.mergesError = "";
    changed.Fire();
    try {
      const list = await rpcJson("listMerges");
      state.merges = Array.isArray(list) ? list : [];
      state.mergesLoaded = true;
    } catch (cause) {
      state.mergesError = messageOf(cause);
    } finally {
      state.mergesLoading = false;
      changed.Fire();
    }
  }

  async function undoMerge(entry) {
    const confirmed = await Dialog.ConfirmAsync({
      title: "Desfazer fusão",
      body: "As sessões e referências voltam para o projeto original. Isso reverte só esta fusão e não é o mesmo que restaurar o banco de dados.",
      confirmLabel: "Desfazer fusão",
      destructive: true,
    });
    if (!confirmed) return;
    try {
      const result = await rpcJson("undoMerge", { id: entry.id });
      const restored = (result && result.restored) || {};
      await reload();
      await loadMerges();
      Toast.Show({
        title: "Fusão desfeita: " + (restored.sessions || 0) + " sessões, " + (restored.permissions || 0) + " permissões, " + (restored.automations || 0) + " automações",
        description: "Projeto " + data.displayName(restored.project || { canonical: "" }) + " restaurado.",
        variant: "success",
      });
    } catch (cause) {
      Toast.Show({ title: "Não foi possível desfazer a fusão", description: messageOf(cause), variant: "error" });
    }
  }

  return {
    changed,
    state,
    editors,
    prefs,
    services: { Server, Store, Dialog, Tabs, Toast, System, Process },
    readPrefs,
    mutatePrefs,
    ensureLoaded,
    refresh,
    reload,
    clearError,
    setFilter,
    toggleSelect,
    clearSelection,
    setBulkGroup,
    setGrouped,
    assignGroup,
    bulkAssign,
    createGroup,
    renameGroup,
    toggleGroup,
    setExpanded,
    moreSessions,
    archive,
    archiveMany,
    rename,
    copyText,
    openSession,
    talkAbout,
    closeDialog,
    openColor,
    chooseColor,
    openPath,
    pathStatus,
    checkPath,
    savePath,
    openMerge,
    loadMergePreview,
    runMerge,
    toggleMerges,
    loadMerges,
    undoMerge,
    loadJobs,
    cancelMergeJob,
  };
}

module.exports = { createApp };
