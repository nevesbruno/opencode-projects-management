import type { Plugin } from "@opencode/plugin/gui"
import { Fs } from "./contract"
import { homePath, inspectPath } from "./inspect"

export const main: Plugin.MainSetup = (ctx) => {
  ctx.provide(Fs, {
    home: () => ({ home: homePath() }),
    inspectPath: (input, caller) => inspectPath(input, caller.signal),
  })
}
