import { Plugin } from "@opencode/plugin"
import { setProjectArchived, setProjectsArchived } from "./project-archive"
import { listMerges as listProjectMerges, mergePreview, undoMerge } from "./project-merge"
import { getMergeQueue } from "./project-queue"
import { ProjectAdmin } from "./rpc"

export default Plugin.define({
  id: "projects-panel",
  async setup(ctx) {
    const queue = getMergeQueue()
    await ctx.rpc.register(ProjectAdmin, {
      setArchived: async (input, context) => {
        const result = setProjectArchived(input.projectID, input.archived)
        if (result.ok) return { project: result.project }

        const error = result.error
        if (error.type === "invalid_id") {
          return context.error("invalid_id", error.message, { projectID: error.projectID })
        }
        if (error.type === "database_missing") {
          return context.error("database_missing", error.message, { path: error.path })
        }
        if (error.type === "not_found") {
          return context.error("not_found", error.message, { projectID: error.projectID })
        }
        return context.error("write_failed", error.message, { message: error.message })
      },
      setArchivedMany: async (input, context) => {
        const result = setProjectsArchived(input.projectIDs, input.archived)
        if (result.ok) return { updated: result.updated }

        const error = result.error
        if (error.type === "invalid_id") {
          return context.error("invalid_id", error.message, { projectID: error.projectID })
        }
        if (error.type === "database_missing") {
          return context.error("database_missing", error.message, { path: error.path })
        }
        return context.error("write_failed", error.message, { message: error.message })
      },
      mergePreview: async (input, context) => {
        const result = mergePreview(input.sourceID, input.targetID)
        if (result.ok) return result.preview

        const error = result.error
        if (error.type === "invalid_id") {
          return context.error("invalid_id", error.message, { projectID: error.projectID })
        }
        if (error.type === "same_project") {
          return context.error("same_project", error.message, {
            sourceID: error.sourceID,
            targetID: error.targetID,
          })
        }
        if (error.type === "not_found") {
          return context.error("not_found", error.message, { projectID: error.projectID })
        }
        if (error.type === "database_missing") {
          return context.error("database_missing", error.message, { path: error.path })
        }
        return context.error("write_failed", error.message, { message: error.message })
      },
      enqueueMerge: async (input, context) => {
        const result = queue.enqueue({ sourceID: input.sourceID, targetID: input.targetID })
        if (result.ok) return result.job

        const error = result.error
        if (error.type === "invalid_id") return context.error("invalid_id", error.message, { projectID: error.projectID })
        if (error.type === "same_project") return context.error("same_project", error.message, { sourceID: error.sourceID, targetID: error.targetID })
        if (error.type === "not_found") return context.error("not_found", error.message, { projectID: error.projectID })
        if (error.type === "queue_full") return context.error("queue_full", error.message, { message: error.message })
        if (error.type === "source_busy") return context.error("source_busy", error.message, { sourceID: error.sourceID })
        return context.error("write_failed", error.message || "Falha ao enfileirar.", { message: error.message || "Falha ao enfileirar." })
      },
      listMergeJobs: async () => queue.list(),
      cancelMergeJob: async (input, context) => {
        const result = queue.cancel(input.id)
        if (result.ok) return { cancelled: true }
        const error = result.error
        if (error.type === "not_found") return context.error("not_found", error.message, { id: error.id || input.id })
        if (error.type === "not_cancellable") return context.error("not_cancellable", error.message, { message: error.message })
        return context.error("write_failed", error.message, { message: error.message })
      },
      listMerges: async () => listProjectMerges(),
      undoMerge: async (input, context) => {
        const result = undoMerge(input.id)
        if (result.ok) return { restored: result.restored, backupPath: result.backupPath }

        const error = result.error
        if (error.type === "invalid_id") {
          return context.error("invalid_id", error.message, { id: error.id })
        }
        if (error.type === "journal_missing") {
          return context.error("journal_missing", error.message, { id: error.id })
        }
        if (error.type === "source_exists") {
          return context.error("source_exists", error.message, { sourceID: error.sourceID })
        }
        if (error.type === "target_missing") {
          return context.error("target_missing", error.message, { targetID: error.targetID })
        }
        return context.error("write_failed", error.message, { message: error.message })
      },
    })
  },
})
