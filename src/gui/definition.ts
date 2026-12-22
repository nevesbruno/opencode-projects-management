import { Schema } from "effect"
import { Plugin, Store } from "@opencode/plugin/gui"
import spark from "./icons/spark.svg?raw"

export const Preferences = Schema.Struct({
  groups: Schema.Record(Schema.String, Schema.String),
  names: Schema.Array(Schema.String),
  collapsed: Schema.Array(Schema.String),
  showArchived: Schema.Boolean,
  grouped: Schema.Boolean,
})

export type PreferencesValue = typeof Preferences.Type

export interface Preferences {
  groups: Record<string, string>
  names: string[]
  collapsed: string[]
  showArchived: boolean
  grouped: boolean
}

export function snapshot(value: PreferencesValue): Preferences {
  return {
    groups: { ...value.groups },
    names: [...value.names],
    collapsed: [...value.collapsed],
    showArchived: value.showArchived,
    grouped: value.grouped,
  }
}

export const definition = Plugin.define({
  icons: { spark },
  stores: {
    prefs: Store.global(Preferences, {
      groups: {},
      names: [],
      collapsed: [],
      showArchived: false,
      grouped: true,
    }),
  },
})
