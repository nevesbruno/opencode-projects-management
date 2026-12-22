"use strict";

const plugin = require("@opencode/plugin");
const { createApp } = require("./app");
const { createPage } = require("./page");
const { createDialogs } = require("./dialogs");

module.exports = plugin.defineWindow((ctx) => {
  const Layout = ctx.GetService("Layout");
  const app = createApp(ctx);
  const page = createPage(app);
  const dialogs = createDialogs(app);

  ctx.AddSettingsPage({
    id: "projects-panel",
    title: "Manutenção de projetos",
    description: "Manutenção da base de projetos",
    icon: "folder",
    entries: [
      {
        id: "projects-panel",
        title: "Gerenciar projetos",
        description: "Abre o painel de manutenção da base de projetos",
        keywords: "projetos grupos duplicados arquivar fundir caminho cor sessões",
      },
    ],
    render: function (view, props) {
      return page.render(view, props);
    },
  });

  ctx.AddCommand({
    id: "manage",
    title: "Gerenciar projetos",
    description: "Abre a manutenção da base de projetos",
    keywords: "projetos duplicados arquivar fundir grupo",
    run: function () {
      Layout.OpenSettings("projects-panel");
    },
  });

  ctx.AddDialog({
    id: "color",
    title: "Cor do ícone",
    size: "small",
    render: function (view, props) {
      return dialogs.color(view, props);
    },
  });

  ctx.AddDialog({
    id: "path",
    title: "Caminho do projeto",
    size: "medium",
    render: function (view, props) {
      return dialogs.path(view, props);
    },
  });

  ctx.AddDialog({
    id: "merge",
    title: "Fundir projetos",
    size: "tall",
    render: function (view, props) {
      return dialogs.merge(view, props);
    },
  });
});
