import type { Project, ProjectUpdateInput, SessionInfo } from "@opencode/client/promise"
import { For, Show, createEffect, createMemo, createRoot, createSignal, onCleanup, onMount } from "solid-js"
import { usePlugin } from "@opencode/plugin/gui"
import { ProjectAdmin, type MergeEntry, type MergePreview } from "../../rpc"
import type { PathInfo } from "./contract"
import { Fs } from "./contract"
import type { Preferences } from "./definition"
import { snapshot } from "./definition"
import type { definition } from "./definition"
import {
  displayName,
  formatCost,
  formatFullDate,
  formatRelative,
  formatSessions,
  isArchived,
  isCatchAll,
  isStopped,
  lastActivity,
  loadRows,
  type ProjectRow,
  type SessionsByProject,
} from "./data"

const COLORS = [
  { value: "orange", label: "laranja" },
  { value: "yellow", label: "amarelo" },
  { value: "cyan", label: "ciano" },
  { value: "green", label: "verde" },
  { value: "red", label: "vermelho" },
  { value: "pink", label: "rosa" },
  { value: "blue", label: "azul" },
  { value: "purple", label: "roxo" },
  { value: "gray", label: "cinza" },
] as const

const NONE_KEY = "none"

type FilterKey = "all" | "duplicates" | "stopped" | "archived" | "catchall" | "none"

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: "all", label: "Todos" },
  { key: "duplicates", label: "Duplicados" },
  { key: "stopped", label: "Parados" },
  { key: "archived", label: "Arquivados" },
  { key: "catchall", label: "Catch-all" },
  { key: "none", label: "Sem grupo" },
]

function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches
}

export function ProjectsPage() {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
  const prefs = ctx.stores.prefs
  const [prefsState, setPrefsState] = createSignal<Preferences>(snapshot(prefs.value))

  const [rows, setRows] = createSignal<ProjectRow[]>([])
  const [sessionsByProject, setSessionsByProject] = createSignal<SessionsByProject>(new Map())
  const [loading, setLoading] = createSignal(true)
  const [error, setError] = createSignal("")
  const [search, setSearch] = createSignal("")
  const [newGroup, setNewGroup] = createSignal("")
  const [home, setHome] = createSignal("")
  const [selected, setSelected] = createSignal<Set<string>>(new Set())
  const [bulkGroup, setBulkGroup] = createSignal("")
  const [merges, setMerges] = createSignal<MergeEntry[]>([])
  const [mergesOpen, setMergesOpen] = createSignal(false)
  const [mergesError, setMergesError] = createSignal("")
  const [filter, setFilter] = createSignal<FilterKey>("all")
  const [expandedID, setExpandedID] = createSignal("")
  const [copiedId, setCopiedId] = createSignal("")
  const [celebrated, setCelebrated] = createSignal(false)
  const [animateCards, setAnimateCards] = createSignal(true)
  const [talking, setTalking] = createSignal("")

  let pageRef: HTMLDivElement | undefined
  const cardRefs = new Map<string, HTMLElement>()
  const promptedSessions = new Set<string>()
  let talkInFlight = false
  let copyTimer: number | undefined
  let entranceScheduled = false

  let generation = 0

  const mutate = (change: (draft: Preferences) => void) => {
    const next = structuredClone(prefsState())
    change(next)
    setPrefsState(next)
    prefs.set(next)
  }

  const scrollAncestor = (): HTMLElement | undefined => {
    let node = pageRef?.parentElement
    while (node) {
      const style = getComputedStyle(node)
      if (style.overflowY === "auto" || style.overflowY === "scroll") return node
      node = node.parentElement
    }
    return undefined
  }

  const cardElements = (): HTMLElement[] => {
    if (!pageRef) return []
    const cards = [...pageRef.querySelectorAll<HTMLElement>(".pp-card[data-project-id]")]
    cardRefs.clear()
    for (const card of cards) {
      const id = card.dataset.projectId
      if (id) cardRefs.set(id, card)
    }
    return cards
  }

  const captureAnchor = (): ScrollAnchor | null => {
    const node = scrollAncestor()
    if (!node) return null
    const top = node.getBoundingClientRect().top
    const cards = cardElements()
    for (let index = 0; index < cards.length; index++) {
      const rect = cards[index].getBoundingClientRect()
      if (rect.bottom > top) {
        return { id: cards[index].dataset.projectId ?? "", index, delta: rect.top - top }
      }
    }
    return null
  }

  const restoreAnchor = (anchor: ScrollAnchor | null) => {
    if (!anchor) return
    window.requestAnimationFrame(() =>
      window.requestAnimationFrame(() => {
        const node = scrollAncestor()
        if (!node) return
        const cards = cardElements()
        let target = anchor.id ? cardRefs.get(anchor.id) : undefined
        if (!target || !target.isConnected) {
          target = cards[Math.min(anchor.index, cards.length - 1)]
        }
        if (!target) return
        const top = node.getBoundingClientRect().top
        const delta = target.getBoundingClientRect().top - top
        node.scrollTop += delta - anchor.delta
        const max = Math.max(0, node.scrollHeight - node.clientHeight)
        node.scrollTop = Math.max(0, Math.min(node.scrollTop, max))
      }),
    )
  }

  const archiveLocally = (ids: Set<string>, archived: boolean) => {
    const anchor = captureAnchor()
    const previous = rows()
    setRows((current) =>
      current.map((row) =>
        ids.has(row.project.id)
          ? {
              ...row,
              project: {
                ...row.project,
                time: { ...row.project.time, archived: archived ? Date.now() : undefined },
              },
            }
          : row,
      ),
    )
    restoreAnchor(anchor)
    return { anchor, previous }
  }

  const deselect = (ids: Set<string>) =>
    setSelected((current) => {
      const next = new Set(current)
      for (const id of ids) next.delete(id)
      return next
    })

  const reload = async () => {
    const current = ++generation
    setLoading(true)
    setError("")
    try {
      const next = await loadRows(ctx.client, ctx.signal)
      if (current !== generation) return
      const anchor = captureAnchor()
      setRows(next.rows)
      setSessionsByProject(next.sessionsByProject)
      restoreAnchor(anchor)
      if (!entranceScheduled) {
        entranceScheduled = true
        window.setTimeout(() => setAnimateCards(false), 420)
      }
    } catch (cause) {
      if (current !== generation) return
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (current === generation) setLoading(false)
    }
  }

  const loadMerges = async () => {
    setMergesError("")
    try {
      setMerges([...(await ctx.client.rpc(ProjectAdmin).listMerges())])
    } catch (cause) {
      setMergesError(messageOf(cause))
    }
  }

  onMount(() => {
    void reload()
    void loadMerges()
    ctx
      .main(Fs)
      .home()
      .then((result) => setHome(result.home))
      .catch(() => setHome(""))
    onCleanup(() => {
      generation += 1
      if (copyTimer) window.clearTimeout(copyTimer)
    })
  })

  const activeRows = createMemo(() => rows().filter((row) => !isArchived(row.project)))
  const archivedRows = createMemo(() => rows().filter((row) => isArchived(row.project)))
  const activeCount = createMemo(() => activeRows().length)
  const archivedCount = createMemo(() => archivedRows().length)
  const totalCost = createMemo(() => rows().reduce((sum, row) => sum + row.metrics.cost, 0))

  const duplicates = createMemo(() => {
    const counts = new Map<string, number>()
    for (const row of rows()) counts.set(row.project.canonical, (counts.get(row.project.canonical) ?? 0) + 1)
    return new Set([...counts].filter(([, count]) => count > 1).map(([path]) => path))
  })

  const duplicateCount = createMemo(
    () => activeRows().filter((row) => duplicates().has(row.project.canonical)).length,
  )
  const stoppedCount = createMemo(
    () => activeRows().filter((row) => isStopped(lastActivity(row.project, row.metrics))).length,
  )
  const catchAllCount = createMemo(
    () => activeRows().filter((row) => isCatchAll(row.project, home())).length,
  )
  const ungroupedCount = createMemo(
    () =>
      activeRows().filter((row) => {
        const group = prefsState().groups[row.project.id]
        return !group || !prefsState().names.includes(group)
      }).length,
  )

  const filterCounts = createMemo<Record<FilterKey, number>>(() => ({
    all: activeCount(),
    duplicates: duplicateCount(),
    stopped: stoppedCount(),
    archived: archivedCount(),
    catchall: catchAllCount(),
    none: ungroupedCount(),
  }))

  const matchesFilter = (row: ProjectRow, key: FilterKey) => {
    const archived = isArchived(row.project)
    if (key === "archived") return archived
    if (archived) return false
    if (key === "all") return true
    if (key === "duplicates") return duplicates().has(row.project.canonical)
    if (key === "stopped") return isStopped(lastActivity(row.project, row.metrics))
    if (key === "catchall") return isCatchAll(row.project, home())
    const group = prefsState().groups[row.project.id]
    return !group || !prefsState().names.includes(group)
  }

  const visible = createMemo(() => {
    const query = search().trim().toLowerCase()
    return rows()
      .filter((row) => matchesFilter(row, filter()))
      .filter((row) => {
        if (!query) return true
        const name = displayName(row.project).toLowerCase()
        return (
          name.includes(query) ||
          row.project.canonical.toLowerCase().includes(query) ||
          row.project.id.toLowerCase().includes(query)
        )
      })
      .sort((a, b) => {
        const byPath = a.project.canonical.localeCompare(b.project.canonical, "pt-BR")
        if (byPath !== 0) return byPath
        return displayName(a.project).localeCompare(displayName(b.project), "pt-BR")
      })
  })

  let previousDuplicateGroups: number | undefined
  createEffect(() => {
    if (loading()) return
    const groups = duplicates().size
    if (previousDuplicateGroups === undefined) {
      previousDuplicateGroups = groups
      return
    }
    if (!celebrated() && previousDuplicateGroups > 0 && groups === 0) setCelebrated(true)
    previousDuplicateGroups = groups
  })

  const selectedCount = () => selected().size
  const selectedIDs = () => [...selected()]
  const allVisibleSelected = () => {
    const list = visible()
    return list.length > 0 && list.every((row) => selected().has(row.project.id))
  }
  const clearSelection = () => setSelected(new Set<string>())
  const toggleSelected = (id: string, checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }
  const selectAllVisible = (checked: boolean) => {
    setSelected((current) => {
      const next = new Set(current)
      for (const row of visible()) {
        if (checked) next.add(row.project.id)
        else next.delete(row.project.id)
      }
      return next
    })
  }
  const bulkOptions = () => [
    { value: "__none__", label: "Sem grupo" },
    ...prefsState().names.map((name) => ({ value: name, label: name })),
  ]

  const groups = createMemo(() => {
    const list = visible()
    if (!prefsState().grouped) return [{ key: "all", title: "Todos os projetos", rows: list }]

    const known = prefsState().names
    const buckets = new Map<string, ProjectRow[]>()
    for (const name of known) buckets.set(name, [])
    const ungrouped: ProjectRow[] = []

    for (const row of list) {
      const group = prefsState().groups[row.project.id]
      const bucket = group && buckets.has(group) ? buckets.get(group) : undefined
      if (bucket) bucket.push(row)
      else ungrouped.push(row)
    }

    const result = [...buckets]
      .filter(([, items]) => items.length > 0)
      .map(([name, items]) => ({ key: `g:${name}`, title: name, rows: items }))

    if (ungrouped.length > 0) result.push({ key: NONE_KEY, title: "Sem grupo", rows: ungrouped })
    return result
  })

  const applyProject = (updated: Project) => {
    setRows((current) =>
      current.map((row) => (row.project.id === updated.id ? { ...row, project: updated } : row)),
    )
  }

  const applyUpdate = async (project: Project, input: Omit<ProjectUpdateInput, "projectID">, message: string) => {
    try {
      const updated = await ctx.client.project.update({ projectID: project.id, ...input })
      applyProject(updated)
      ctx.toast.show({ title: message, variant: "success" })
      return true
    } catch (cause) {
      ctx.toast.show({
        title: "Não foi possível salvar",
        description: cause instanceof Error ? cause.message : String(cause),
        variant: "error",
      })
      return false
    }
  }

  const rename = async (row: ProjectRow) => {
    const current = displayName(row.project)
    const next = await ctx.dialogs.prompt({
      title: "Renomear projeto",
      description: row.project.canonical,
      value: current,
      placeholder: current,
      submit: "Renomear",
    })
    if (next === undefined) return
    const name = next.trim()
    if (!name || name === current) return
    await applyUpdate(row.project, { name }, "Projeto renomeado")
  }

  const editPath = (row: ProjectRow) => {
    ctx.dialogs.open((dialog) => (
      <PathDialog project={row.project} onSaved={applyProject} onClose={dialog.close} />
    ))
  }

  const pickColor = (row: ProjectRow) => {
    ctx.dialogs.open((dialog) => (
      <ColorDialog project={row.project} onSaved={applyProject} onClose={dialog.close} />
    ))
  }

  const copyId = async (row: ProjectRow) => {
    try {
      await ctx.system.copy(row.project.id)
      setCopiedId(row.project.id)
      if (copyTimer) window.clearTimeout(copyTimer)
      copyTimer = window.setTimeout(() => setCopiedId(""), 1200)
      ctx.toast.show({ title: "ID copiado", description: row.project.id, variant: "success" })
    } catch (cause) {
      ctx.toast.show({
        title: "Não foi possível copiar",
        description: cause instanceof Error ? cause.message : String(cause),
        variant: "error",
      })
    }
  }


  const builtinServer = () =>
    ctx.servers
      .list()
      .map((id) => ctx.servers.get(id))
      .find((server) => server?.builtin)

  const waitForRoute = (id: string) =>
    new Promise<boolean>((resolve) => {
      const ready = () => ctx.sessions.current()?.id === id && !!ctx.screen.current()
      if (ready()) {
        resolve(true)
        return
      }

      let settled = false
      let dispose: (() => void) | undefined
      let timer = 0

      const finish = (value: boolean) => {
        if (settled) return
        settled = true
        if (timer) window.clearTimeout(timer)
        dispose?.()
        resolve(value)
      }

      timer = window.setTimeout(() => finish(false), 3000)
      const root = createRoot((disposer) => {
        dispose = disposer
        createEffect(() => {
          if (ready()) finish(true)
        })
        return disposer
      })
      dispose = root
      if (settled) root()
    })

  const buildTalkContext = (row: ProjectRow) => {
    const last = lastActivity(row.project, row.metrics)
    const archived = isArchived(row.project)
    const stopped = !archived && isStopped(last)
    const state = archived
      ? "arquivado"
      : stopped
        ? `parado há ${formatRelative(last).replace(/^há /, "")}`
        : "ativo"

    const flags: string[] = []
    if (duplicates().has(row.project.canonical)) flags.push("duplicado")
    if (isCatchAll(row.project, home())) flags.push("catch-all")

    const titles = (sessionsByProject().get(row.project.id) ?? [])
      .map((session) => session.title?.replace(/\s+/g, " ").trim() ?? "")
      .filter((title) => title.length > 0)
      .slice(0, 3)
      .map((title) => {
        const short = title.length > 60 ? `${title.slice(0, 59)}…` : title
        return short.replace(/"/g, "'")
      })

    return [
      "Contexto do projeto (vindo do painel de manutenção do OpenCode):",
      `Nome: ${displayName(row.project)}`,
      `Caminho: ${row.project.canonical}`,
      `Estado: ${state}, ${formatSessions(row.metrics.sessions)}, ${formatCost(row.metrics.cost)} acumulados, última atividade ${
        last ? formatFullDate(last) : "sem atividade"
      }`,
      `Sinalizações: ${flags.length > 0 ? flags.join(", ") : "nenhuma"}`,
      `Últimas sessões: ${titles.length > 0 ? titles.map((title) => `"${title}"`).join(", ") : "nenhuma"}`,
      "",
      "Quero falar sobre este projeto.",
    ].join("\n")
  }

  const talkAbout = async (row: ProjectRow) => {
    if (talkInFlight || talking()) return
    talkInFlight = true
    setTalking(row.project.id)

    const text = buildTalkContext(row)
    let createdID: string | undefined
    let routed = false

    try {
      const created = await ctx.client.session.create({
        location: { directory: home },
        title: `Sobre: ${displayName(row.project)}`,
      })
      createdID = created.id

      const server = builtinServer()
      if (!server) throw new Error("O servidor local do app não está disponível.")

      ctx.tabs.open({ server: server.id, id: created.id }, { focus: true })
      if (!(await waitForRoute(created.id))) {
        ctx.toast.show({
          title: "Não foi possível abrir a sessão",
          description: "A sessão foi criada, mas o app não a abriu em 3 segundos.",
          variant: "error",
        })
        return
      }

      routed = true
      ctx.screen.current()?.composer.focus()

      if (promptedSessions.has(created.id)) return
      promptedSessions.add(created.id)
      await ctx.client.session.prompt({ sessionID: created.id, text })
    } catch (cause) {
      if (routed && createdID && ctx.sessions.current()?.id === createdID) {
        const composer = ctx.screen.current()?.composer
        if (composer) {
          composer.setText(text)
          composer.focus()
        }
      }
      ctx.toast.show({
        title: "Não foi possível iniciar a conversa",
        description: messageOf(cause),
        variant: "error",
      })
    } finally {
      talkInFlight = false
      setTalking("")
    }
  }

  const toggleArchive = async (row: ProjectRow) => {
    const archived = isArchived(row.project)
    const next = !archived
    const confirmed = await ctx.dialogs.confirm({
      title: next ? "Arquivar projeto" : "Desarquivar projeto",
      description: next
        ? "O projeto sai da lista do app. As sessões e o histórico continuam preservados; nada é apagado."
        : "O projeto volta para a lista do app. As sessões e o histórico continuam preservados.",
      confirm: next ? "Arquivar" : "Desarquivar",
    })
    if (!confirmed) return

    const ids = new Set([row.project.id])
    const { anchor, previous } = archiveLocally(ids, next)

    try {
      await ctx.client.rpc(ProjectAdmin).setArchived({ projectID: row.project.id, archived: next })
      if (next) {
        deselect(ids)
        if (expandedID() === row.project.id) setExpandedID("")
      }
      ctx.toast.show({
        title: next ? "Projeto arquivado" : "Projeto desarquivado",
        variant: "success",
      })
    } catch (cause) {
      setRows(previous)
      restoreAnchor(anchor)
      ctx.toast.show({
        title: "Não foi possível alterar o arquivamento",
        description: cause instanceof Error ? cause.message : String(cause),
        variant: "error",
      })
    }
  }

  const mergeRow = (row: ProjectRow) => {
    const candidates = rows()
      .filter(
        (item) => item.project.id !== row.project.id && item.project.canonical === row.project.canonical,
      )
      .sort(
        (a, b) =>
          lastActivity(b.project, b.metrics) - lastActivity(a.project, a.metrics),
      )

    ctx.dialogs.open((dialog) => (
      <MergeDialog
        source={row}
        candidates={candidates}
        onMerged={(sourceID) => {
          setSelected((current) => {
            const next = new Set(current)
            next.delete(sourceID)
            return next
          })
          void reload()
          void loadMerges()
        }}
        onClose={dialog.close}
      />
    ))
  }

  const undoFusion = async (entry: MergeEntry) => {
    const confirmed = await ctx.dialogs.confirm({
      title: "Desfazer fusão",
      description:
        "As sessões e referências voltam para o projeto original. Isso reverte só esta fusão e não é o mesmo que restaurar o banco de dados.",
      confirm: "Desfazer fusão",
    })
    if (!confirmed) return

    try {
      const result = await ctx.client.rpc(ProjectAdmin).undoMerge({ id: entry.id })
      await reload()
      await loadMerges()
      ctx.toast.show({
        title: `Fusão desfeita: ${result.restored.sessions} sessões, ${result.restored.permissions} permissões, ${result.restored.automations} automações`,
        description: `Projeto ${displayName(result.restored.project)} restaurado.`,
        variant: "success",
      })
    } catch (cause) {
      ctx.toast.show({
        title: "Não foi possível desfazer a fusão",
        description: messageOf(cause),
        variant: "error",
      })
    }
  }

  const bulkSetArchived = async (archived: boolean) => {
    const ids = selectedIDs()
    if (ids.length === 0) return

    const count = ids.length === 1 ? "1 projeto" : `${ids.length} projetos`
    const confirmed = await ctx.dialogs.confirm({
      title: archived ? "Arquivar projetos" : "Desarquivar projetos",
      description: archived
        ? `${count} ${ids.length === 1 ? "sai" : "saem"} da lista do app. As sessões e o histórico continuam preservados; nada é apagado.`
        : `${count} ${ids.length === 1 ? "volta" : "voltam"} para a lista do app. As sessões e o histórico continuam preservados.`,
      confirm: archived ? "Arquivar" : "Desarquivar",
    })
    if (!confirmed) return

    const set = new Set(ids)
    const { anchor, previous } = archiveLocally(set, archived)

    try {
      const result = await ctx.client.rpc(ProjectAdmin).setArchivedMany({ projectIDs: ids, archived })
      clearSelection()
      if (archived && ids.includes(expandedID())) setExpandedID("")
      ctx.toast.show({
        title:
          result.updated === 1
            ? archived
              ? "1 projeto arquivado"
              : "1 projeto desarquivado"
            : archived
              ? `${result.updated} projetos arquivados`
              : `${result.updated} projetos desarquivados`,
        description: `${archivedCount()} arquivados na base.`,
        variant: "success",
      })
    } catch (cause) {
      setRows(previous)
      restoreAnchor(anchor)
      ctx.toast.show({
        title: "Não foi possível alterar o arquivamento em lote",
        description: cause instanceof Error ? cause.message : String(cause),
        variant: "error",
      })
    }
  }

  const bulkAssignGroup = (value: string) => {
    const ids = selectedIDs()
    if (ids.length === 0) return
    const group = value === "__none__" ? "" : value
    const anchor = captureAnchor()

    mutate((draft) => {
      for (const id of ids) {
        if (!group) delete draft.groups[id]
        else draft.groups[id] = group
      }
    })
    restoreAnchor(anchor)

    clearSelection()
    setBulkGroup("")
    ctx.toast.show({
      title:
        ids.length === 1
          ? `1 projeto atribuído a ${group || "Sem grupo"}`
          : `${ids.length} projetos atribuídos a ${group || "Sem grupo"}`,
      variant: "success",
    })
  }

  const createGroup = () => {
    const name = newGroup().trim()
    if (!name) return
    if (prefsState().names.includes(name)) {
      ctx.toast.show({ title: "Grupo já existe", description: name, variant: "error" })
      return
    }
    mutate((draft) => {
      draft.names.push(name)
    })
    setNewGroup("")
  }

  const renameGroup = async (name: string) => {
    const next = await ctx.dialogs.prompt({
      title: "Renomear grupo",
      value: name,
      placeholder: name,
      submit: "Renomear",
    })
    if (next === undefined) return
    const trimmed = next.trim()
    if (!trimmed || trimmed === name) return
    if (prefsState().names.includes(trimmed)) {
      ctx.toast.show({ title: "Grupo já existe", description: trimmed, variant: "error" })
      return
    }
    mutate((draft) => {
      draft.names = draft.names.map((item) => (item === name ? trimmed : item))
      for (const [id, group] of Object.entries(draft.groups)) {
        if (group === name) draft.groups[id] = trimmed
      }
      draft.collapsed = draft.collapsed.map((item) => (item === `g:${name}` ? `g:${trimmed}` : item))
    })
  }

  const assignGroup = (id: string, group: string) => {
    const anchor = captureAnchor()
    mutate((draft) => {
      if (!group) delete draft.groups[id]
      else draft.groups[id] = group
    })
    restoreAnchor(anchor)
  }

  const toggleGroup = (key: string) => {
    const anchor = captureAnchor()
    mutate((draft) => {
      const index = draft.collapsed.indexOf(key)
      if (index >= 0) draft.collapsed.splice(index, 1)
      else draft.collapsed.push(key)
    })
    restoreAnchor(anchor)
  }

  const changeGrouped = (checked: boolean) => {
    const anchor = captureAnchor()
    mutate((draft) => {
      draft.grouped = checked
    })
    restoreAnchor(anchor)
  }

  const changeFilter = (key: FilterKey) => {
    const anchor = captureAnchor()
    setFilter(key)
    restoreAnchor(anchor)
  }

  const changeSearch = (value: string) => {
    const anchor = captureAnchor()
    setSearch(value)
    restoreAnchor(anchor)
  }

  const canCreate = () => newGroup().trim().length > 0
  const mergeCounts = (entry: MergeEntry) =>
    `${entry.counts.sessions} sessões · ${entry.counts.permissions} permissões · ${entry.counts.automations} automações · ${entry.counts.directories} dirs · ${entry.counts.worktrees} worktrees`

  const activeFilterLabel = () => FILTERS.find((item) => item.key === filter())?.label ?? "Todos"
  const summary = () => {
    if (loading() && rows().length === 0) return "Carregando a base de projetos."
    return "Visão geral, organização e manutenção da base de projetos."
  }
  const emptyMessage = () => {
    const query = search().trim()
    if (query) {
      if (filter() === "all") return `Nenhum projeto corresponde a "${query}".`
      return `Nenhum projeto no filtro "${activeFilterLabel()}" corresponde a "${query}".`
    }
    if (filter() === "all") return "Nenhum projeto ativo na base."
    if (filter() === "duplicates") return "Nenhum projeto duplicado."
    if (filter() === "stopped") return "Nenhum projeto parado há mais de 60 dias."
    if (filter() === "archived") return "Nenhum projeto arquivado."
    if (filter() === "catchall") return "Nenhum projeto catch-all."
    return "Todos os projetos ativos estão em um grupo."
  }

  return (
    <ui.SettingsLayout
      title="Manutenção de projetos"
      description={summary()}
      actions={
        <ui.Button variant="neutral" icon="refresh" busy={loading()} onClick={() => void reload()}>
          Atualizar
        </ui.Button>
      }
    >
      <div
        class="pp-page"
        ref={(element) => {
          pageRef = element
        }}
      >
        <Show when={error()}>
          <div class="pp-error">{error()}</div>
        </Show>

        <section class="pp-summary" aria-label="Resumo da base">
          <div class="pp-stat" role="group" aria-label={`Projetos ativos: ${activeCount()}`}>
            <span class="pp-stat-label">Projetos ativos</span>
            <CountUp value={activeCount()} format={(value) => String(Math.round(value))} />
          </div>
          <div class="pp-stat" role="group" aria-label={`Duplicados: ${duplicateCount()}`}>
            <span class="pp-stat-label">Duplicados</span>
            <CountUp value={duplicateCount()} format={(value) => String(Math.round(value))} />
            <Show when={celebrated()}>
              <span class="pp-celebrate">
                <ui.Icon name="check" size="small" />
                Sem duplicados
              </span>
            </Show>
          </div>
          <div class="pp-stat" role="group" aria-label={`Parados: ${stoppedCount()}`}>
            <span class="pp-stat-label">Parados</span>
            <CountUp value={stoppedCount()} format={(value) => String(Math.round(value))} />
          </div>
          <div class="pp-stat" role="group" aria-label={`Custo acumulado: ${formatCost(totalCost())}`}>
            <span class="pp-stat-label">Custo acumulado</span>
            <CountUp value={totalCost()} format={formatCost} />
          </div>
        </section>

        <section class="pp-filters" aria-label="Filtros e busca">
          <div class="pp-chips" role="group" aria-label="Filtrar projetos">
            <For each={FILTERS}>
              {(item) => (
                <button
                  type="button"
                  class="pp-chip"
                  aria-pressed={filter() === item.key}
                  onClick={() => changeFilter(item.key)}
                >
                  <span>{item.label}</span>
                  <span class="pp-chip-count">{filterCounts()[item.key]}</span>
                </button>
              )}
            </For>
          </div>
          <div class="pp-toolbar">
            <ui.TextInput
              class="pp-search"
              label="Buscar projeto"
              type="search"
              placeholder="Buscar por nome, caminho ou id"
              value={search()}
              onInput={changeSearch}
            />
            <ui.Switch
              label="Agrupar em seções"
              checked={prefsState().grouped}
              onChange={changeGrouped}
            />
          </div>
        </section>

        <Show when={selectedCount() > 0}>
          <div class="pp-bulk">
            <span class="pp-bulk-count">
              {selectedCount() === 1 ? "1 selecionado" : `${selectedCount()} selecionados`}
            </span>
            <ui.Switch label="Selecionar todos" checked={allVisibleSelected()} onChange={selectAllVisible} />
            <ui.Button size="small" variant="ghost" icon="archive" onClick={() => void bulkSetArchived(true)}>
              Arquivar
            </ui.Button>
            <ui.Button size="small" variant="ghost" icon="archive" onClick={() => void bulkSetArchived(false)}>
              Desarquivar
            </ui.Button>
            <ui.Select
              class="pp-bulk-select"
              label="Atribuir grupo aos selecionados"
              placeholder="Atribuir grupo"
              options={bulkOptions()}
              value={bulkGroup()}
              onChange={bulkAssignGroup}
            />
            <ui.Button size="small" variant="ghost" onClick={clearSelection}>
              Limpar
            </ui.Button>
          </div>
        </Show>

        <Show when={loading() && rows().length === 0}>
          <div class="pp-loading">
            <ui.Loader size="large" />
          </div>
        </Show>

        <Show when={!loading() || rows().length > 0}>
          <Show
            when={groups().length > 0}
            fallback={
              <div class="pp-empty">
                <ui.Icon name="folder" size="large" />
                <span>{emptyMessage()}</span>
              </div>
            }
          >
            <For each={groups()}>
              {(group) => {
                const collapsed = () =>
                  prefsState().grouped && prefsState().collapsed.includes(group.key)
                return (
                  <section class="pp-group">
                    <Show when={prefsState().grouped}>
                      <button
                        type="button"
                        class="pp-group-head"
                        aria-expanded={!collapsed()}
                        onClick={() => toggleGroup(group.key)}
                      >
                        <ui.Icon name={collapsed() ? "chevron-right" : "chevron-down"} size="small" />
                        <span class="pp-group-name">{group.title}</span>
                        <span class="pp-group-count">{group.rows.length}</span>
                      </button>
                    </Show>
                    <Show when={!collapsed()}>
                      <div class="pp-cards">
                        <For each={group.rows}>
                          {(row, index) => (
                            <ProjectRowView
                              row={row}
                              index={index()}
                              home={home()}
                              duplicates={duplicates()}
                              groups={prefsState().names}
                              grouped={prefsState().grouped}
                              group={prefsState().groups[row.project.id] ?? ""}
                              copied={copiedId() === row.project.id}
                              animate={animateCards()}
                              onRef={(element) => {
                                if (element) cardRefs.set(row.project.id, element)
                              }}
                              expanded={expandedID() === row.project.id}
                              sessions={sessionsByProject().get(row.project.id) ?? []}
                              onToggle={() =>
                                setExpandedID((current) =>
                                  current === row.project.id ? "" : row.project.id,
                                )
                              }
                              onGroup={(name) => assignGroup(row.project.id, name)}
                              onRename={() => void rename(row)}
                              onEditPath={() => editPath(row)}
                              onPickColor={() => pickColor(row)}
                              onCopyId={() => void copyId(row)}
                              onToggleArchive={() => void toggleArchive(row)}
                              onMerge={() => mergeRow(row)}
                              talking={talking() === row.project.id}
                              onTalk={() => void talkAbout(row)}
                              selected={selected().has(row.project.id)}
                              onSelect={(checked) => toggleSelected(row.project.id, checked)}
                            />
                          )}
                        </For>
                      </div>
                    </Show>
                  </section>
                )
              }}
            </For>
          </Show>
        </Show>

      <section class="pp-group">
        <button
          type="button"
          class="pp-group-head"
          aria-expanded={mergesOpen()}
          onClick={() => setMergesOpen(!mergesOpen())}
        >
          <ui.Icon name={mergesOpen() ? "chevron-down" : "chevron-right"} size="small" />
          <span class="pp-group-name">Fusões</span>
          <span class="pp-group-count">{merges().length}</span>
        </button>
        <Show when={mergesOpen()}>
          <Show when={mergesError()}>
            <div class="pp-error">{mergesError()}</div>
          </Show>
          <ui.SettingsSection>
            <Show
              when={merges().length > 0}
              fallback={
                <ui.SettingsRow
                  title="Nenhuma fusão registrada"
                  description="As fusões feitas pelo painel aparecem aqui com a opção de desfazer."
                />
              }
            >
              <For each={merges()}>
                {(entry) => (
                  <ui.SettingsRow
                    title={
                      <span class="pp-title">
                        <span class="pp-name">
                          {entry.sourceName} → {entry.targetName || entry.targetID.slice(0, 8)}
                        </span>
                        <Show when={entry.undone}>
                          <span class="pp-badge" data-tone="info">
                            desfeita
                          </span>
                        </Show>
                      </span>
                    }
                    description={
                      <span class="pp-meta">
                        <span
                          class="pp-path"
                          title={`${entry.sourcePath} → ${entry.targetPath || "destino ausente"}`}
                        >
                          {entry.sourcePath} → {entry.targetPath || "destino ausente"}
                        </span>
                        <span class="pp-stats">
                          {formatFullDate(entry.createdAt)} · {mergeCounts(entry)}
                        </span>
                      </span>
                    }
                  >
                    <ui.Button
                      size="small"
                      variant="ghost"
                      disabled={!entry.restorable}
                      onClick={() => void undoFusion(entry)}
                    >
                      Desfazer
                    </ui.Button>
                  </ui.SettingsRow>
                )}
              </For>
            </Show>
          </ui.SettingsSection>
        </Show>
      </section>

      <ui.SettingsSection title="Grupos">
        <ui.SettingsRow title="Novo grupo" description="Cria uma seção nomeada para organizar os projetos.">
          <div class="pp-inline">
            <ui.TextInput
              class="pp-input"
              label="Nome do novo grupo"
              placeholder="Ex.: Trabalho"
              value={newGroup()}
              onInput={setNewGroup}
              onSubmit={createGroup}
            />
            <ui.Button variant="neutral" disabled={!canCreate()} onClick={createGroup}>
              Criar
            </ui.Button>
          </div>
        </ui.SettingsRow>
        <Show
          when={prefsState().names.length > 0}
          fallback={<ui.SettingsRow title="Nenhum grupo criado" description="Os projetos aparecem em Sem grupo." />}
        >
          <For each={prefsState().names}>
            {(name) => {
              const count = () => rows().filter((row) => prefsState().groups[row.project.id] === name).length
              return (
                <ui.SettingsRow title={name} description={count() === 1 ? "1 projeto" : `${count()} projetos`}>
                  <ui.Tooltip value="Renomear grupo">
                    <ui.IconButton
                      icon="edit"
                      label={`Renomear grupo ${name}`}
                      onClick={() => void renameGroup(name)}
                    />
                  </ui.Tooltip>
                </ui.SettingsRow>
              )
            }}
          </For>
        </Show>
      </ui.SettingsSection>
      </div>
    </ui.SettingsLayout>
  )
}

function CountUp(props: { value: number; format: (value: number) => string }) {
  const [shown, setShown] = createSignal(0)
  let started = false
  let frame = 0

  createEffect(() => {
    const target = props.value
    if (frame) {
      cancelAnimationFrame(frame)
      frame = 0
    }
    if (!started) {
      if (target === 0) {
        setShown(0)
        return
      }
      started = true
      if (reducedMotion()) {
        setShown(target)
        return
      }
      const start = performance.now()
      const tick = (now: number) => {
        const progress = Math.min(1, (now - start) / 700)
        const eased = 1 - Math.pow(1 - progress, 3)
        setShown(target * eased)
        if (progress < 1) frame = requestAnimationFrame(tick)
        else {
          setShown(target)
          frame = 0
        }
      }
      frame = requestAnimationFrame(tick)
      return
    }
    setShown(target)
  })

  onCleanup(() => {
    if (frame) cancelAnimationFrame(frame)
  })

  return (
    <span class="pp-stat-value" aria-hidden="true">
      {props.format(shown())}
    </span>
  )
}

interface ProjectRowViewProps {
  row: ProjectRow
  index: number
  home: string
  duplicates: Set<string>
  groups: string[]
  grouped: boolean
  group: string
  copied: boolean
  animate: boolean
  onRef: (element: HTMLElement) => void
  expanded: boolean
  sessions: SessionInfo[]
  onToggle: () => void
  onGroup: (name: string) => void
  onRename: () => void
  onEditPath: () => void
  onPickColor: () => void
  onCopyId: () => void
  onToggleArchive: () => void
  onMerge: () => void
  talking: boolean
  onTalk: () => void
  selected: boolean
  onSelect: (checked: boolean) => void
}

function ProjectRowView(props: ProjectRowViewProps) {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
  const project = () => props.row.project
  const metrics = () => props.row.metrics

  const badges = createMemo(() => {
    const out: { label: string; tone: string }[] = []
    if (props.duplicates.has(project().canonical)) out.push({ label: "duplicado", tone: "warning" })
    if (isCatchAll(project(), props.home)) out.push({ label: "catch-all", tone: "warning" })
    if (isArchived(project())) out.push({ label: "arquivado", tone: "info" })
    if (isStopped(lastActivity(project(), metrics()))) out.push({ label: "parado", tone: "danger" })
    return out
  })

  const color = () => project().icon?.color ?? ""
  const duplicate = () => props.duplicates.has(project().canonical)

  const groupOptions = () => [
    { value: "", label: "Sem grupo" },
    ...props.groups.map((name) => ({ value: name, label: name })),
  ]

  let talkRef: HTMLSpanElement | undefined
  onMount(() => {
    const button = talkRef?.querySelector("button")
    if (!button) return
    button.title = TALK_LABEL
    button.setAttribute("aria-label", TALK_LABEL)
  })

  const panelID = () => `pp-sessions-${project().id}`
  const interactive = (target: EventTarget | null) =>
    target instanceof HTMLElement &&
    !!target.closest(
      "button, a, input, select, textarea, label, [role='switch'], [role='slider'], [role='combobox'], [role='listbox'], [role='option'], [contenteditable='true'], [data-component='switch'], [data-component='select'], .pp-card-actions, .pp-card-select, .pp-expansion",
    )
  const handleClick = (event: MouseEvent) => {
    if (interactive(event.target)) return
    props.onToggle()
  }
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.target !== event.currentTarget) return
    if (event.key !== "Enter" && event.key !== " ") return
    event.preventDefault()
    props.onToggle()
  }

  return (
    <div
      class="pp-card-slot"
      style={props.animate ? `--pp-delay: ${Math.min(props.index, 10) * 20}ms` : undefined}
    >
      <article
        class={`pp-card${props.animate ? " pp-card--enter" : ""}`}
        ref={props.onRef}
        data-project-id={project().id}
        role="button"
        tabindex="0"
        aria-expanded={props.expanded}
        aria-controls={panelID()}
        data-archived={isArchived(project()) ? "true" : undefined}
        data-selected={props.selected ? "true" : undefined}
        data-expanded={props.expanded ? "true" : undefined}
        onClick={handleClick}
        onKeyDown={handleKeyDown}
      >
        <div class="pp-card-main">
          <div class="pp-card-content">
            <div class="pp-title">
              <Show when={color()}>
                <span class="pp-dot" style={{ background: `var(--v2-avatar-bg-${color()})` }} />
              </Show>
              <span class="pp-name" title={displayName(project())}>
                {displayName(project())}
              </span>
              <For each={badges()}>
                {(badge) => (
                  <span class="pp-badge" data-tone={badge.tone}>
                    {badge.label}
                  </span>
                )}
              </For>
              <span class="pp-chevron" data-open={props.expanded ? "true" : undefined} aria-hidden="true">
                <ui.Icon name="chevron-down" size="small" />
              </span>
            </div>
            <div class="pp-path" title={project().canonical}>
              {project().canonical}
            </div>
            <div class="pp-meta">
              <span>{formatSessions(metrics().sessions)}</span>
              <span class="pp-meta-sep">·</span>
              <span>{formatCost(metrics().cost)}</span>
              <span class="pp-meta-sep">·</span>
              <span title={formatFullDate(lastActivity(project(), metrics()))}>
                {formatRelative(lastActivity(project(), metrics()))}
              </span>
            </div>
          </div>
          <div class="pp-card-select">
            <ui.Switch
              label={`Selecionar ${displayName(project())}`}
              hideLabel
              checked={props.selected}
              onChange={props.onSelect}
            />
          </div>
        </div>

        <div class="pp-card-actions">
          <Show when={props.grouped}>
            <ui.Select
              class="pp-group-select"
              label={`Grupo de ${displayName(project())}`}
              options={groupOptions()}
              value={props.group}
              onChange={props.onGroup}
            />
          </Show>
          <ui.Button size="small" variant="ghost" icon="edit" onClick={props.onRename}>
            Renomear
          </ui.Button>
          <ui.Button size="small" variant="ghost" icon="folder" onClick={props.onEditPath}>
            Caminho
          </ui.Button>
          <ui.Button size="small" variant="ghost" icon="appearance" onClick={props.onPickColor}>
            Cor
          </ui.Button>
          <ui.Button
            size="small"
            variant="ghost"
            icon={props.copied ? "check" : "copy"}
            class={props.copied ? "pp-action-copied" : undefined}
            onClick={props.onCopyId}
          >
            Copiar
          </ui.Button>
          <ui.Button size="small" variant="ghost" icon="archive" onClick={props.onToggleArchive}>
            {isArchived(project()) ? "Desarquivar" : "Arquivar"}
          </ui.Button>
          <Show when={duplicate()}>
            <ui.Button size="small" variant="ghost" icon="branch" onClick={props.onMerge}>
              Fundir
            </ui.Button>
          </Show>
          <span
            class="pp-talk"
            title={TALK_LABEL}
            ref={(element) => {
              talkRef = element
            }}
          >
            <ui.Button
              size="small"
              variant="ghost"
              icon={ctx.icons.spark}
              busy={props.talking}
              onClick={props.onTalk}
            >
              Falar sobre
            </ui.Button>
          </span>
        </div>

        <ProjectSessionsPanel id={panelID()} expanded={props.expanded} sessions={props.sessions} />
      </article>
    </div>
  )
}

const PAGE_SIZE = 20
const RENDER_CAP = 200
const TALK_LABEL = "Falar sobre este projeto numa sessão nova"

interface ScrollAnchor {
  id: string
  index: number
  delta: number
}

interface ActivityMonth {
  key: string
  label: string
  count: number
}

function monthKey(date: Date): string {
  return `${date.getFullYear()}-${date.getMonth()}`
}

function monthLabel(date: Date): string {
  return new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric" }).format(date)
}

function activityMonths(sessions: SessionInfo[], now = new Date()): ActivityMonth[] {
  const counts = new Map<string, number>()
  for (const session of sessions) {
    const updated = session.time.updated
    if (!updated) continue
    const key = monthKey(new Date(updated))
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }

  return Array.from({ length: 12 }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth() - 11 + index, 1)
    const key = monthKey(date)
    return { key, label: monthLabel(date), count: counts.get(key) ?? 0 }
  })
}

interface ProjectSessionsPanelProps {
  id: string
  expanded: boolean
  sessions: SessionInfo[]
}

function ProjectSessionsPanel(props: ProjectSessionsPanelProps) {
  const [mounted, setMounted] = createSignal(props.expanded)
  let closeTimer: number | undefined

  createEffect(() => {
    if (props.expanded) {
      if (closeTimer) {
        window.clearTimeout(closeTimer)
        closeTimer = undefined
      }
      setMounted(true)
      return
    }
    if (!mounted()) return
    if (closeTimer) window.clearTimeout(closeTimer)
    closeTimer = window.setTimeout(() => {
      setMounted(false)
      closeTimer = undefined
    }, reducedMotion() ? 0 : 180)
  })

  onCleanup(() => {
    if (closeTimer) window.clearTimeout(closeTimer)
  })

  return (
    <div
      id={props.id}
      class="pp-expansion"
      data-open={props.expanded ? "true" : undefined}
      role="region"
      aria-label="Sessões do projeto"
      aria-hidden={!props.expanded}
      onClick={(event) => event.stopPropagation()}
    >
      <div class="pp-expansion-inner">
        <Show when={mounted()}>
          <ProjectSessionsBody sessions={props.sessions} />
        </Show>
      </div>
    </div>
  )
}

function ProjectSessionsBody(props: { sessions: SessionInfo[] }) {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
  const [search, setSearch] = createSignal("")
  const [limit, setLimit] = createSignal(PAGE_SIZE)
  const [copied, setCopied] = createSignal("")

  let copyTimer: number | undefined

  onCleanup(() => {
    if (copyTimer) window.clearTimeout(copyTimer)
  })

  const history = createMemo(() => activityMonths(props.sessions))
  const historyMax = createMemo(() => Math.max(1, ...history().map((month) => month.count)))
  const totalCost = createMemo(() => props.sessions.reduce((sum, session) => sum + (session.cost ?? 0), 0))
  const lastUpdated = () => props.sessions[0]?.time.updated ?? 0

  const filtered = createMemo(() => {
    const query = search().trim().toLowerCase()
    if (!query) return props.sessions
    return props.sessions.filter((session) =>
      (session.title?.trim() || "Sessão sem título").toLowerCase().includes(query),
    )
  })

  const shown = createMemo(() => filtered().slice(0, Math.min(limit(), RENDER_CAP)))

  const groups = createMemo(() => {
    const result: { key: string; label: string; items: { session: SessionInfo; index: number }[] }[] = []
    const byKey = new Map<string, (typeof result)[number]>()

    shown().forEach((session, index) => {
      const date = new Date(session.time.updated || Date.now())
      const key = monthKey(date)
      let group = byKey.get(key)
      if (!group) {
        group = { key, label: monthLabel(date), items: [] }
        byKey.set(key, group)
        result.push(group)
      }
      group.items.push({ session, index })
    })

    return result
  })

  const shownCount = () => shown().length
  const remaining = () => Math.max(0, filtered().length - shownCount())
  const canMore = () => remaining() > 0 && shownCount() < RENDER_CAP
  const capped = () => filtered().length > RENDER_CAP && shownCount() >= RENDER_CAP
  const increase = () =>
    setLimit((current) => Math.min(current + PAGE_SIZE, RENDER_CAP))

  const builtinServer = () =>
    ctx.servers
      .list()
      .map((id) => ctx.servers.get(id))
      .find((server) => server?.builtin)

  const openSession = (session: SessionInfo) => {
    const server = builtinServer()
    if (!server) {
      ctx.toast.show({
        title: "Não foi possível abrir a sessão",
        description: "O servidor local do app não está disponível.",
        variant: "error",
      })
      return
    }
    ctx.tabs.open({ server: server.id, id: session.id }, { focus: true })
  }

  const copySession = async (id: string) => {
    try {
      await ctx.system.copy(id)
      setCopied(id)
      if (copyTimer) window.clearTimeout(copyTimer)
      copyTimer = window.setTimeout(() => setCopied(""), 1200)
    } catch (cause) {
      ctx.toast.show({
        title: "Não foi possível copiar o ID",
        description: messageOf(cause),
        variant: "error",
      })
    }
  }

  const sessionTitle = (session: SessionInfo) => session.title?.trim() || "Sessão sem título"

  return (
    <div class="pp-sessions">
      <div class="pp-session-summary">
        <span>{formatSessions(props.sessions.length)}</span>
        <span class="pp-meta-sep">·</span>
        <span>{formatCost(totalCost())}</span>
        <span class="pp-meta-sep">·</span>
        <span>última em {lastUpdated() ? formatFullDate(lastUpdated()) : "sem atividade"}</span>
      </div>

      <div
        class="pp-histogram"
        role="img"
        aria-label="Atividade por mês nos últimos 12 meses"
      >
        <For each={history()}>
          {(month, index) => (
            <span
              class="pp-histogram-bar"
              data-current={index() === 11 ? "true" : undefined}
              title={`${month.label}: ${month.count === 1 ? "1 sessão" : `${month.count} sessões`}`}
              style={`height: ${Math.max(2, Math.round((month.count / historyMax()) * 100))}%; --pp-bar-delay: ${index() * 12}ms`}
            />
          )}
        </For>
      </div>

      <ui.TextInput
        class="pp-session-search"
        label="Buscar sessões"
        type="search"
        placeholder="Buscar por título"
        value={search()}
        onInput={(value) => {
          setSearch(value)
          setLimit(PAGE_SIZE)
        }}
      />

      <Show
        when={filtered().length > 0}
        fallback={
          <div class="pp-session-empty">
            {search().trim()
              ? "Nenhuma sessão corresponde à busca."
              : "Nenhuma sessão registrada neste projeto"}
          </div>
        }
      >
        <For each={groups()}>
          {(group) => (
            <div class="pp-session-group">
              <h4 class="pp-month">{group.label}</h4>
              <div class="pp-session-list">
                <For each={group.items}>
                  {(item) => (
                    <div
                      class="pp-session-row"
                      style={`--pp-delay: ${Math.min(item.index, 20) * 8}ms`}
                    >
                      <button
                        type="button"
                        class="pp-session-open"
                        title={sessionTitle(item.session)}
                        onClick={() => openSession(item.session)}
                      >
                        <span class="pp-session-title">{sessionTitle(item.session)}</span>
                        <span class="pp-session-meta">
                          <span>{formatRelative(item.session.time.updated)}</span>
                          <span>·</span>
                          <span>{formatCost(item.session.cost ?? 0)}</span>
                        </span>
                      </button>
                      <ui.IconButton
                        class="pp-session-copy"
                        icon={copied() === item.session.id ? "check" : "copy"}
                        label="Copiar ID da sessão"
                        onClick={() => void copySession(item.session.id)}
                      />
                    </div>
                  )}
                </For>
              </div>
            </div>
          )}
        </For>

        <Show when={canMore()}>
          <div class="pp-session-more">
            <ui.Button size="small" variant="ghost" onClick={increase}>
              Mostrar mais {PAGE_SIZE} · restam {remaining()}
            </ui.Button>
          </div>
        </Show>

        <Show when={capped()}>
          <p class="pp-session-note">
            Mostrando as {RENDER_CAP} sessões mais recentes. Use a busca para encontrar outras.
          </p>
        </Show>
      </Show>
    </div>
  )
}

interface MergeDialogProps {
  source: ProjectRow
  candidates: ProjectRow[]
  onMerged: (sourceID: string) => void
  onClose: () => void
}

function messageOf(cause: unknown): string {
  if (cause instanceof Error) return cause.message
  if (cause && typeof cause === "object" && "message" in cause) {
    return String((cause as { message: unknown }).message)
  }
  return String(cause)
}

function MergeDialog(props: MergeDialogProps) {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui

  const ordered = () =>
    [...props.candidates].sort(
      (a, b) => lastActivity(b.project, b.metrics) - lastActivity(a.project, a.metrics),
    )

  const [targetID, setTargetID] = createSignal(ordered()[0]?.project.id ?? "")
  const [preview, setPreview] = createSignal<MergePreview>()
  const [loading, setLoading] = createSignal(false)
  const [merging, setMerging] = createSignal(false)
  const [error, setError] = createSignal("")

  let token = 0

  const load = async (id: string) => {
    const current = ++token
    setPreview(undefined)
    setError("")
    if (!id) {
      setLoading(false)
      return
    }

    setLoading(true)
    try {
      const result = await ctx.client.rpc(ProjectAdmin).mergePreview({
        sourceID: props.source.project.id,
        targetID: id,
      })
      if (current === token) setPreview(result)
    } catch (cause) {
      if (current === token) setError(messageOf(cause))
    } finally {
      if (current === token) setLoading(false)
    }
  }

  onMount(() => void load(targetID()))

  const changeTarget = (id: string) => {
    setTargetID(id)
    void load(id)
  }

  const options = () =>
    ordered().map((row) => ({
      value: row.project.id,
      label: `${displayName(row.project)} · ${row.project.id.slice(0, 8)} · ${formatRelative(
        lastActivity(row.project, row.metrics),
      )}`,
    }))

  const targetArchivedWarning = () => {
    const current = preview()
    return !!current && current.targetArchived && !current.sourceArchived
  }

  const countRows = () => {
    const current = preview()
    if (!current) return [] as [string, number][]
    return [
      ["Sessões", current.sessions],
      ["Sessões v2", current.sessionsV2],
      ["Permissões", current.permissions],
      ["Diretórios", current.directories],
      ["Worktrees", current.worktrees],
      ["Automações", current.automations],
    ] as [string, number][]
  }

  const runMerge = async () => {
    const target = targetID()
    if (!target || !preview() || merging()) return

    setMerging(true)
    try {
      const result = await ctx.client.rpc(ProjectAdmin).merge({
        sourceID: props.source.project.id,
        targetID: target,
      })
      ctx.toast.show({
        title: `Projeto fundido: ${result.moved.sessions} sessões, ${result.moved.permissions} permissões, ${result.moved.automations} automações`,
        description: `Backup: ${result.backupPath}`,
        variant: "success",
      })
      props.onMerged(props.source.project.id)
      props.onClose()
    } catch (cause) {
      ctx.toast.show({
        title: "Não foi possível fundir os projetos",
        description: messageOf(cause),
        variant: "error",
      })
    } finally {
      setMerging(false)
    }
  }

  return (
    <ui.Dialog
      title="Fundir projetos"
      description={`Origem: ${displayName(props.source.project)} · id ${props.source.project.id.slice(0, 8)}`}
      size="large"
      footer={
        <div class="pp-inline">
          <ui.Button variant="ghost" onClick={props.onClose}>
            Cancelar
          </ui.Button>
          <ui.Button
            variant="contrast"
            busy={merging()}
            disabled={!targetID() || !preview() || loading() || merging()}
            onClick={() => void runMerge()}
          >
            Fundir
          </ui.Button>
        </div>
      }
    >
      <div class="pp-dialog-field">
        <ui.Select
          label="Projeto de destino"
          options={options()}
          value={targetID()}
          onChange={changeTarget}
          placeholder="Escolha o projeto de destino"
        />

        <div class="pp-check">
          <span>
            As sessões, permissões, automações, diretórios e worktrees da origem serão movidos para o
            destino. A linha de origem será apagada.
          </span>
          <span>
            Um backup do banco é gravado em ~/.local/share/opencode/backups/projects-panel/ antes de
            qualquer escrita.
          </span>
        </div>

        <Show when={targetArchivedWarning()}>
          <div class="pp-check" data-tone="warning">
            O destino está arquivado. As sessões e referências da origem serão movidas para um projeto
            arquivado.
          </div>
        </Show>

        <Show when={loading()}>
          <div class="pp-loading">
            <ui.Loader size="small" />
          </div>
        </Show>

        <Show when={error()}>
          <div class="pp-check" data-tone="error">
            {error()}
          </div>
        </Show>

        <Show when={preview()}>
          <div class="pp-merge-counts">
            <For each={countRows()}>
              {(item) => (
                <>
                  <span>{item[0]}</span>
                  <b>{item[1]}</b>
                </>
              )}
            </For>
          </div>
        </Show>
      </div>
    </ui.Dialog>
  )
}

interface ColorDialogProps {
  project: Project
  onSaved: (project: Project) => void
  onClose: () => void
}

function ColorDialog(props: ColorDialogProps) {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
  const [saving, setSaving] = createSignal(false)

  const choose = async (value: string) => {
    if (saving()) return
    setSaving(true)
    try {
      const updated = await ctx.client.project.update({
        projectID: props.project.id,
        icon: { color: value },
      })
      props.onSaved(updated)
      props.onClose()
    } catch (cause) {
      ctx.toast.show({
        title: "Não foi possível salvar a cor",
        description: cause instanceof Error ? cause.message : String(cause),
        variant: "error",
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <ui.Dialog
      title="Cor do ícone"
      description={props.project.canonical}
      footer={
        <ui.Button variant="ghost" onClick={props.onClose}>
          Fechar
        </ui.Button>
      }
    >
      <div class="pp-swatches">
        <For each={COLORS}>
          {(color) => (
            <button
              type="button"
              class="pp-swatch"
              style={{ background: `var(--v2-avatar-bg-${color.value})` }}
              aria-label={`Cor ${color.label}`}
              aria-pressed={props.project.icon?.color === color.value}
              disabled={saving()}
              onClick={() => void choose(color.value)}
            />
          )}
        </For>
      </div>
      <div style={{ "padding-top": "12px" }}>
        <ui.Button variant="ghost-muted" size="small" disabled={saving() || !props.project.icon?.color} onClick={() => void choose("")}>
          Remover cor
        </ui.Button>
      </div>
    </ui.Dialog>
  )
}

interface PathDialogProps {
  project: Project
  onSaved: (project: Project) => void
  onClose: () => void
}

interface CheckStatus {
  tone: "muted" | "ok" | "warning" | "error"
  title: string
  detail: string
  canSave: boolean
}

function sourceLabel(source: string): string {
  if (source === "opencode") return "arquivo opencode"
  if (source === "remote") return "remote origin"
  if (source === "root") return "commit raiz"
  return "desconhecida"
}

function PathDialog(props: PathDialogProps) {
  const ctx = usePlugin<typeof definition>()
  const ui = ctx.ui
  const [value, setValue] = createSignal(props.project.canonical)
  const [info, setInfo] = createSignal<PathInfo>()
  const [checking, setChecking] = createSignal(false)
  const [saving, setSaving] = createSignal(false)

  const update = (next: string) => {
    setValue(next)
    setInfo(undefined)
  }

  const check = async () => {
    const target = value().trim()
    if (!target) return
    setChecking(true)
    try {
      const result = await ctx.main(Fs).inspectPath({ path: target })
      setValue(result.path)
      setInfo(result)
    } catch (cause) {
      ctx.toast.show({
        title: "Não foi possível verificar o caminho",
        description: cause instanceof Error ? cause.message : String(cause),
        variant: "error",
      })
    } finally {
      setChecking(false)
    }
  }

  const status = createMemo<CheckStatus>(() => {
    const result = info()
    if (!result) {
      return {
        tone: "muted",
        title: "Verifique o caminho antes de salvar.",
        detail: "A verificação confere se a pasta existe e qual id de projeto ela resolve.",
        canSave: false,
      }
    }
    if (!result.exists) {
      return { tone: "error", title: "Caminho não encontrado.", detail: result.error, canSave: false }
    }
    if (!result.isDirectory) {
      return { tone: "error", title: "O caminho não é uma pasta.", detail: result.error, canSave: false }
    }
    if (result.resolvedId && result.resolvedId === props.project.id) {
      return {
        tone: "ok",
        title: "Caminho confirmado para este projeto.",
        detail: `Id ${result.resolvedId} (${sourceLabel(result.source)}).`,
        canSave: true,
      }
    }
    if (result.resolvedId) {
      return {
        tone: "error",
        title: "O caminho resolve para outro id.",
        detail: `Encontrado ${result.resolvedId} (${sourceLabel(result.source)}); esperado ${props.project.id}. Salvar apontaria o projeto para outro repositório e a próxima abertura criaria um projeto novo.`,
        canSave: false,
      }
    }
    return {
      tone: "warning",
      title: "Não foi possível resolver o id deste caminho.",
      detail:
        "Sem arquivo opencode, sem remote origin e sem commit raiz. Salvar é possível, mas a próxima abertura pode criar um projeto novo.",
      canSave: true,
    }
  })

  const save = async () => {
    const result = info()
    if (!result || !status().canSave || saving()) return
    const warning =
      status().tone === "warning" ? "\n\nO id não pôde ser confirmado; a próxima abertura pode criar um projeto novo." : ""
    const confirmed = await ctx.dialogs.confirm({
      title: "Alterar caminho do projeto",
      description: `${props.project.canonical} → ${result.path}${warning}`,
      confirm: "Alterar caminho",
    })
    if (!confirmed) return

    setSaving(true)
    try {
      const updated = await ctx.client.project.update({
        projectID: props.project.id,
        canonical: result.path,
      })
      props.onSaved(updated)
      ctx.toast.show({ title: "Caminho atualizado", description: result.path, variant: "success" })
      props.onClose()
    } catch (cause) {
      ctx.toast.show({
        title: "Não foi possível salvar o caminho",
        description: cause instanceof Error ? cause.message : String(cause),
        variant: "error",
      })
    } finally {
      setSaving(false)
    }
  }

  const detail = () => {
    const result = info()
    if (!result) return [] as string[]
    const lines: string[] = []
    if (result.repoRoot) lines.push(`Repositório: ${result.repoRoot}`)
    if (result.remote) lines.push(`Remote: ${result.remote}`)
    if (result.rootCommits[0]) lines.push(`Commit raiz: ${result.rootCommits[0]}`)
    return lines
  }

  return (
    <ui.Dialog
      title="Editar caminho"
      description={`Projeto ${displayName(props.project)} · id ${props.project.id}`}
      size="large"
      footer={
        <div class="pp-inline">
          <ui.Button variant="ghost" onClick={props.onClose}>
            Cancelar
          </ui.Button>
          <ui.Button variant="neutral" busy={checking()} disabled={!value().trim()} onClick={() => void check()}>
            Verificar
          </ui.Button>
          <ui.Button
            variant="contrast"
            busy={saving()}
            disabled={!status().canSave || checking()}
            onClick={() => void save()}
          >
            Salvar caminho
          </ui.Button>
        </div>
      }
    >
      <div class="pp-dialog-field">
        <ui.TextInput
          label="Caminho do projeto"
          value={value()}
          onInput={update}
          onSubmit={() => void check()}
          size="large"
          autofocus
        />
        <div class="pp-check" data-tone={status().tone}>
          <span>{status().title}</span>
          <span class="pp-code">{status().detail}</span>
          <Show when={detail().length > 0}>
            <For each={detail()}>{(line) => <span class="pp-code">{line}</span>}</For>
          </Show>
        </div>
      </div>
    </ui.Dialog>
  )
}
