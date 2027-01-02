import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { setImmediate as nextTick } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'
import type { OrcaWorkerApi } from 'orca/worker'
import { MAX_ROWS, type InUse, type Profile, type SessionList, type SessionRow } from './protocol.ts'
import { matchesAll, parseTerms } from './search.ts'
import { handoff, heldByChat, otherAgents, runOrca, startChat, type OrcaCli } from './worker/chat.ts'
import { findProfiles, thisMachine, type Found, type Machine } from './worker/profiles.ts'
import { assertSessionId, exportCommand, resumeCommand, targetOf, type Shell, type Target } from './worker/resume.ts'
import { isWorking, runningProcesses, startedFor, type Processes } from './worker/running.ts'
import { inScope, isLocal, type Workspace } from './worker/scope.ts'
import {
  countMessages,
  readDescendants,
  readFirst,
  readLast,
  readProjects,
  readSession,
  readSessions,
  readTurns,
  reading,
  searchTranscripts,
  type StoredSession
} from './worker/store.ts'

const SEARCH_MS = 25_000
const KILO_MS = 30_000
const TURNS = 6
// SQLite rejects very long LIKE patterns.
const MAX_SEARCH = 1_000

export function createWorker(machine: Machine, cli: OrcaCli = runOrca, processes: Processes = runningProcesses) {
  return (orca: OrcaWorkerApi): void => {
    const setting = async (key: string): Promise<string> => {
      const value = await orca.settings.get(key)
      return typeof value === 'string' ? value.trim() : ''
    }

    const profiles = async (): Promise<Found> => findProfiles(await setting('databasePaths'), machine)

    // The panel may only name databases found here.
    const profileOf = async (id: string): Promise<Profile> => {
      const profile = (await profiles()).profiles.find((known) => known.id === id)
      if (!profile) {
        throw new Error('That Kilo database is no longer there. Refresh the list.')
      }
      return profile
    }

    const surroundings = async (): Promise<{ workspaces: Workspace[]; current: Workspace | null; remote: boolean }> => {
      const [{ workspaces }, context] = await Promise.all([
        orca.host.call('workspace.list'),
        orca.host.call('workspace.readContext')
      ])
      const focused = workspaces.find((workspace) => workspace.id === context?.workspaceId)
      const local = focused !== undefined && isLocal(focused)
      return { workspaces, current: local ? focused : null, remote: focused !== undefined && !local }
    }

    const usedBy = async (profile: Profile, ids: readonly string[]): Promise<InUse | null> => {
      const running = await processes()
      if (running !== null && ids.some((id) => startedFor(id, running))) {
        return 'open'
      }
      return (await reading(profile.path, (db) => ids.some((id) => isWorking(db, id, Date.now())))) ? 'working' : running === null ? 'unknown' : null
    }

    const familyOf = async (profile: Profile, id: string): Promise<{ title: string; children: string[] }> => {
      assertSessionId(id)
      return reading(profile.path, (db) => {
        const session = readSession(db, id)
        if (!session) {
          throw new Error('That session is no longer in the Kilo database.')
        }
        return { title: session.title, children: readDescendants(db, id) }
      })
    }

    const targetFor = async (
      profile: Profile,
      id: string
    ): Promise<{ target: Target; command: (fork?: boolean) => string; exporting: () => string; title: string; folderExists: boolean }> => {
      const session = await reading(profile.path, (db) => readSession(db, id))
      if (!session) {
        throw new Error('That session is no longer in the Kilo database.')
      }
      const { workspaces, current } = await surroundings()
      const folderExists = existsSync(session.directory)
      const target = targetOf(session.directory, workspaces, current, folderExists)
      const windowsShell = (await setting('windowsShell')) as Shell
      const how = {
        kilo: (await setting('kiloCommand')) || 'kilo',
        shell: process.platform === 'win32' ? windowsShell || 'powershell' : ('posix' as const),
        database: profile.isDefault ? null : profile.path
      }
      const command = (fork = false): string => resumeCommand(id, { ...how, folder: target.folder, fork })
      return { target, command, exporting: () => exportCommand(id, how), title: session.title, folderExists }
    }

    orca.panels.handle('sessions.query', async (query, { signal }): Promise<SessionList> => {
      const [found, { workspaces, current, remote }] = await Promise.all([profiles(), surroundings()])
      const profile = found.profiles.find((known) => known.id === query.profile) ?? found.profiles[0]
      const answer: SessionList = {
        ...found,
        profile: profile?.id ?? null,
        workspace: current && { name: current.name, path: current.path },
        remote,
        sessions: [],
        total: 0,
        agents: [],
        models: [],
        partial: false
      }
      if (!profile) {
        return answer
      }
      return reading(profile.path, async (db) => {
        const all = readSessions(db).filter((session) => query.subagents || !session.parentId)
        const scoped = await inScope(query.scope, all, readProjects(db), current, workspaces)
        const chosen = scoped.filter(
          (session) =>
            (!query.agent || session.agent === query.agent) && (!query.model || modelKey(session) === query.model)
        )
        const terms = parseTerms(query.search.slice(0, MAX_SEARCH))
        let rows = chosen.map((session) => rowOf(session))
        if (terms.length > 0) {
          const { hits, partial } = await searchTranscripts(
            db,
            chosen.map((session) => session.id),
            terms,
            { signal, deadline: Date.now() + SEARCH_MS }
          )
          rows = chosen
            .filter((session) => hits.has(session.id) || matchesAll(session.title, terms))
            .map((session) => ({ ...rowOf(session), ...hits.get(session.id) }))
          answer.partial = partial
        }
        return {
          ...answer,
          sessions: rows
            .slice(0, Math.min(query.limit, MAX_ROWS))
            .map((row) => ({ ...row, last: row.snippet ? null : readLast(db, row.id), working: isWorking(db, row.id, Date.now()) })),
          total: rows.length,
          agents: distinct(scoped.map((session) => session.agent)),
          models: distinct(scoped.map(modelKey))
        }
      })
    })

    orca.panels.handle('sessions.preview', async ({ profile: profileId, id, before }) => {
      const profile = await profileOf(profileId)
      const { target, command, folderExists } = await targetFor(profile, id)
      const { first, turns, earlier } = await reading(profile.path, (db) => ({ first: readFirst(db, id), ...readTurns(db, id, before, TURNS) }))
      return {
        first,
        turns,
        earlier,
        command: orNull(command),
        place: { workspace: target.workspace?.name ?? null, own: target.own, folderExists }
      }
    })

    orca.panels.handle('sessions.resume', async ({ profile: profileId, id, anyway }) => {
      const profile = await profileOf(profileId)
      const { target, command } = await targetFor(profile, id)
      if (!target.workspace) {
        throw new Error('Open a workspace in Orca first, or copy the command.')
      }
      if (!anyway) {
        const inUse = await usedBy(profile, [id])
        if (inUse) {
          return { inUse }
        }
      }
      const { id: workspaceId, name } = target.workspace
      const open = (line: string) => orca.host.call('terminal.create', { workspaceId, title: 'Kilo', command: line })
      let copied = false
      const { terminalId } = await open(command()).catch(async (error: unknown) => {
        if (!(await heldByChat(cli, id))) {
          throw error
        }
        if ((await orca.settings.get('copyChats')) !== true) {
          throw new Error('This session belongs to an Orca chat, which a terminal cannot resume. To open a copy instead, turn that on in the settings.')
        }
        copied = true
        return open(command(true))
      })
      try {
        await orca.host.call('terminal.focus', { terminalId })
      } catch (error) {
        // It did resume, so this isn't worth an error.
        orca.log(`Could not focus the terminal: ${error instanceof Error ? error.message : String(error)}`)
      }
      return { workspace: name, copied }
    })

    orca.panels.handle('sessions.handoff', async ({ profile: profileId, id }) => {
      const profile = await profileOf(profileId)
      const { target, exporting, title } = await targetFor(profile, id)
      if (!target.workspace) {
        throw new Error('Open a workspace in Orca first.')
      }
      const { turns } = await reading(profile.path, (db) => readTurns(db, id, null, TURNS))
      if (!turns.some((turn) => turn.text)) {
        throw new Error('Nothing has been said in this session yet.')
      }
      return { prompt: handoff(title, turns, exporting()), workspace: target.workspace.name }
    })

    orca.panels.handle('sessions.chat', async ({ profile: profileId, id, prompt, agent }) => {
      if (!/^[A-Za-z0-9][\w-]*$/.test(agent)) {
        throw new Error('That is not an agent Orca knows.')
      }
      const { target } = await targetFor(await profileOf(profileId), id)
      if (!target.workspace) {
        throw new Error('Open a workspace in Orca first.')
      }
      const { chat } = await startChat(cli, target.workspace, prompt, agent)
      return { workspace: target.workspace.name, chat }
    })

    orca.panels.handle('sessions.counts', async ({ profile: profileId, ids }, { signal }) =>
      reading((await profileOf(profileId)).path, async (db) => {
        const counts: Record<string, number> = {}
        for (const id of ids.slice(0, MAX_ROWS)) {
          counts[id] = countMessages(db, id)
          await nextTick()
          signal.throwIfAborted()
        }
        return counts
      })
    )

    orca.panels.handle('sessions.show', async ({ profile: profileId, id }) => {
      const { target } = await targetFor(await profileOf(profileId), id)
      if (!target.workspace || !target.own) {
        throw new Error('The folder of this session is not an Orca workspace.')
      }
      await orca.host.call('workspace.open', { workspaceId: target.workspace.id })
      return { workspace: target.workspace.name }
    })

    orca.panels.handle('agents.list', async () => ({ agents: await otherAgents(cli) }))

    orca.panels.handle('sessions.beforeDelete', async ({ profile: profileId, id }) => {
      const profile = await profileOf(profileId)
      const { children } = await familyOf(profile, id)
      const inUse = await usedBy(profile, [id, ...children])
      return { inUse, children: children.length, chat: await heldByChat(cli, id) }
    })

    orca.panels.handle('sessions.delete', async ({ profile: profileId, id, unchecked }) => {
      const profile = await profileOf(profileId)
      const { title, children } = await familyOf(profile, id)
      const inUse = await usedBy(profile, [id, ...children])
      if (inUse === 'open' || inUse === 'working') {
        throw new Error('It is open in Kilo. Close it there first.')
      }
      if (inUse === 'unknown' && !unchecked) {
        throw new Error('Could not check whether it is open in Kilo. Try again.')
      }
      // Always explicit, so the wrong database can never be hit.
      const env = { ...machine.env, KILO_DB: profile.path }
      const { failed, said } = await runKilo(`${(await setting('kiloCommand')) || 'kilo'} session delete ${id}`, { ...machine, env })
      if (await reading(profile.path, (db) => readSession(db, id))) {
        throw new Error(said || (failed ? 'Kilo did not run. Check its command in the settings.' : 'Kilo left it in place.'))
      }
      return { title }
    })

    orca.panels.handle('kilo.locate', async () => {
      const path = await locate((await setting('kiloCommand')) || 'kilo', machine)
      const known = await setting('databasePaths')
      if (!(await profiles()).profiles.some((profile) => profile.path === path)) {
        await orca.settings.set('databasePaths', [known, path].filter(Boolean).join('\n'))
      }
      return { path }
    })
  }
}

export default createWorker(thisMachine())

function orNull(command: () => string): string | null {
  try {
    return command()
  } catch {
    return null
  }
}

function rowOf(session: StoredSession): SessionRow {
  const { id, title, directory, agent, model, provider, updatedAt } = session
  return { id, title, directory, agent, model, provider, updatedAt, last: null, working: false, snippet: null, matches: 0 }
}

function modelKey({ provider, model }: StoredSession): string | null {
  return model && (provider ? `${provider}/${model}` : model)
}

function distinct(values: readonly (string | null)[]): string[] {
  return [...new Set(values.filter((value) => value !== null))].sort((a, b) => a.localeCompare(b))
}

async function locate(kilo: string, machine: Machine): Promise<string> {
  const { failed, printed } = await runKilo(`${kilo} db path`, machine)
  // A first run prints its migration before the path.
  const path = printed.trim().split(/\r?\n/).at(-1)?.trim()
  if (failed || !path) {
    throw new Error(`\`${kilo} db path\` did not answer. Check that Kilo is installed, or set its command in the plugin's settings.`)
  }
  return path
}

// npm installs Kilo as a .cmd on Windows, which needs a shell.
function runKilo(command: string, { env, home }: Machine): Promise<{ failed: boolean; printed: string; said: string }> {
  return new Promise((resolve) => {
    const child = execFile(command, { shell: true, timeout: KILO_MS, env, cwd: home, encoding: 'utf8' }, (error, printed, complaints) => {
      const lines = stripVTControlCharacters(complaints).split(/\r?\n/).filter((line) => line.startsWith('Error:'))
      resolve({ failed: error !== null, printed, said: lines.at(-1)?.slice('Error:'.length).trim() ?? '' })
    })
    child.stdin?.end()
  })
}
