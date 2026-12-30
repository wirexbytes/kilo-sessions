// What the panel asks the worker, typed once for both sides.

export type Scope = 'worktree' | 'repo' | 'all'

/** Most sessions one answer holds: Orca limits an answer to 1 MiB. */
export const MAX_ROWS = 500

/** `isDefault`: a plain `kilo` opens it, with no KILO_DB. */
export type Profile = { id: string; label: string; path: string; isDefault: boolean }

/** The part of a conversation a search matched. */
export type Snippet = { text: string; from: 'user' | 'assistant' | 'tool'; tool: string | null; at: number }

export type SessionRow = {
  id: string
  title: string
  directory: string
  agent: string | null
  model: string | null
  provider: string | null
  updatedAt: number
  isSubagent: boolean
  snippet: Snippet | null
  /** Matching messages and tool calls; 0 when only the title matched, or without a search. */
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
  /** The profile that was read; null when no Kilo database was found. */
  profile: string | null
  /** Where Kilo's database was looked for, and settings that name no usable database. */
  lookedIn: string[]
  problems: string[]
  /** The focused workspace, or null when none is focused or it is on another machine. */
  workspace: { name: string; path: string } | null
  sessions: SessionRow[]
  total: number
  agents: string[]
  models: string[]
  /** The search ran out of time before it reached the oldest sessions. */
  partial: boolean
}

export type Turn = {
  id: string
  role: 'user' | 'assistant'
  at: number
  text: string
  /** Tool calls of the turn, most used first. */
  tools: { name: string; count: number }[]
}

export type Cursor = { at: number; id: string }

export type Preview = {
  /** Oldest first. */
  turns: Turn[]
  /** Pass back to read the turns before these; null at the start of the conversation. */
  earlier: Cursor | null
  /** The command that resumes the session in a terminal opened where `place` says. */
  command: string
  place: Place
}

/**
 * Where Resume opens the terminal: the session's own workspace, or the focused one when no
 * workspace holds the session's folder. `workspace` is null when there is neither.
 */
export type Place = { workspace: string | null; own: boolean; folderExists: boolean }

/** The plugin's settings, by the keys the manifest declares. */
export type Settings = { databasePaths: string; kiloCommand: string; copyChats: boolean; windowsShell: string }

/** `copied`: an Orca chat holds the session and the settings allow a copy, so the terminal opened a fork. */
export type Resumed = { workspace: string; copied: boolean }

/** Why a session seems open: a Kilo was started for it, or an answer is being written in it. */
export type InUse = 'open' | 'working'

declare module 'orca' {
  interface PluginRequests {
    'sessions.query': { input: SessionQuery; output: SessionList }
    'sessions.preview': { input: { profile: string; id: string; before: Cursor | null }; output: Preview }
    /** Opens nothing and answers `inUse` when the session seems open already, unless told to go on `anyway`. */
    'sessions.resume': { input: { profile: string; id: string; anyway: boolean }; output: Resumed | { inUse: InUse } }
    /** What a new chat about the session would be told. */
    'sessions.handoff': { input: { profile: string; id: string }; output: { prompt: string; workspace: string } }
    /** Starts a new Kilo chat with that prompt; `chat` is false if Orca opened a terminal. */
    'sessions.chat': { input: { profile: string; id: string; prompt: string }; output: { workspace: string; chat: boolean } }
    /** Asks the `kilo` CLI for its database path. Kilo creates the database if it has none. */
    'kilo.locate': { input: Record<string, never>; output: { path: string } }
  }
}
