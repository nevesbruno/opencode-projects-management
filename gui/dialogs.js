"use strict";

const data = require("./data");

const COLORS = [
  { value: "orange", label: "Laranja" },
  { value: "yellow", label: "Amarelo" },
  { value: "cyan", label: "Ciano" },
  { value: "green", label: "Verde" },
  { value: "red", label: "Vermelho" },
  { value: "pink", label: "Rosa" },
  { value: "blue", label: "Azul" },
  { value: "purple", label: "Roxo" },
  { value: "gray", label: "Cinza" },
];

function createDialogs(app) {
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

  function color(view) {
    const dialog = app.state.dialog.color;
    const project = dialog.project;
    const current = project && project.icon && project.icon.color ? project.icon.color : "";
    const version = ["color", app.changed.Version(), dialog.saving, current].join("|");
    return view.Memo("color-dialog", version, function () {
      return ui.col({ w: "full", gap: 12, pad: 4 }, [
        project ? ui.text(project.canonical, { size: 11, color: "text-weak", truncate: true }) : null,
        ui.row({ gap: 8, wrap: true }, COLORS.map(function (color) {
          return ui.button({
            text: color.label,
            size: "small",
            variant: current === color.value ? "contrast" : "outline",
            disabled: dialog.saving,
            onPress: view.Handler(function () { app.chooseColor(color.value); }),
          });
        })),
        ui.row({ gap: 8 }, [
          ui.button({ text: "Remover cor", size: "small", variant: "ghost-muted", disabled: dialog.saving || !current, onPress: view.Handler(function () { app.chooseColor(""); }) }),
          ui.button({ text: "Fechar", size: "small", variant: "ghost", onPress: view.Handler(function () { app.closeDialog(); }) }),
        ]),
      ]);
    });
  }

  function path(view) {
    const dialog = app.state.dialog.path;
    const status = app.pathStatus();
    const toneColor = { muted: "text-weak", ok: "status-success", warning: "status-warning", error: "status-danger" }[status.tone];
    const version = ["path", app.changed.Version(), dialog.checking, dialog.saving, app.editors.path.Version(), status.title, dialog.info ? dialog.info.path : ""].join("|");
    return view.Memo("path-dialog", version, function () {
      return ui.col({ w: "full", gap: 10, pad: 4 }, [
        dialog.project ? ui.text(dialog.project.canonical, { size: 11, color: "text-weak", truncate: true }) : null,
        ui.field({ editor: app.editors.path, placeholder: "/caminho/do/projeto", mono: true, clearable: true }),
        ui.row({ gap: 8, align: "center" }, [
          ui.button({ text: "Verificar", size: "small", variant: "ghost-muted", loading: dialog.checking, onPress: view.Handler(function () { app.checkPath(); }) }),
          ui.button({ text: "Salvar caminho", size: "small", variant: "primary", disabled: !status.canSave || dialog.saving, loading: dialog.saving, onPress: view.Handler(function () { app.savePath(); }) }),
        ]),
        ui.box({ w: "full", pad: 10, radius: 6, fill: "surface-2" }, [
          ui.col({ gap: 4 }, [
            ui.text(status.title, { size: 12, weight: "semibold", color: toneColor }),
            status.detail ? ui.text(status.detail, { size: 11, color: "text-weak" }) : null,
          ]),
        ]),
      ]);
    });
  }

  function merge(view) {
    const dialog = app.state.dialog.merge;
    const preview = dialog.preview;
    const version = ["merge", app.changed.Version(), dialog.targetID, dialog.loading, dialog.error, dialog.merging, preview ? Object.keys(preview).join(",") + ":" + (preview.sessions || 0) : ""].join("|");
    const options = dialog.candidates.map(function (candidate) {
      return { value: candidate.id, label: candidate.label };
    });
    const counts = preview ? [
      ["Sessões", preview.sessions || 0],
      ["Sessões v2", preview.sessionsV2 || 0],
      ["Permissões", preview.permissions || 0],
      ["Diretórios", preview.directories || 0],
      ["Worktrees", preview.worktrees || 0],
      ["Automações", preview.automations || 0],
    ] : [];

    return view.Memo("merge-dialog", version, function () {
      return ui.col({ w: "full", gap: 10, pad: 4 }, [
        dialog.source ? ui.text("Origem: " + dialog.source.name, { size: 12, weight: "semibold" }) : null,
        dialog.source ? ui.text(dialog.source.canonical, { size: 11, color: "text-weak", truncate: true }) : null,
        ui.text("Projeto de destino", { size: 11, color: "text-faint" }),
        ui.select({ value: dialog.targetID, options: options, onChange: view.Handler(function (ev) { app.loadMergePreview(ev.value); }) }),
        dialog.loading ? ui.row({ gap: 8, align: "center" }, [ui.loader({}), ui.text("Calculando o que será movido…", { size: 11, color: "text-weak" })]) : null,
        dialog.error ? ui.text(dialog.error, { size: 11, color: "status-danger" }) : null,
        preview
          ? ui.col({ w: "full", gap: 4 }, counts.map(function (pair) {
              return ui.row({ w: "full", justify: "between" }, [
                ui.text(pair[0], { size: 11, color: "text-weak" }),
                ui.text(String(pair[1]), { size: 11, tabular: true }),
              ]);
            }))
          : null,
        preview && preview.targetArchived && !preview.sourceArchived
          ? ui.text("O destino está arquivado e a origem não.", { size: 11, color: "status-warning" })
          : null,
        ui.text("A fusão roda em segundo plano. Você pode acompanhar na fila de fusões.", { size: 11, color: "text-faint" }),
        ui.row({ gap: 8 }, [
          ui.button({ text: "Fundir", variant: "danger", size: "small", disabled: !preview || dialog.merging, loading: dialog.merging, onPress: view.Handler(function () { app.runMerge(); }) }),
          ui.button({ text: "Cancelar", variant: "ghost", size: "small", onPress: view.Handler(function () { app.closeDialog(); }) }),
        ]),
      ]);
    });
  }

  function noop() {}

  return { color: color, path: path, merge: merge };
}

module.exports = { createDialogs, COLORS };
