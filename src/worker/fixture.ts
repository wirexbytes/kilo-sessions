// A small Kilo database for the tests, with the columns Kilo 7 creates.
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

type PartData = Record<string, unknown>
export type FixtureSession = {
  id: string
  title: string
  directory: string
  project?: string
  parent?: string
  agent?: string
  model?: string
  updated: number
  archived?: number
  messages?: { role: 'user' | 'assistant'; parts: PartData[] }[]
}

export function makeKiloDatabase(path: string, projects: Record<string, string>, sessions: FixtureSession[]): void {
  mkdirSync(dirname(path), { recursive: true })
  const db = new DatabaseSync(path)
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE project (id text PRIMARY KEY, worktree text NOT NULL, vcs text, time_created integer NOT NULL, time_updated integer NOT NULL, sandboxes text NOT NULL);
    CREATE TABLE session (id text PRIMARY KEY, project_id text NOT NULL, parent_id text, slug text NOT NULL, directory text NOT NULL, title text NOT NULL, version text NOT NULL, agent text, model text, time_created integer NOT NULL, time_updated integer NOT NULL, time_archived integer);
    CREATE TABLE message (id text PRIMARY KEY, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
    CREATE TABLE part (id text PRIMARY KEY, message_id text NOT NULL, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
    CREATE INDEX message_session_time_created_id_idx ON message (session_id, time_created, id);
    CREATE INDEX part_message_id_id_idx ON part (message_id, id);
    CREATE INDEX part_session_idx ON part (session_id);`)
  for (const [id, worktree] of Object.entries(projects)) {
    db.prepare(`INSERT INTO project VALUES (?, ?, 'git', 0, 0, '[]')`).run(id, worktree)
  }
  for (const session of sessions) {
    const model = session.model ? JSON.stringify({ id: session.model, providerID: 'kilo' }) : null
    db.prepare(`INSERT INTO session VALUES (?, ?, ?, 'slug', ?, ?, '7.0.0', ?, ?, ?, ?, ?)`).run(
      session.id,
      session.project ?? 'global',
      session.parent ?? null,
      session.directory,
      session.title,
      session.agent ?? null,
      model,
      session.updated,
      session.updated,
      session.archived ?? null
    )
    session.messages?.forEach((message, at) => {
      const messageId = `msg_${session.id}_${String(at).padStart(4, '0')}`
      const time = session.updated + at
      db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)').run(messageId, session.id, time, time, JSON.stringify({ role: message.role }))
      message.parts.forEach((part, index) => {
        db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)').run(`prt_${messageId}_${index}`, messageId, session.id, time, time, JSON.stringify(part))
      })
    })
  }
  db.close()
}

export const said = (text: string): PartData => ({ type: 'text', text })
export const ran = (tool: string, input: unknown, output: string): PartData => ({
  type: 'tool',
  tool,
  state: { status: 'completed', input, output, title: '' }
})
