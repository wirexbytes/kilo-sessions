import { execFile } from 'node:child_process'
import type { Scope } from '../protocol.ts'
import { isWithin, spellings } from './paths.ts'
import type { StoredProject, StoredSession } from './store.ts'

const GIT_MS = 5_000

export type Workspace = { id: string; name: string; path: string; projectId?: string | null; hostId: string | null }

export function isLocal(workspace: { hostId: string | null }): boolean {
  return workspace.hostId === null || workspace.hostId === 'local'
}

function gitWorktrees(path: string): Promise<string[]> {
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
    // Nested worktrees are workspaces of their own.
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
  // Matching the project also finds sessions whose worktree was removed.
  const ids = new Set(projects.filter((project) => here(project.worktree)).map((project) => project.id))
  sessions.filter((session) => here(session.directory)).forEach((session) => ids.add(session.projectId))
  ids.delete('global')
  return sessions.filter((session) => ids.has(session.projectId) || here(session.directory))
}
