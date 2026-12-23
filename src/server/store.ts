import { createRequire } from 'node:module'
import initSqlJs, { type Database } from 'sql.js'
import { mkdirSync, existsSync, readFileSync, writeFileSync, renameSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Asset, Output, Project, Run, Session, Task } from '../shared/types'
import { DEFAULT_SESSION } from '../shared/types'
import type { UgcProject, UgcJob } from '../shared/ugc'

type Records = { projects: Project; phase1_projects: import('../shared/phase1').Phase1Project; tasks: Task; assets: Asset; outputs: Output; runs: Run; ugc: UgcProject; ugcJobs: UgcJob; imageJobs: import('../shared/image').ImageJob; preferences: unknown }
export const now = () => new Date().toISOString()
export const id = () => randomUUID()
export class Store {
  private constructor(readonly root: string, private db: Database) {}
  static async open(root: string) {
    mkdirSync(join(root, 'assets'), { recursive: true })
    const require = createRequire(import.meta.url)
    const SQL = await initSqlJs({ locateFile: () => require.resolve('sql.js/dist/sql-wasm.wasm') })
    const path = join(root, 'workspace.sqlite')
    let db: Database
    try { db = existsSync(path) ? new SQL.Database(readFileSync(path)) : new SQL.Database() }
    catch { throw new Error(`The workspace database could not be read. A backup may be available at ${path}.backup. Your files have not been overwritten.`) }
    db.run('CREATE TABLE IF NOT EXISTS records (collection TEXT NOT NULL, id TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(collection, id)); PRAGMA user_version = 1;')
    const store = new Store(root, db)
    for (const run of store.all('runs').filter(r => r.status === 'running')) {
      store.put('runs', { ...run, status: 'interrupted', finishedAt: now(), error: 'The app closed during this request. Your draft is retained. Review before retrying; the provider may have processed the request.' })
    }
    return store
  }
  all<K extends keyof Records>(collection: K): Records[K][] {
    const rows = this.db.exec('SELECT value FROM records WHERE collection = ? ORDER BY rowid', [collection])
    return (rows[0]?.values ?? []).map(row => JSON.parse(String(row[0])))
  }
  get<K extends keyof Records>(collection: K, recordId: string): Records[K] | undefined {
    const rows = this.db.exec('SELECT value FROM records WHERE collection = ? AND id = ?', [collection, recordId])
    return rows[0]?.values[0] ? JSON.parse(String(rows[0].values[0][0])) : undefined
  }
  require<K extends keyof Records>(collection: K, recordId: string): Records[K] {
    const record = this.get(collection, recordId)
    if (!record) throw new Error('This record no longer exists. Refresh the workspace.')
    return record
  }
  put<K extends keyof Records>(collection: K, record: Records[K] & { id: string }): Records[K] {
    return this.transaction(() => { this.write(collection, record.id, record); return record })
  }
  write(collection: keyof Records, recordId: string, value: unknown) {
    this.db.run('INSERT INTO records(collection,id,value) VALUES(?,?,?) ON CONFLICT(collection,id) DO UPDATE SET value=excluded.value', [collection, recordId, JSON.stringify(value)])
  }
  transaction<T>(fn: () => T): T {
    this.db.run('BEGIN TRANSACTION')
    let value: T
    try { value = fn(); this.db.run('COMMIT') } catch (error) { this.db.run('ROLLBACK'); throw error }
    this.flush()
    return value
  }
  flush() {
    const path = join(this.root, 'workspace.sqlite')
    const temp = `${path}.tmp`
    writeFileSync(temp, Buffer.from(this.db.export()), { flush: true })
    if (existsSync(path)) copyFileSync(path, `${path}.backup`)
    renameSync(temp, path)
  }
  session(): Session { return (this.get('preferences', 'session') as Session | undefined) ?? { ...DEFAULT_SESSION } }
  setSession(patch: Partial<Session>) { const next = { ...this.session(), ...patch }; this.put('preferences', { ...next, id: 'session' }); return next }
  assetPath(assetId: string) {
    if (!/^[a-f0-9-]{36}$/.test(assetId)) throw new Error('Invalid asset identifier.')
    return join(this.root, 'assets', assetId)
  }
  assertAssets(projectId: string, ids: string[]) {
    for (const assetId of ids) if (this.require('assets', assetId).projectId !== projectId) throw new Error('References must belong to this project.')
  }
  selectOutput(task: Task, outputId: string | null) {
    if (outputId && this.require('outputs', outputId).taskId !== task.id) throw new Error('This version belongs to a different task.')
  }
  saveOutput(output: Output, run?: Run) {
    const task = this.require('tasks', output.taskId)
    if (output.projectId !== task.projectId) throw new Error('Output project does not match task.')
    return this.transaction(() => {
      this.write('outputs', output.id, output)
      this.write('tasks', task.id, { ...task, selectedOutputId: output.id, updatedAt: now() })
      const project = this.require('projects', task.projectId)
      this.write('projects', project.id, { ...project, updatedAt: now() })
      if (run) this.write('runs', run.id, run)
      return output
    })
  }
  lineage(task: Task): Output[] {
    const outputs: Output[] = []; const seen = new Set<string>()
    let next = task.selectedOutputId
    while (next) {
      if (seen.has(next)) throw new Error('Invalid version chain.')
      seen.add(next)
      const output = this.require('outputs', next)
      if (output.taskId !== task.id) throw new Error('Context crossed task boundaries.')
      outputs.unshift(output); next = output.parentId
    }
    return outputs
  }
  close() { this.flush(); this.db.close() }
}
