import { Schema } from "effect"
import { Rpc } from "@opencode/plugin/rpc"

const Icon = Schema.Struct({
  url: Schema.optionalKey(Schema.String),
  override: Schema.optionalKey(Schema.String),
  color: Schema.optionalKey(Schema.String),
})

const Commands = Schema.Struct({
  start: Schema.optionalKey(Schema.String),
})

export const ProjectInfo = Schema.Struct({
  id: Schema.String,
  canonical: Schema.String,
  vcs: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  icon: Schema.optionalKey(Icon),
  commands: Schema.optionalKey(Commands),
  time: Schema.Struct({
    created: Schema.Number,
    updated: Schema.Number,
    active: Schema.Number,
    archived: Schema.optionalKey(Schema.Number),
  }),
  sandboxes: Schema.Array(Schema.String),
})

export type ProjectInfo = typeof ProjectInfo.Type

const MergeMoved = Schema.Struct({
  sessions: Schema.Number,
  sessionsV2: Schema.Number,
  permissions: Schema.Number,
  directories: Schema.Number,
  worktrees: Schema.Number,
  automations: Schema.Number,
})

export type MergeMoved = typeof MergeMoved.Type

const MergePreview = Schema.Struct({
  sessions: Schema.Number,
  sessionsV2: Schema.Number,
  permissions: Schema.Number,
  directories: Schema.Number,
  worktrees: Schema.Number,
  automations: Schema.Number,
  sourceArchived: Schema.Boolean,
  targetArchived: Schema.Boolean,
})

export type MergePreview = typeof MergePreview.Type

const MergeEntry = Schema.Struct({
  id: Schema.String,
  createdAt: Schema.Number,
  sourceID: Schema.String,
  sourceName: Schema.String,
  sourcePath: Schema.String,
  targetID: Schema.String,
  targetName: Schema.String,
  targetPath: Schema.String,
  counts: MergeMoved,
  backupPath: Schema.String,
  backupExists: Schema.Boolean,
  undone: Schema.Boolean,
  restorable: Schema.Boolean,
})

export type MergeEntry = typeof MergeEntry.Type

const UndoRestored = Schema.Struct({
  project: ProjectInfo,
  sessions: Schema.Number,
  sessionsV2: Schema.Number,
  permissions: Schema.Number,
  automations: Schema.Number,
  directories: Schema.Number,
  worktrees: Schema.Number,
})

export type UndoRestored = typeof UndoRestored.Type

const MergeIDs = Schema.Struct({
  sourceID: Schema.String,
  targetID: Schema.String,
})

const MergeJob = Schema.Struct({
  id: Schema.String,
  sourceID: Schema.String,
  targetID: Schema.String,
  sourceName: Schema.String,
  targetName: Schema.String,
  status: Schema.String,
  createdAt: Schema.Number,
  startedAt: Schema.optionalKey(Schema.Number),
  finishedAt: Schema.optionalKey(Schema.Number),
  moved: Schema.optionalKey(MergeMoved),
  backupPath: Schema.optionalKey(Schema.String),
  error: Schema.optionalKey(Schema.String),
})

export type MergeJob = typeof MergeJob.Type

const MergeErrors = {
  invalid_id: Schema.toStandardSchemaV1(Schema.Struct({ projectID: Schema.String })),
  same_project: Schema.toStandardSchemaV1(
    Schema.Struct({ sourceID: Schema.String, targetID: Schema.String }),
  ),
  not_found: Schema.toStandardSchemaV1(Schema.Struct({ projectID: Schema.String })),
  database_missing: Schema.toStandardSchemaV1(Schema.Struct({ path: Schema.String })),
  write_failed: Schema.toStandardSchemaV1(Schema.Struct({ message: Schema.String })),
}

export const ProjectAdmin = Rpc.define({
  id: "projects-panel",
  methods: {
    setArchived: {
      input: Schema.toStandardSchemaV1(
        Schema.Struct({
          projectID: Schema.String,
          archived: Schema.Boolean,
        }),
      ),
      output: Schema.toStandardSchemaV1(
        Schema.Struct({
          project: ProjectInfo,
        }),
      ),
      errors: {
        invalid_id: Schema.toStandardSchemaV1(Schema.Struct({ projectID: Schema.String })),
        database_missing: Schema.toStandardSchemaV1(Schema.Struct({ path: Schema.String })),
        not_found: Schema.toStandardSchemaV1(Schema.Struct({ projectID: Schema.String })),
        write_failed: Schema.toStandardSchemaV1(Schema.Struct({ message: Schema.String })),
      },
    },
    setArchivedMany: {
      input: Schema.toStandardSchemaV1(
        Schema.Struct({
          projectIDs: Schema.Array(Schema.String),
          archived: Schema.Boolean,
        }),
      ),
      output: Schema.toStandardSchemaV1(
        Schema.Struct({
          updated: Schema.Number,
        }),
      ),
      errors: {
        invalid_id: Schema.toStandardSchemaV1(Schema.Struct({ projectID: Schema.String })),
        database_missing: Schema.toStandardSchemaV1(Schema.Struct({ path: Schema.String })),
        write_failed: Schema.toStandardSchemaV1(Schema.Struct({ message: Schema.String })),
      },
    },
    mergePreview: {
      input: Schema.toStandardSchemaV1(MergeIDs),
      output: Schema.toStandardSchemaV1(MergePreview),
      errors: MergeErrors,
    },
    enqueueMerge: {
      input: Schema.toStandardSchemaV1(MergeIDs),
      output: Schema.toStandardSchemaV1(MergeJob),
      errors: {
        ...MergeErrors,
        queue_full: Schema.toStandardSchemaV1(Schema.Struct({ message: Schema.String })),
        source_busy: Schema.toStandardSchemaV1(Schema.Struct({ sourceID: Schema.String })),
      },
    },
    listMergeJobs: {
      input: Schema.toStandardSchemaV1(Schema.Undefined),
      output: Schema.toStandardSchemaV1(Schema.Array(MergeJob)),
    },
    cancelMergeJob: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ id: Schema.String })),
      output: Schema.toStandardSchemaV1(Schema.Struct({ cancelled: Schema.Boolean })),
      errors: {
        invalid_id: Schema.toStandardSchemaV1(Schema.Struct({ id: Schema.String })),
        not_found: Schema.toStandardSchemaV1(Schema.Struct({ id: Schema.String })),
        not_cancellable: Schema.toStandardSchemaV1(Schema.Struct({ message: Schema.String })),
        write_failed: Schema.toStandardSchemaV1(Schema.Struct({ message: Schema.String })),
      },
    },
    listMerges: {
      input: Schema.toStandardSchemaV1(Schema.Undefined),
      output: Schema.toStandardSchemaV1(Schema.Array(MergeEntry)),
    },
    undoMerge: {
      input: Schema.toStandardSchemaV1(
        Schema.Struct({
          id: Schema.String,
        }),
      ),
      output: Schema.toStandardSchemaV1(
        Schema.Struct({
          restored: UndoRestored,
          backupPath: Schema.String,
        }),
      ),
      errors: {
        invalid_id: Schema.toStandardSchemaV1(Schema.Struct({ id: Schema.String })),
        journal_missing: Schema.toStandardSchemaV1(Schema.Struct({ id: Schema.String })),
        source_exists: Schema.toStandardSchemaV1(Schema.Struct({ sourceID: Schema.String })),
        target_missing: Schema.toStandardSchemaV1(Schema.Struct({ targetID: Schema.String })),
        write_failed: Schema.toStandardSchemaV1(Schema.Struct({ message: Schema.String })),
      },
    },
  },
  events: {},
})
