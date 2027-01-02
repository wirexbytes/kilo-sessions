import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Agent, Turn } from '../protocol.ts'
import type { Workspace } from './scope.ts'

const LAUNCH_MS = 60_000

export type OrcaCli = (args: readonly string[]) => Promise<unknown>

// Several Orcas may be installed; use the one running this worker.
function cliPath(): string {
  const resources = (process as { resourcesPath?: string }).resourcesPath
  const inApp = /^(.*?\.app)\//.exec(process.execPath)?.[1]
  const folders = [resources, inApp && join(inApp, 'Contents', 'Resources')].filter((path) => path !== undefined)
  const name = process.platform === 'win32' ? 'orca.exe' : 'orca'
  return folders.map((folder) => join(folder, 'bin', name)).find(existsSync) ?? 'orca'
}

export const runOrca: OrcaCli = (args) =>
  new Promise((resolve, reject) => {
    // No shell: the prompt is arbitrary text.
    execFile(cliPath(), [...args, '--json'], { timeout: LAUNCH_MS, encoding: 'utf8' }, (error, stdout) => {
      try {
        const answer = JSON.parse(stdout)
        if (answer.ok) {
          resolve(answer.result)
        } else {
          reject(new Error(answer.error?.message ?? 'Orca could not do that.'))
        }
      } catch {
        reject(new Error(error ? `Orca did not answer: ${error.message.split('\n')[0]}` : 'Orca gave no answer.'))
      }
    })
  })

// Chats started from chats would otherwise nest their prompts forever.
function unwrapped(said: string): string {
  const opening = /User: Continue an earlier Kilo session, "[^\n]*"\. Its last messages are below\.\n\n[^]*?<earlier-conversation>\n/g
  return said.search(opening) === 0 ? said.replace(opening, '').replace(/\n<\/earlier-conversation>/g, '') : said
}

export function handoff(title: string, turns: readonly Turn[], exportCommand: string): string {
  const said = turns.filter((turn) => turn.text).map((turn) => unwrapped(`${turn.role === 'user' ? 'User' : 'Assistant'}: ${turn.text}`))
  return [
    `Continue an earlier Kilo session, "${title}". Its last messages are below.`,
    `If you need more of it, this prints the whole session as JSON, which can be large: ${exportCommand}`,
    'Reply with one short summary of where it stands, then wait for my next message. Change nothing yet.',
    `<earlier-conversation>\n${said.join('\n\n')}\n</earlier-conversation>`
  ].join('\n\n')
}

// Orca won't resume a session in a terminal if one of its chats owns it.
export async function heldByChat(orca: OrcaCli, sessionId: string): Promise<boolean> {
  try {
    // Given a Kilo id, Orca fails with an error that names its own id.
    const refusal = await orca(['agent', 'show', sessionId]).then(() => '', (error: unknown) => String(error))
    const [own] = /orca_session_id:[\w-]+/.exec(refusal) ?? []
    return own !== undefined && ((await orca(['agent', 'show', own])) as { kind?: string }).kind === 'chat'
  } catch {
    return false
  }
}

export function selectorOf(workspaceId: string): string {
  return /^(identity|folder):/.test(workspaceId) ? workspaceId : `id:${workspaceId}`
}

export async function otherAgents(orca: OrcaCli): Promise<Agent[]> {
  const { agents = [] } = (await orca(['agent', 'installed'])) as { agents?: Agent[] }
  return agents.filter(({ id }) => id !== 'kilo').map(({ id, name }) => ({ id, name }))
}

export async function startChat(orca: OrcaCli, workspace: Workspace, prompt: string, agent: string): Promise<{ chat: boolean }> {
  const result = (await orca(['agent', 'launch', '--agent', agent, ...(agent === 'kilo' ? ['--surface', 'chat'] : []), '--worktree', selectorOf(workspace.id), '--focus', '--prompt', prompt])) as {
    outcome?: { kind?: string }
  }
  return { chat: result.outcome?.kind === 'structured' }
}
