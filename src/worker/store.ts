import { DatabaseSync } from 'node:sqlite'
import { setImmediate as nextTick } from 'node:timers/promises'
import type { Cursor, Snippet, Turn } from '../protocol.ts'
import { matchesAll, termsPattern } from '../search.ts'

const BUSY_MS = 2_000
const MAX_TITLE = 300
const TEXT_START = 1_500
const TEXT_END = 2_500
const MAX_MATCHES = 100
const SNIPPET_BEFORE = 60
const SNIPPET_LENGTH = 200
const LAST_LENGTH = 200
const LAST_WITHIN = 30
const FIRST_WITHIN = 10
const MESSAGES_PER_READ = 60
const MAX_MESSAGES = 600

const VISIBLE = `coalesce(json_extract(part.data, '$.synthetic'), 0) = 0 AND coalesce(json_extract(part.data, '$.ignored'), 0) = 0`

export type StoredSession = {
  id: string
  projectId: string
  parentId: string | null
  directory: string
  title: string
  agent: string | null
  model: string | null
  provider: string | null
  updatedAt: number
}

// Guards against timestamps a Date cannot hold.
export const safeTime = (column: string): string => `CASE WHEN ${column} BETWEEN 0 AND 8640000000000000 THEN ${column} ELSE 0 END`

export function openReadOnly(path: string): DatabaseSync {
  const db = new DatabaseSync(path, { readOnly: true, timeout: BUSY_MS })
  db.exec('PRAGMA query_only = ON')
  return db
}

export async function reading<T>(path: string, read: (db: DatabaseSync) => T | Promise<T>): Promise<T> {
  const db = openReadOnly(path)
  try {
    return await read(db)
  } finally {
    db.close()
  }
}

export function isKiloDatabase(path: string): boolean {
  let db: DatabaseSync | undefined
  try {
    db = openReadOnly(path)
    const row = db
      .prepare(`SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('session', 'project', 'message', 'part')`)
      .get()
    return row?.n === 4
  } catch {
    return false
  } finally {
    db?.close()
  }
}

export function readSessions(db: DatabaseSync): StoredSession[] {
  // Older Kilo versions lack some columns.
  const columns = new Set(db.prepare('PRAGMA table_info(session)').all().map((column) => column.name))
  const optional = (name: string): string => (columns.has(name) ? name : `NULL AS ${name}`)
  const rows = db
    .prepare(
      `SELECT id, project_id, directory, substr(title, 1, ${MAX_TITLE}) AS title, ${safeTime('time_updated')} AS updated,
         ${['parent_id', 'agent', 'model'].map(optional).join(', ')}
       FROM session ${columns.has('time_archived') ? 'WHERE time_archived IS NULL' : ''}
       ORDER BY updated DESC, id DESC`
    )
    .all()
  return rows.map((row) => {
    const model = parseObject(row.model)
    return {
      id: String(row.id),
      projectId: String(row.project_id),
      parentId: textOr(row.parent_id, null),
      directory: String(row.directory),
      title: String(row.title),
      agent: textOr(row.agent, null),
      model: textOr(model.id, null),
      provider: textOr(model.providerID, null),
      updatedAt: Number(row.updated)
    }
  })
}

export function readSession(db: DatabaseSync, id: string): { directory: string; title: string } | null {
  const row = db.prepare('SELECT directory, title FROM session WHERE id = ?').get(id)
  return row ? { directory: String(row.directory), title: String(row.title) } : null
}

export function readDescendants(db: DatabaseSync, id: string): string[] {
  if (!db.prepare('PRAGMA table_info(session)').all().some((column) => column.name === 'parent_id')) {
    return []
  }
  return db
    .prepare(
      `WITH RECURSIVE below(id) AS (
         SELECT id FROM session WHERE parent_id = ? UNION SELECT session.id FROM session JOIN below ON session.parent_id = below.id
       ) SELECT id FROM below WHERE id <> ?`
    )
    .all(id, id)
    .map((row) => String(row.id))
}

export type StoredProject = { id: string; worktree: string }

export function readProjects(db: DatabaseSync): StoredProject[] {
  return db
    .prepare('SELECT id, worktree FROM project')
    .all()
    .map((row) => ({ id: String(row.id), worktree: String(row.worktree) }))
}

type Hit = { snippet: Snippet; matches: number }

// Matches the term as JSON-encoded in `part.data`. LIKE only folds ASCII case, so other characters become wildcards.
function likePattern(term: string): string {
  return `%${JSON.stringify(term).slice(1, -1).replace(/[!%_]/g, '!$&').replace(/[^\x00-\x7f]/gu, '_')}%`
}

export async function searchTranscripts(
  db: DatabaseSync,
  sessionIds: readonly string[],
  terms: readonly string[],
  { signal, deadline }: { signal: AbortSignal; deadline: number }
): Promise<{ hits: Map<string, Hit>; partial: boolean }> {
  const hits = new Map<string, Hit>()
  // LIKE also hits JSON keys and hidden parts, so rows are checked again below.
  const candidates = db.prepare(
    `SELECT message_id, ${safeTime('time_created')} AS at, data FROM part
     WHERE session_id = ? AND ${terms.map(() => `data LIKE ? ESCAPE '!'`).join(' AND ')}
     ORDER BY rowid DESC`
  )
  const roleOf = db.prepare(`SELECT json_extract(data, '$.role') AS role FROM message WHERE id = ? AND json_valid(data)`)
  const patterns = terms.map(likePattern)
  for (const id of sessionIds) {
    if (Date.now() > deadline) {
      return { hits, partial: true }
    }
    let matches = 0
    let best: { text: string; tool: string | null; messageId: string; at: number } | null = null
    for (const row of candidates.iterate(id, ...patterns)) {
      const readable = readableText(parseObject(row.data))
      if (!readable || !matchesAll(readable.text, terms)) {
        continue
      }
      matches += 1
      // Prefer a message over tool output.
      if (!best || (best.tool !== null && readable.tool === null)) {
        best = { ...readable, messageId: String(row.message_id), at: Number(row.at) }
      }
      if (matches >= MAX_MATCHES) {
        break
      }
    }
    if (best) {
      const from = best.tool ? 'tool' : roleOf.get(best.messageId)?.role === 'user' ? 'user' : 'assistant'
      hits.set(id, { matches, snippet: { text: snippetOf(best.text, terms), from, tool: best.tool, at: best.at } })
    }
    await nextTick()
    signal.throwIfAborted()
  }
  return { hits, partial: false }
}

function readableText(part: Record<string, unknown>): { text: string; tool: string | null } | null {
  if (part.type === 'text') {
    return part.synthetic || part.ignored ? null : { text: String(part.text ?? ''), tool: null }
  }
  if (part.type === 'tool') {
    const state = asObject(part.state)
    const pieces = [state.title, ...strings(state.input), state.output, state.error]
    return { text: pieces.filter((piece) => typeof piece === 'string').join('\n'), tool: String(part.tool ?? 'tool') }
  }
  return null
}

function strings(value: unknown): string[] {
  if (typeof value === 'string') {
    return [value]
  }
  return value && typeof value === 'object' ? Object.values(value).flatMap(strings) : []
}

function snippetOf(text: string, terms: readonly string[]): string {
  const line = text.replace(/\s+/g, ' ').trim()
  const match = Math.max(0, line.search(termsPattern(terms)))
  const start = Math.max(0, match - SNIPPET_BEFORE)
  const space = line.indexOf(' ', start)
  const from = start > 0 && space >= 0 && space < match ? space + 1 : start
  const end = from + SNIPPET_LENGTH
  return `${from > 0 ? '…' : ''}${line.slice(from, end)}${end < line.length ? '…' : ''}`
}

export function readLast(db: DatabaseSync, id: string): string | null {
  const row = db
    .prepare(
      `SELECT substr(trim(json_extract(part.data, '$.text')), 1, ${LAST_LENGTH}) AS text
       FROM (SELECT id, time_created FROM message WHERE session_id = ? ORDER BY time_created DESC, id DESC LIMIT ${LAST_WITHIN}) AS recent
       JOIN part ON part.message_id = recent.id
       WHERE json_valid(part.data) AND json_extract(part.data, '$.type') = 'text' AND trim(json_extract(part.data, '$.text'), char(9, 10, 13, 32)) <> ''
         AND ${VISIBLE}
       ORDER BY recent.time_created DESC, recent.id DESC, part.id DESC LIMIT 1`
    )
    .get(id)
  return row ? String(row.text).replace(/\s+/g, ' ').trim() : null
}

export function countMessages(db: DatabaseSync, id: string): number {
  const row = db
    .prepare(
      `SELECT count(*) AS n FROM (
         SELECT role, lag(role) OVER (ORDER BY time_created, id) AS before
         FROM (SELECT id, time_created, json_extract(data, '$.role') AS role FROM message WHERE session_id = ? AND json_valid(data))
       ) WHERE role = 'user' OR before IS NOT role`
    )
    .get(id)
  return Number(row?.n ?? 0)
}

export function readFirst(db: DatabaseSync, id: string): Turn | null {
  const asked = db.prepare(
    `SELECT id, ${safeTime('time_created')} AS at FROM message WHERE session_id = ? AND json_valid(data) AND json_extract(data, '$.role') = 'user'
     ORDER BY time_created, id LIMIT ${FIRST_WITHIN}`
  )
  const parts = db.prepare(`SELECT data FROM part WHERE message_id = ? AND json_valid(data) AND json_extract(data, '$.type') = 'text' ORDER BY id`)
  for (const row of asked.iterate(id)) {
    const text = parts
      .all(String(row.id))
      .map((part) => readableText(parseObject(part.data))?.text.trim())
      .filter(Boolean)
      .join('\n\n')
    if (text) {
      return { id: String(row.id), role: 'user', at: Number(row.at), text: shorten(text), tools: [] }
    }
  }
  return null
}

export function readTurns(
  db: DatabaseSync,
  sessionId: string,
  before: Cursor | null,
  count: number
): { turns: Turn[]; earlier: Cursor | null } {
  const messages = db.prepare(
    `SELECT id, time_created, json_extract(data, '$.role') AS role FROM message
     WHERE session_id = ? AND (time_created, id) < (?, ?) AND json_valid(data)
     ORDER BY time_created DESC, id DESC LIMIT ${MESSAGES_PER_READ}`
  )
  const parts = db.prepare(
    `SELECT json_extract(data, '$.type') AS type, json_extract(data, '$.tool') AS tool,
       CASE WHEN json_extract(data, '$.type') = 'text' THEN json_extract(data, '$.text') END AS text
     FROM part
     WHERE message_id = ? AND json_valid(data) AND json_extract(data, '$.type') IN ('text', 'tool')
       AND ${VISIBLE}
     ORDER BY id`
  )
  const newestFirst: (Omit<Turn, 'tools'> & { tools: Map<string, number> })[] = []
  let cursor: Cursor = before ?? { at: Number.MAX_SAFE_INTEGER, id: '' }
  for (let read = 0; read < MAX_MESSAGES; read += MESSAGES_PER_READ) {
    const rows = messages.all(sessionId, cursor.at, cursor.id)
    for (const row of rows) {
      const role = row.role === 'user' ? 'user' : 'assistant'
      let turn = newestFirst.at(-1)
      const contents = parts.all(String(row.id))
      const text = contents
        .filter((part) => part.type === 'text' && part.text)
        .map((part) => String(part.text).trim())
        .filter(Boolean)
        .join('\n\n')
      const tools = contents.filter((part) => part.type === 'tool')
      if (text || tools.length > 0) {
        if (!turn || turn.role !== role || role === 'user') {
          if (newestFirst.length === count) {
            return { turns: finish(newestFirst), earlier: cursor }
          }
          turn = { id: String(row.id), role, at: Number(row.time_created), text: '', tools: new Map() }
          newestFirst.push(turn)
        }
        // Going backwards, the first text is the final answer.
        turn.text ||= shorten(text)
        for (const { tool } of tools) {
          turn.tools.set(String(tool), (turn.tools.get(String(tool)) ?? 0) + 1)
        }
      }
      cursor = { at: Number(row.time_created), id: String(row.id) }
    }
    if (rows.length < MESSAGES_PER_READ) {
      return { turns: finish(newestFirst), earlier: null }
    }
  }
  return { turns: finish(newestFirst), earlier: cursor }
}

export function shorten(text: string): string {
  const left = text.length - TEXT_START - TEXT_END
  if (left <= 0) {
    return text
  }
  const inCode = (before: string): boolean => (before.match(/^```/gm) ?? []).length % 2 === 1
  const start = text.slice(0, TEXT_START)
  const end = text.slice(-TEXT_END)
  return [
    start + (inCode(start) ? '\n```' : ''),
    `[… ${left.toLocaleString('en-US')} characters left out …]`,
    (inCode(text.slice(0, -TEXT_END)) ? '```\n' : '') + end
  ].join('\n\n')
}

function finish(newestFirst: (Omit<Turn, 'tools'> & { tools: Map<string, number> })[]): Turn[] {
  return newestFirst.reverse().map((turn) => ({
    ...turn,
    tools: [...turn.tools].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count)
  }))
}

function textOr<T>(value: unknown, otherwise: T): string | T {
  return typeof value === 'string' && value ? value : otherwise
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function parseObject(json: unknown): Record<string, unknown> {
  try {
    return asObject(JSON.parse(String(json)))
  } catch {
    return {}
  }
}
