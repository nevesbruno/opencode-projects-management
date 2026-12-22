import { Schema } from "effect"
import { Ipc } from "@opencode/plugin/gui"

export const PathInfo = Schema.Struct({
  path: Schema.String,
  exists: Schema.Boolean,
  isDirectory: Schema.Boolean,
  isGit: Schema.Boolean,
  repoRoot: Schema.String,
  commonDir: Schema.String,
  remote: Schema.String,
  normalizedRemote: Schema.String,
  rootCommits: Schema.Array(Schema.String),
  opencodeFileId: Schema.String,
  resolvedId: Schema.String,
  source: Schema.String,
  error: Schema.String,
})

export type PathInfo = typeof PathInfo.Type

export const Fs = Ipc.define({
  id: "projects-panel.fs",
  methods: {
    home: {
      output: Schema.Struct({ home: Schema.String }),
    },
    inspectPath: {
      input: Schema.Struct({ path: Schema.String }),
      output: PathInfo,
    },
  },
})
