export type Scope = 'worktree' | 'repo' | 'all'

// Orca limits an answer to 1 MiB.
export const MAX_ROWS = 500

export type Profile = { id: string; label: string; path: string; isDefault: boolean }

export type Snippet = { text: string; from: 'user' | 'assistant' | 'tool'; tool: string | null; at: number }

export type SessionRow = {
  id: string
  title: string
  directory: string
  agent: string | null
  model: string | null
  provider: string | null
  updatedAt: number
  last: string | null
  working: boolean
  snippet: Snippet | null
  matches: number
}

export type SessionQuery = {
  profile: string | null
  scope: Scope
  agent: string | null
  model: string | null
  subagents: boolean
  search: string
  limit: number
}

export type SessionList = {
  profiles: Profile[]
  profile: string | null
  lookedIn: string[]
  problems: string[]
  workspace: { name: string; path: string } | null
  remote: boolean
  sessions: SessionRow[]
  total: number
  agents: string[]
  models: string[]
  partial: boolean
}

export type Turn = {
  id: string
  role: 'user' | 'assistant'
  at: number
  text: string
  tools: { name: string; count: number }[]
}

export type Cursor = { at: number; id: string }

export type Preview = {
  first: Turn | null
  turns: Turn[]
  earlier: Cursor | null
  command: string | null
  place: Place
}

export type Place = { workspace: string | null; own: boolean; folderExists: boolean }

export type Settings = { databasePaths: string; kiloCommand: string; copyChats: boolean; windowsShell: string }

export type Resumed = { workspace: string; copied: boolean }

export type InUse = 'open' | 'working' | 'unknown'

export type Agent = { id: string; name: string }

declare module 'orca' {
  interface PluginRequests {
    'sessions.query': { input: SessionQuery; output: SessionList }
    'sessions.preview': { input: { profile: string; id: string; before: Cursor | null }; output: Preview }
    'sessions.resume': { input: { profile: string; id: string; anyway: boolean }; output: Resumed | { inUse: InUse } }
    'sessions.handoff': { input: { profile: string; id: string }; output: { prompt: string; workspace: string } }
    'sessions.chat': { input: { profile: string; id: string; prompt: string; agent: string }; output: { workspace: string; chat: boolean } }
    'sessions.counts': { input: { profile: string; ids: string[] }; output: Record<string, number> }
    'sessions.show': { input: { profile: string; id: string }; output: { workspace: string } }
    'sessions.beforeDelete': { input: { profile: string; id: string }; output: { inUse: InUse | null; children: number; chat: boolean } }
    'sessions.delete': { input: { profile: string; id: string; unchecked: boolean }; output: { title: string } }
    'agents.list': { input: Record<string, never>; output: { agents: Agent[] } }
    'kilo.locate': { input: Record<string, never>; output: { path: string } }
  }
}
