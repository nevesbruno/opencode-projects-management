import { Command, Plugin, SettingsPage, Style } from "@opencode/plugin/gui"
import { definition } from "./gui/definition"
import { main } from "./gui/main"
import { ProjectsPage } from "./gui/page"
import { styles } from "./gui/styles"

export default Plugin.define({
  ...definition,
  setup(ctx) {
    ctx.add(Style, styles)

    ctx.add(SettingsPage, {
      id: "projects-panel",
      icon: "folder",
      get title() {
        return "Manutenção de projetos"
      },
      get entries() {
        return [
          {
            id: "projects-panel",
            title: "Manutenção de projetos",
            description: "Manutenção da base de projetos",
            keywords: "projetos projects grupos duplicados arquivados custo sessões",
          },
        ]
      },
      render: () => <ProjectsPage />,
    })

    ctx.add(Command, () => ({
      id: "manage",
      title: "Gerenciar projetos",
      description: "Abre a manutenção da base de projetos",
      keywords: "projetos projects grupos arquivados duplicados",
      group: "Projetos",
      run: () => ctx.layout.settings("projects-panel"),
    }))
  },
  main,
})
