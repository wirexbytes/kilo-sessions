import type { Workspace } from './scope.ts'
import { isLocal } from './scope.ts'
import { isWithin, spellings } from './paths.ts'

export type Shell = 'posix' | 'powershell' | 'cmd'

export type Target = {
  workspace: Workspace | null
  own: boolean
  folder: string | null
}

export function targetOf(
  directory: string,
  workspaces: readonly Workspace[],
  current: Workspace | null,
  folderExists: boolean
): Target {
  const folder = spellings(directory).at(-1) ?? directory
  const depth = (workspace: Workspace): number => {
    const root = spellings(workspace.path).at(-1) ?? workspace.path
    return isWithin(folder, root) ? root.length : -1
  }
  const [closest] = workspaces
    .filter((workspace) => isLocal(workspace) && depth(workspace) >= 0)
    .sort((a, b) => depth(b) - depth(a))
  const workspace = closest ?? current
  const opensThere = closest !== undefined && spellings(closest.path).includes(folder)
  return { workspace, own: closest !== undefined, folder: folderExists && !opensThere ? directory : null }
}

// Ids end up in a shell command.
export function assertSessionId(id: string): void {
  if (!/^ses_[A-Za-z0-9]+$/.test(id)) {
    throw new Error('That is not a Kilo session id.')
  }
}

export function quote(value: string, shell: Shell): string {
  if (/[\u0000-\u001f\u007f]/.test(value) || (shell === 'cmd' && /["%!]/.test(value))) {
    throw new Error(`This path cannot be used in a command line: ${JSON.stringify(value)}`)
  }
  if (shell === 'cmd') {
    // A trailing backslash would escape the closing quote.
    return `"${value.replace(/\\+$/, '$&$&')}"`
  }
  // PowerShell treats typographic quotes as quotes.
  return shell === 'powershell' ? `'${value.replace(/['‘’‚‛]/g, '$&$&')}'` : `'${value.replace(/'/g, `'\\''`)}'`
}

export function resumeCommand(
  id: string,
  { kilo, shell, folder, database, fork = false }: { kilo: string; shell: Shell; folder: string | null; database: string | null; fork?: boolean }
): string {
  assertSessionId(id)
  return withDatabase(`${kilo}${folder ? ` ${quote(folder, shell)}` : ''} --session ${id}${fork ? ' --fork' : ''}`, database, shell)
}

export function exportCommand(id: string, { kilo, shell, database }: { kilo: string; shell: Shell; database: string | null }): string {
  assertSessionId(id)
  return withDatabase(`${kilo} export ${id}`, database, shell)
}

function withDatabase(command: string, database: string | null, shell: Shell): string {
  if (!database) {
    return command
  }
  if (shell === 'powershell') {
    return `$env:KILO_DB=${quote(database, shell)}; ${command}`
  }
  if (shell === 'cmd') {
    return `set ${quote(`KILO_DB=${database}`, shell)}&& ${command}`
  }
  return `KILO_DB=${quote(database, shell)} ${command}`
}
