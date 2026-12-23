import type { Database } from 'sql.js'
export function d1(db: Database) {
 return {
 async batch(statements: Array<{ run(): Promise<unknown> }>) {
  db.run('BEGIN'); try { const results = []; for (const statement of statements) results.push(await statement.run()); db.run('COMMIT'); return results }
  catch (error) { db.run('ROLLBACK'); throw error }
 },
 prepare(sql: string) {
  const statement = (values: any[] = []) => ({
   bind(...args: any[]) { return statement(args) },
   async all() {
    const query = db.prepare(sql), results: any[] = []; query.bind(values)
    try { while (query.step()) results.push(query.getAsObject()) } finally { query.free() }
    return { results, success: true, meta: {} }
   },
   async first() {
    const query = db.prepare(sql); query.bind(values)
    try { return query.step() ? query.getAsObject() : null } finally { query.free() }
   },
   async run() { db.run(sql, values); return { success: true, meta: { changes: db.getRowsModified() } } },
  })
  return statement()
 } }
}
export function bucket() {
 const objects = new Map<string, { bytes: Uint8Array; httpMetadata: any; customMetadata: any }>()
 return { objects,
  async put(key: string, value: any, options: any = {}) {
   const bytes = value instanceof Uint8Array ? value : new Uint8Array(await new Response(value).arrayBuffer())
   objects.set(key, { bytes, httpMetadata: options.httpMetadata || {}, customMetadata: options.customMetadata || {} })
   return { key, size: bytes.length }
  },
  async get(key: string, options?: {range?: {offset:number;length:number}}) {
   const value = objects.get(key); if (!value) return null
   const bytes=options?.range?value.bytes.slice(options.range.offset,options.range.offset+options.range.length):value.bytes
   return { size: value.bytes.length, body: new Response(new Uint8Array(bytes).buffer).body,
    arrayBuffer: async () => new Uint8Array(bytes).buffer, httpMetadata: value.httpMetadata,customMetadata:value.customMetadata,httpEtag:'fixture-etag' }
  },
  async head(key: string) { const value = objects.get(key); return value ? { size: value.bytes.length, httpMetadata: value.httpMetadata,customMetadata:value.customMetadata,httpEtag:'fixture-etag' } : null },
  async delete(key: string) { objects.delete(key) },
 }
}
