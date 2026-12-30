// Every query against a Kilo database. Connections are opened read-only, used for one request and
// closed, so a Kilo that is writing to the database is never locked out or kept from
// checkpointing its log.
import { DatabaseSync } from 'node:sqlite'
import { setImmediate as nextTick } from 'node:timers/promises'
import type { Cursor, Snippet, Turn } from '../protocol.ts'
import { matchesAll, termsPattern } from '../search.ts'

const BUSY_MS = 2_000
const MAX_TITLE = 300
/** What is kept of a longer message: how it begins and, as conclusions come last, more of its end. */
const TEXT_START = 1_500
const TEXT_END = 2_500
/** Enough matches to say "many"; a common word would otherwise parse a whole transcript. */
const MAX_MATCHES = 100
const SNIPPET_BEFORE = 60
const SNIPPET_LENGTH = 200
/** An agent's turn is many messages, one per step. */
const MESSAGES_PER_READ = 60
const MAX_MESSAGES = 600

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

/** Sessions Kilo itself would list, newest first. Archived ones are left out, as Kilo does. */
export function readSessions(db: DatabaseSync): StoredSession[] {
  // Older Kilo releases lack some columns.
  const columns = new Set(db.prepare('PRAGMA table_info(session)').all().map((column) => column.name))
  const optional = (name: string): string => (columns.has(name) ? name : `NULL AS ${name}`)
  const rows = db
    .prepare(
      `SELECT id, project_id, directory, substr(title, 1, ${MAX_TITLE}) AS title, time_updated,
         ${['parent_id', 'agent', 'model'].map(optional).join(', ')}
       FROM session ${columns.has('time_archived') ? 'WHERE time_archived IS NULL' : ''}
       ORDER BY time_updated DESC, id DESC`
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
      updatedAt: Number(row.time_updated)
    }
  })
}

export function readSession(db: DatabaseSync, id: string): { directory: string; title: string } | null {
  const row = db.prepare('SELECT directory, title FROM session WHERE id = ?').get(id)
  return row ? { directory: String(row.directory), title: String(row.title) } : null
}

export type StoredProject = { id: string; worktree: string }

export function readProjects(db: DatabaseSync): StoredProject[] {
  return db
    .prepare('SELECT id, worktree FROM project')
    .all()
    .map((row) => ({ id: String(row.id), worktree: String(row.worktree) }))
}

// --- search ---

export type Hit = { snippet: Snippet; matches: number }

/**
 * A LIKE pattern for a term as it is written inside the JSON of `part.data`. LIKE ignores case for
 * ASCII only, so any other character is left to the match made afterwards.
 */
export function likePattern(term: string): string {
  return `%${JSON.stringify(term).slice(1, -1).replace(/[!%_]/g, '!$&').replace(/[^\x00-\x7f]/gu, '_')}%`
}

/**
 * Looks for every term in the messages and tool calls of the sessions, in the order given. Goes
 * session by session, so a new search or a closed panel can stop it in a large database.
 */
export async function searchTranscripts(
  db: DatabaseSync,
  sessionIds: readonly string[],
  terms: readonly string[],
  { signal, deadline }: { signal: AbortSignal; deadline: number }
): Promise<{ hits: Map<string, Hit>; partial: boolean }> {
  const hits = new Map<string, Hit>()
  // LIKE narrows the rows cheaply; what a person can read of them is matched again below, since
  // JSON keys and hidden parts match LIKE too.
  const candidates = db.prepare(
    `SELECT message_id, time_created, data FROM part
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
      // Newest first, but what was said tells more than what a tool printed.
      if (!best || (best.tool !== null && readable.tool === null)) {
        best = { ...readable, messageId: String(row.message_id), at: Number(row.time_created) }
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

/** The text of a part a person would recognise, or null for parts Kilo does not show. */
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

/** A line of text around the first match. */
export function snippetOf(text: string, terms: readonly string[]): string {
  const line = text.replace(/\s+/g, ' ').trim()
  const match = Math.max(0, line.search(termsPattern(terms)))
  const start = Math.max(0, match - SNIPPET_BEFORE)
  const space = line.indexOf(' ', start)
  // Starts at a word, unless the match is in the middle of a very long one.
  const from = start > 0 && space >= 0 && space < match ? space + 1 : start
  const end = from + SNIPPET_LENGTH
  return `${from > 0 ? '…' : ''}${line.slice(from, end)}${end < line.length ? '…' : ''}`
}

// --- preview ---

/** The last `count` turns before the cursor, oldest first. */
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
       AND coalesce(json_extract(data, '$.synthetic'), 0) = 0 AND coalesce(json_extract(data, '$.ignored'), 0) = 0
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
        // Read backwards, the first text met is the answer the turn ended on.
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

/** A long message without its middle. Code blocks cut in two are closed and opened again. */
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

// --- values ---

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
