// The plugin's worker: reads Kilo's databases for the panel and opens terminals that resume
// sessions. The panel runs in a sandbox that can do neither.
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { OrcaWorkerApi } from 'orca/worker'
import { MAX_ROWS, type Profile, type SessionList, type SessionRow } from './protocol.ts'
import { matchesAll, parseTerms } from './search.ts'
import { handoff, heldByChat, runOrca, startChat, type OrcaCli } from './worker/chat.ts'
import { findProfiles, thisMachine, type Found, type Machine } from './worker/profiles.ts'
import { exportCommand, resumeCommand, targetOf, type Shell, type Target } from './worker/resume.ts'
import { isWorking, runningProcesses, startedFor, type Processes } from './worker/running.ts'
import { inScope, isLocal, type Workspace } from './worker/scope.ts'
import { readProjects, readSession, readSessions, readTurns, reading, searchTranscripts, type StoredSession } from './worker/store.ts'

const SEARCH_MS = 25_000
const LOCATE_MS = 20_000
const TURNS = 6

/** The worker for a machine; tests stand in for it. */
export function createWorker(machine: Machine, cli: OrcaCli = runOrca, processes: Processes = runningProcesses) {
  return (orca: OrcaWorkerApi): void => {
    const setting = async (key: string): Promise<string> => {
      const value = await orca.settings.get(key)
      return typeof value === 'string' ? value.trim() : ''
    }

    const profiles = async (): Promise<Found> => findProfiles(await setting('databasePaths'), machine)

    /** Only databases the plugin found or was given are read, whatever path a request names. */
    const profileOf = async (id: string): Promise<Profile> => {
      const profile = (await profiles()).profiles.find((known) => known.id === id)
      if (!profile) {
        throw new Error('That Kilo database is no longer there. Refresh the list.')
      }
      return profile
    }

    const surroundings = async (): Promise<{ workspaces: Workspace[]; current: Workspace | null }> => {
      const [{ workspaces }, context] = await Promise.all([
        orca.host.call('workspace.list'),
        orca.host.call('workspace.readContext')
      ])
      const focused = workspaces.find((workspace) => workspace.id === context?.workspaceId)
      return { workspaces, current: focused && isLocal(focused) ? focused : null }
    }

    const targetFor = async (
      profile: Profile,
      id: string
    ): Promise<{ target: Target; command: string; forking: string; exporting: string; title: string; folderExists: boolean }> => {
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
      const command = resumeCommand(id, { ...how, folder: target.folder })
      const forking = resumeCommand(id, { ...how, folder: target.folder, fork: true })
      return { target, command, forking, exporting: exportCommand(id, how), title: session.title, folderExists }
    }

    orca.panels.handle('sessions.query', async (query, { signal }): Promise<SessionList> => {
      const [found, { workspaces, current }] = await Promise.all([profiles(), surroundings()])
      const profile = found.profiles.find((known) => known.id === query.profile) ?? found.profiles[0]
      const answer: SessionList = {
        ...found,
        profile: profile?.id ?? null,
        workspace: current && { name: current.name, path: current.path },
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
        const terms = parseTerms(query.search)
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
          sessions: rows.slice(0, Math.min(query.limit, MAX_ROWS)),
          total: rows.length,
          agents: distinct(scoped.map((session) => session.agent)),
          models: distinct(scoped.map(modelKey))
        }
      })
    })

    orca.panels.handle('sessions.preview', async ({ profile: profileId, id, before }) => {
      const profile = await profileOf(profileId)
      const { target, command, folderExists } = await targetFor(profile, id)
      const { turns, earlier } = await reading(profile.path, (db) => readTurns(db, id, before, TURNS))
      return {
        turns,
        earlier,
        command,
        place: { workspace: target.workspace?.name ?? null, own: target.own, folderExists }
      }
    })

    orca.panels.handle('sessions.resume', async ({ profile: profileId, id, anyway }) => {
      const profile = await profileOf(profileId)
      const { target, command, forking } = await targetFor(profile, id)
      if (!target.workspace) {
        throw new Error('Open a workspace in Orca first, or copy the command.')
      }
      if (!anyway) {
        if (startedFor(id, await processes())) {
          return { inUse: 'open' as const }
        }
        if (await reading(profile.path, (db) => isWorking(db, id, Date.now()))) {
          return { inUse: 'working' as const }
        }
      }
      const { id: workspaceId, name } = target.workspace
      const open = (line: string) => orca.host.call('terminal.create', { workspaceId, title: 'Kilo', command: line })
      let copied = false
      const { terminalId } = await open(command).catch(async (error: unknown) => {
        if (!(await heldByChat(cli, id))) {
          throw error
        }
        if ((await orca.settings.get('copyChats')) !== true) {
          throw new Error('This session belongs to an Orca chat, which a terminal cannot resume. To open a copy instead, turn that on in the settings.')
        }
        copied = true
        return open(forking)
      })
      try {
        await orca.host.call('terminal.focus', { terminalId })
      } catch (error) {
        // The session is running by now; not being shown it is no reason to report a failure.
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
      return { prompt: handoff(title, turns, exporting), workspace: target.workspace.name }
    })

    orca.panels.handle('sessions.chat', async ({ profile: profileId, id, prompt }) => {
      const { target } = await targetFor(await profileOf(profileId), id)
      if (!target.workspace) {
        throw new Error('Open a workspace in Orca first.')
      }
      const { chat } = await startChat(cli, target.workspace, prompt)
      return { workspace: target.workspace.name, chat }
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

function rowOf(session: StoredSession): SessionRow {
  const { id, title, directory, agent, model, provider, updatedAt, parentId } = session
  return { id, title, directory, agent, model, provider, updatedAt, isSubagent: parentId !== null, snippet: null, matches: 0 }
}

function modelKey({ provider, model }: StoredSession): string | null {
  return model && (provider ? `${provider}/${model}` : model)
}

function distinct(values: readonly (string | null)[]): string[] {
  return [...new Set(values.filter((value) => value !== null))].sort((a, b) => a.localeCompare(b))
}

/** Runs `kilo db path`. Through a shell: npm installs Kilo as a script Windows cannot run bare. */
function locate(kilo: string, { env, home }: Machine): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(`${kilo} db path`, { shell: true, timeout: LOCATE_MS, env, cwd: home, encoding: 'utf8' }, (error, stdout) => {
      // The first run of a new Kilo prints its migration before the path.
      const path = stdout.trim().split(/\r?\n/).at(-1)?.trim()
      if (error || !path) {
        reject(new Error(`\`${kilo} db path\` did not answer. Check that Kilo is installed, or set its command in the plugin's settings.`))
      } else {
        resolve(path)
      }
    })
  })
}
