// Which sessions belong to the focused worktree, or to any worktree of its repository.
import { execFile } from 'node:child_process'
import type { Scope } from '../protocol.ts'
import { isWithin, spellings } from './paths.ts'
import type { StoredProject, StoredSession } from './store.ts'

const GIT_MS = 5_000

export type Workspace = { id: string; name: string; path: string; projectId?: string | null; hostId: string | null }

/** Kilo's databases are on this machine, so only this machine's workspaces can match them. */
export function isLocal(workspace: { hostId: string | null }): boolean {
  return workspace.hostId === null || workspace.hostId === 'local'
}

/** Every worktree of the repository at `path`; none when it is not one, or git is missing. */
export function gitWorktrees(path: string): Promise<string[]> {
  return new Promise((resolve) => {
    execFile('git', ['-C', path, 'worktree', 'list', '--porcelain'], { timeout: GIT_MS }, (error, stdout) => {
      resolve(error ? [] : [...stdout.matchAll(/^worktree (.+?)\r?$/gm)].map((match) => match[1]))
    })
  })
}

export async function inScope(
  scope: Scope,
  sessions: readonly StoredSession[],
  projects: readonly StoredProject[],
  current: Workspace | null,
  workspaces: readonly Workspace[],
  worktreesOf: (path: string) => Promise<string[]> = gitWorktrees
): Promise<StoredSession[]> {
  if (scope === 'all') {
    return [...sessions]
  }
  if (!current) {
    return []
  }
  // Many sessions share a folder; each is resolved on disk once.
  const known = new Map<string, string[]>()
  const spelled = (path: string): string[] => {
    const spelling = known.get(path) ?? spellings(path)
    known.set(path, spelling)
    return spelling
  }
  const within = (roots: readonly string[]) => {
    const folders = roots.flatMap(spelled)
    return (path: string): boolean => folders.some((folder) => spelled(path).some((way) => isWithin(way, folder)))
  }
  if (scope === 'worktree') {
    const here = within([current.path])
    // A worktree kept inside this one is a workspace of its own, with its own sessions.
    const nested = workspaces.filter(
      (workspace) => isLocal(workspace) && here(workspace.path) && !within([workspace.path])(current.path)
    )
    const inNested = within(nested.map((workspace) => workspace.path))
    return sessions.filter((session) => here(session.directory) && !inNested(session.directory))
  }
  const siblings = current.projectId
    ? workspaces.filter((workspace) => isLocal(workspace) && workspace.projectId === current.projectId)
    : []
  const here = within([current.path, ...siblings.map((workspace) => workspace.path), ...(await worktreesOf(current.path))])
  // Kilo files every worktree of a repository under one project, so a session whose worktree is
  // gone is still found by it. `global` holds folders outside any repository.
  const ids = new Set(projects.filter((project) => here(project.worktree)).map((project) => project.id))
  sessions.filter((session) => here(session.directory)).forEach((session) => ids.add(session.projectId))
  ids.delete('global')
  return sessions.filter((session) => ids.has(session.projectId) || here(session.directory))
}
