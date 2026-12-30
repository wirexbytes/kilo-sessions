// Continues a session as an Orca chat. Orca can start a Kilo chat but cannot open an existing Kilo
// session in one, so the chat is a new session that is told what was said in the old one.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Turn } from '../protocol.ts'
import type { Workspace } from './scope.ts'

const LAUNCH_MS = 60_000

/** Runs `orca <args> --json` and resolves with its `result`. */
export type OrcaCli = (args: readonly string[]) => Promise<unknown>

/** The CLI inside the Orca that runs this worker, so another installed Orca is never asked. */
function cliPath(): string {
  const resources = (process as { resourcesPath?: string }).resourcesPath
  const inApp = /^(.*?\.app)\//.exec(process.execPath)?.[1]
  const folders = [resources, inApp && join(inApp, 'Contents', 'Resources')].filter((path) => path !== undefined)
  const name = process.platform === 'win32' ? 'orca.exe' : 'orca'
  return folders.map((folder) => join(folder, 'bin', name)).find(existsSync) ?? 'orca'
}

export const runOrca: OrcaCli = (args) =>
  new Promise((resolve, reject) => {
    // No shell: a conversation holds text of every kind, and none of it may be run.
    execFile(cliPath(), [...args, '--json'], { timeout: LAUNCH_MS, encoding: 'utf8' }, (error, stdout) => {
      try {
        const answer = JSON.parse(stdout)
        if (answer.ok) {
          resolve(answer.result)
        } else {
          reject(new Error(answer.error?.message ?? 'Orca could not start the chat.'))
        }
      } catch {
        reject(new Error(error ? `Orca could not start the chat: ${error.message.split('\n')[0]}` : 'Orca gave no answer.'))
      }
    })
  })

/** What the new chat is told: the end of the old conversation, and how to read the rest. */
export function handoff(title: string, turns: readonly Turn[], exportCommand: string): string {
  const said = turns.filter((turn) => turn.text).map((turn) => `${turn.role === 'user' ? 'User' : 'Assistant'}: ${turn.text}`)
  return [
    `Continue an earlier Kilo session, "${title}". Its last messages are below.`,
    `If you need more of it, this prints the whole session as JSON, which can be large: ${exportCommand}`,
    'Reply with one short summary of where it stands, then wait for my next message. Change nothing yet.',
    `<earlier-conversation>\n${said.join('\n\n')}\n</earlier-conversation>`
  ].join('\n\n')
}

/**
 * Whether one of Orca's own chats holds a session. Orca never lets a terminal resume such a session,
 * even once the chat is closed, and tells a plugin only that the terminal could not be opened.
 */
export async function heldByChat(orca: OrcaCli, sessionId: string): Promise<boolean> {
  try {
    // Asked for one of Kilo's ids, Orca refuses and names its own id for the session, if it has one.
    const refusal = await orca(['agent', 'show', sessionId]).then(() => '', (error: unknown) => String(error))
    const [own] = /orca_session_id:[\w-]+/.exec(refusal) ?? []
    return own !== undefined && ((await orca(['agent', 'show', own])) as { kind?: string }).kind === 'chat'
  } catch {
    return false
  }
}

/** `workspace.list` ids as the CLI takes them: some already say what kind they are. */
export function selectorOf(workspaceId: string): string {
  return /^(identity|folder):/.test(workspaceId) ? workspaceId : `id:${workspaceId}`
}

/** Starts the chat; `chat` is false when Orca fell back to a terminal. */
export async function startChat(orca: OrcaCli, workspace: Workspace, prompt: string): Promise<{ chat: boolean }> {
  const result = (await orca(['agent', 'launch', '--agent', 'kilo', '--surface', 'chat', '--worktree', selectorOf(workspace.id), '--focus', '--prompt', prompt])) as {
    outcome?: { kind?: string }
  }
  return { chat: result.outcome?.kind === 'structured' }
}
