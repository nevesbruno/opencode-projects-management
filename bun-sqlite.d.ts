declare module "bun:sqlite" {
  interface RunResult {
    changes: number
    lastInsertRowid: number | bigint
  }

  interface Statement<T> {
    get(...params: unknown[]): T | null
    all(...params: unknown[]): T[]
    run(...params: unknown[]): RunResult
  }

  export class Database {
    constructor(filename: string, options?: { readonly?: boolean; create?: boolean })
    exec(sql: string): void
    query<T = unknown>(sql: string): Statement<T>
    close(): void
  }
}
