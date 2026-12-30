import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, assert, beforeEach, hostError, mockHost, mountWorker, test } from 'orca/testing'
import type { Preview, SessionList, SessionQuery } from './protocol.ts'
import { createWorker } from './worker.ts'
import { selectorOf, type OrcaCli } from './worker/chat.ts'
import { makeKiloDatabase, ran, said, type FixtureSession } from './worker/fixture.ts'
import { startedFor } from './worker/running.ts'
import { openReadOnly, shorten } from './worker/store.ts'

const QUERY: SessionQuery = { profile: null, scope: 'worktree', agent: null, model: null, subagents: false, search: '', limit: 100 }

let root: string
let home: string
let main: string
let feature: string
let database: string

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'kilo-sessions-')))
  home = join(root, 'home')
  main = join(root, 'web-app')
  feature = join(root, 'trees', "it's a feature")
  mkdirSync(main, { recursive: true })
  const git = (...args: string[]) => execFileSync('git', ['-C', main, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { stdio: 'ignore' })
  git('init')
  git('commit', '--allow-empty', '--no-gpg-sign', '-m', 'start')
  git('worktree', 'add', '-b', 'feature', feature)
  mkdirSync(join(main, 'packages', 'ui'), { recursive: true })
  database = join(home, '.local', 'share', 'kilo', 'kilo.db')
  makeKiloDatabase(database, { global: '/', web: main }, sessions())
})
afterEach(() => rmSync(root, { recursive: true, force: true }))

function sessions(): FixtureSession[] {
  return [
    {
      id: 'ses_main', title: 'Fix the checkout', directory: main, project: 'web', agent: 'code', model: 'sonnet', updated: 5_000,
      messages: [
        { role: 'user', parts: [said('The checkout says "50% off" twice'), { type: 'text', text: 'hidden reminder', synthetic: true }] },
        { role: 'assistant', parts: [said('Looking at the cart.'), ran('bash', { command: 'pnpm test' }, 'FAIL cart.spec.ts')] },
        { role: 'assistant', parts: [ran('bash', { command: 'git diff' }, ''), ran('edit', { filePath: 'cart.ts' }, 'ok')] },
        { role: 'assistant', parts: [said('The discount was applied in two reducers. Fixed.')] }
      ]
    },
    { id: 'ses_child', title: 'Explore the cart', directory: main, project: 'web', parent: 'ses_main', agent: 'explore', updated: 4_500 },
    { id: 'ses_sub', title: 'Button styles', directory: join(main, 'packages', 'ui'), project: 'web', agent: 'plan', model: 'opus', updated: 4_000 },
    { id: 'ses_feature', title: 'Feature work', directory: feature, project: 'web', agent: 'code', model: 'opus', updated: 3_000 },
    { id: 'ses_gone', title: 'Old worktree', directory: join(root, 'trees', 'gone'), project: 'web', agent: 'code', updated: 2_000 },
    { id: 'ses_other', title: 'Somewhere else', directory: join(root, 'web-app-2'), updated: 1_000 },
    { id: 'ses_archived', title: 'Archived', directory: main, project: 'web', updated: 900, archived: 950 }
  ]
}

const WORKSPACES = () => [
  { id: 'w-main', kind: 'worktree' as const, name: 'web-app', projectId: 'p', path: main, branch: 'main', hostId: 'local' },
  { id: 'w-feature', kind: 'worktree' as const, name: 'feature', projectId: 'p', path: feature, branch: 'feature', hostId: 'local' },
  { id: 'w-remote', kind: 'worktree' as const, name: 'remote', projectId: 'p', path: main, branch: 'main', hostId: 'ssh:box' }
]

async function start({ focused = 'w-main' as string | null, settings = {}, env = {}, workspaces = WORKSPACES(), cli = (async () => ({})) as OrcaCli, processes = '' } = {}) {
  const host = mockHost({
    settings: { databasePaths: '', kiloCommand: 'kilo', windowsShell: 'powershell', ...settings },
    results: {
      'workspace.list': { workspaces, truncated: false },
      'workspace.readContext': focused ? { workspaceId: focused, branch: 'main', displayName: 'x', terminals: [] } : null,
      'terminal.create': { terminalId: 't1' },
      'terminal.focus': { focused: true }
    }
  })
  const worker = await mountWorker({ default: createWorker({ env, home }, cli, async () => processes) }, { host })
  const query = async (change: Partial<SessionQuery> = {}) =>
    (await worker.request('sessions.query', { ...QUERY, ...change })) as unknown as SessionList
  const ids = async (change: Partial<SessionQuery> = {}) => (await query(change)).sessions.map((session) => session.id)
  return { host, worker, query, ids }
}

test('lists the focused worktree, its repository, or everything', async () => {
  const { ids, worker } = await start()
  assert.deepEqual(await ids(), ['ses_main', 'ses_sub'])
  assert.deepEqual(await ids({ scope: 'repo' }), ['ses_main', 'ses_sub', 'ses_feature', 'ses_gone'])
  assert.deepEqual(await ids({ scope: 'all' }), ['ses_main', 'ses_sub', 'ses_feature', 'ses_gone', 'ses_other'])
  assert.deepEqual(worker.refusals, [])
})

test('leaves the worktree scopes empty without a focused workspace on this machine', async () => {
  for (const focused of [null, 'w-remote']) {
    const { ids, query } = await start({ focused })
    assert.equal((await query()).workspace, null)
    assert.deepEqual(await ids({ scope: 'repo' }), [])
    assert.equal((await ids({ scope: 'all' })).length, 5)
  }
})

test('filters by agent and model, and offers the ones in scope', async () => {
  const { query, ids } = await start()
  const list = await query({ scope: 'repo' })
  assert.deepEqual(list.agents, ['code', 'plan'])
  assert.deepEqual(list.models, ['kilo/opus', 'kilo/sonnet'])
  assert.deepEqual(await ids({ scope: 'repo', agent: 'plan' }), ['ses_sub'])
  assert.deepEqual(await ids({ scope: 'repo', agent: 'code', model: 'kilo/opus' }), ['ses_feature'])
  assert.ok((await ids({ subagents: true })).includes('ses_child'))
})

test('searches titles, messages and tool calls', async () => {
  const { query, ids } = await start()
  assert.deepEqual(await ids({ search: 'button' }), ['ses_sub'])
  const [tool] = (await query({ search: 'cart.SPEC' })).sessions
  assert.deepEqual([tool.id, tool.snippet?.from, tool.snippet?.tool], ['ses_main', 'tool', 'bash'])
  const [quoted] = (await query({ search: '"50% off"' })).sessions
  assert.equal(quoted.snippet?.from, 'user')
  assert.match(quoted.snippet?.text ?? '', /says "50% off" twice/)
  assert.deepEqual(await ids({ search: 'reducers discount' }), ['ses_main'])
  assert.deepEqual(await ids({ search: 'reducers nowhere' }), [])
})

test('does not match hidden text, JSON keys or LIKE wildcards', async () => {
  const { ids } = await start()
  assert.deepEqual(await ids({ search: 'hidden reminder' }), [])
  assert.deepEqual(await ids({ search: 'synthetic' }), [])
  assert.deepEqual(await ids({ search: '5_%' }), [])
})

test('previews turns oldest first, ending on the answer', async () => {
  const { worker } = await start()
  const preview = (await worker.request('sessions.preview', { profile: database, id: 'ses_main', before: null })) as unknown as Preview
  assert.deepEqual(preview.turns.map((turn) => turn.role), ['user', 'assistant'])
  assert.equal(preview.turns[0].text, 'The checkout says "50% off" twice')
  assert.match(preview.turns[1].text, /^The discount/)
  assert.deepEqual(preview.turns[1].tools, [{ name: 'bash', count: 2 }, { name: 'edit', count: 1 }])
  assert.equal(preview.earlier, null)
  assert.equal(preview.command, 'kilo --session ses_main')
})

test('pages through a long conversation without gaps or repeats', async () => {
  const long = Array.from({ length: 15 }, (_, at) => ({ role: at % 2 ? ('assistant' as const) : ('user' as const), parts: [said(`turn ${at}`)] }))
  const path = join(root, 'long.db')
  makeKiloDatabase(path, {}, [{ id: 'ses_long', title: 'Long', directory: main, updated: 1, messages: long }])
  const { worker } = await start({ settings: { databasePaths: `Long = ${path}` } })
  let seen: string[] = []
  let before = null
  do {
    const page = (await worker.request('sessions.preview', { profile: path, id: 'ses_long', before })) as unknown as Preview
    seen = [...page.turns.map((turn) => turn.text), ...seen]
    before = page.earlier
  } while (before)
  assert.deepEqual(seen, long.map((_, at) => `turn ${at}`))
})

async function resume(id: string, options = {}) {
  const { worker, host } = await start(options)
  await worker.request('sessions.resume', { profile: (options as { profile?: string }).profile ?? database, id, anyway: false })
  const { workspaceId, command } = host.callsOf('terminal.create')[0] as { workspaceId: string; command: string }
  assert.equal(host.callsOf('terminal.focus').length, 1)
  assert.deepEqual(worker.refusals, [])
  return { workspaceId, command }
}

test('resumes in the workspace that holds the session', async () => {
  assert.deepEqual(await resume('ses_main', { focused: 'w-feature' }), { workspaceId: 'w-main', command: 'kilo --session ses_main' })
  assert.deepEqual(await resume('ses_feature'), { workspaceId: 'w-feature', command: 'kilo --session ses_feature' })
  assert.deepEqual(await resume('ses_sub'), { workspaceId: 'w-main', command: `kilo '${join(main, 'packages', 'ui')}' --session ses_sub` })
})

test('resumes in the focused workspace when the folder is gone', async () => {
  assert.deepEqual(await resume('ses_gone', { focused: 'w-feature' }), { workspaceId: 'w-feature', command: 'kilo --session ses_gone' })
})

test('hands another profile to Kilo in KILO_DB', async () => {
  const path = join(root, 'my work', 'kilo.db')
  makeKiloDatabase(path, {}, [{ id: 'ses_work', title: 'Work', directory: main, updated: 1 }])
  const settings = { databasePaths: `Work = ${path}` }
  assert.equal((await resume('ses_work', { settings, profile: path })).command, `KILO_DB='${path}' kilo --session ses_work`)
})

test('finds profiles in the usual places, once each, the one Kilo opens first', async () => {
  const share = join(home, '.local', 'share')
  makeKiloDatabase(join(share, 'kilo', 'beta.db'), {}, [])
  makeKiloDatabase(join(share, 'kilo-work', 'kilo.db'), {}, [])
  makeKiloDatabase(join(root, 'xdg', 'kilo', 'kilo.db'), {}, [])
  symlinkSync(database, join(root, 'link.db'))
  const { query } = await start({ env: { XDG_DATA_HOME: join(root, 'xdg'), KILO_DB: 'missing.db' }, settings: { databasePaths: `/nowhere.db\n${root}/link.db` } })
  const { profiles, problems, profile } = await query()
  assert.equal(profile, join(root, 'xdg', 'kilo', 'kilo.db'))
  assert.deepEqual(profiles.map(({ path }) => path).sort(), [
    join(share, 'kilo', 'beta.db'), join(share, 'kilo-work', 'kilo.db'), join(root, 'link.db'), join(root, 'xdg', 'kilo', 'kilo.db')
  ].sort())
  // With XDG_DATA_HOME set, a plain `kilo` opens none of the others.
  assert.ok(profiles.every(({ isDefault }) => !isDefault))
  assert.deepEqual(problems, ['/nowhere.db: not found'])
})

test('says where it looked when there is no database', async () => {
  rmSync(home, { recursive: true })
  const { query } = await start()
  const list = await query()
  assert.equal(list.profile, null)
  assert.deepEqual(list.lookedIn, [database])
})

test('refuses paths it did not find and ids Kilo did not make', async () => {
  const { worker } = await start()
  await assert.rejects(worker.request('sessions.preview', { profile: '/etc/passwd', id: 'ses_main', before: null }))
  await assert.rejects(worker.request('sessions.resume', { profile: database, id: 'ses_x; rm -rf ~', anyway: false }))
})

test('never writes to the database', async () => {
  const digest = () => createHash('sha256').update(readFileSync(database)).digest('hex')
  const before = digest()
  const { ids, worker } = await start()
  await ids({ scope: 'all', search: 'cart' })
  await worker.request('sessions.preview', { profile: database, id: 'ses_main', before: null })
  assert.equal(digest(), before)
  const db = openReadOnly(database)
  assert.throws(() => db.exec(`DELETE FROM session`), /readonly/)
  db.close()
})

// --- regressions ---

/** A second database with these sessions, named in settings. */
function another(...made: FixtureSession[]) {
  const path = join(root, 'another.db')
  makeKiloDatabase(path, {}, made)
  return { path, settings: { databasePaths: `Another = ${path}` } }
}

test('finds accented words whatever their case', async () => {
  const { path, settings } = another({ id: 'ses_fr', title: 'x', directory: main, updated: 1, messages: [{ role: 'user', parts: [said('Réparer le PANIER À ÉTÉ')] }] })
  const { ids } = await start({ settings })
  assert.deepEqual(await ids({ profile: path, search: 'à été' }), ['ses_fr'])
  assert.deepEqual(await ids({ profile: path, search: 'RÉPARER' }), ['ses_fr'])
})

test('shows the newest match of a word said hundreds of times', async () => {
  const messages = Array.from({ length: 250 }, (_, at) => ({ role: 'assistant' as const, parts: [said(`cart step ${at}`)] }))
  const { path, settings } = another({ id: 'ses_many', title: 'x', directory: main, updated: 1, messages })
  const { query } = await start({ settings })
  assert.equal((await query({ profile: path, search: 'cart' })).sessions[0].snippet?.text, 'cart step 249')
})

test('keeps the match in the snippet of text without spaces', async () => {
  const { path, settings } = another({ id: 'ses_min', title: 'x', directory: main, updated: 1, messages: [{ role: 'user', parts: [said(`${'a'.repeat(300)}needle${'b'.repeat(80)} and ${'c '.repeat(200)}`)] }] })
  const { query } = await start({ settings })
  assert.match((await query({ profile: path, search: 'needle' })).sessions[0].snippet?.text ?? '', /needle/)
})

test('matches a session stored under a symlink to the worktree', async () => {
  const link = join(root, 'link')
  symlinkSync(main, link)
  const { path, settings } = another({ id: 'ses_link', title: 'x', directory: link, updated: 1 })
  const { ids } = await start({ settings })
  assert.deepEqual(await ids({ profile: path }), ['ses_link'])
  assert.equal((await resume('ses_link', { settings, profile: path, focused: 'w-feature' })).workspaceId, 'w-main')
})

test('leaves sessions of a workspace nested in the focused one to that workspace', async () => {
  const nested = { ...WORKSPACES()[0], id: 'w-ui', name: 'ui', path: join(main, 'packages', 'ui') }
  const { ids } = await start({ workspaces: [...WORKSPACES(), nested] })
  assert.deepEqual(await ids(), ['ses_main'])
})

test('names the database when the terminal may inherit another', async () => {
  const other = join(root, 'env.db')
  makeKiloDatabase(other, {}, [])
  const { command } = await resume('ses_main', { env: { KILO_DB: other } })
  assert.equal(command, `KILO_DB='${database}' kilo --session ses_main`)
  const { query } = await start({ env: { KILO_DB: other } })
  assert.equal((await query()).profile, other)
})

test('reads databases of older Kilo releases', async () => {
  const path = join(root, 'old.db')
  makeKiloDatabase(path, {}, [{ id: 'ses_old', title: 'Old', directory: main, updated: 1 }])
  const db = new DatabaseSync(path)
  db.exec('ALTER TABLE session DROP COLUMN agent; ALTER TABLE session DROP COLUMN model; ALTER TABLE session DROP COLUMN time_archived;')
  db.close()
  const { ids } = await start({ settings: { databasePaths: `Old = ${path}` } })
  assert.deepEqual(await ids({ profile: path }), ['ses_old'])
})

test('sees what a running Kilo has just written, and does not block it', async () => {
  const writer = new DatabaseSync(database)
  writer.exec(`BEGIN IMMEDIATE; UPDATE session SET title = 'Not yet' WHERE id = 'ses_main'`)
  const { query } = await start()
  assert.equal((await query()).sessions[0].title, 'Fix the checkout')
  writer.exec('COMMIT')
  assert.equal((await query()).sessions[0].title, 'Not yet')
  writer.close()
})

test('skips damaged rows', async () => {
  const writer = new DatabaseSync(database)
  writer.exec(`INSERT INTO part VALUES ('prt_bad', 'msg_ses_main_0000', 'ses_main', 1, 1, '{"type":"text","text":"cart')`)
  writer.close()
  const { ids, worker } = await start()
  assert.deepEqual(await ids({ search: 'reducers' }), ['ses_main'])
  assert.deepEqual(await ids({ search: 'cart' }), ['ses_main'])
  await worker.request('sessions.preview', { profile: database, id: 'ses_main', before: null })
})

test('continues in a new chat that is told the last messages', async () => {
  const calls: (readonly string[])[] = []
  const cli: OrcaCli = async (args) => (calls.push(args), { outcome: { kind: 'structured' } })
  const { worker, host } = await start({ cli, focused: 'w-feature', env: { KILO_DB: 'elsewhere.db' } })
  const { prompt: told } = (await worker.request('sessions.handoff', { profile: database, id: 'ses_main' })) as { prompt: string }
  assert.deepEqual(await worker.request('sessions.chat', { profile: database, id: 'ses_main', prompt: told }), { workspace: 'web-app', chat: true })
  const args = calls[0]
  assert.equal(args[args.indexOf('--worktree') + 1], 'id:w-main')
  const prompt = args[args.indexOf('--prompt') + 1]
  assert.match(prompt, /"Fix the checkout"/)
  assert.match(prompt, /User: The checkout says "50% off" twice/)
  assert.match(prompt, /KILO_DB='.*kilo\.db' kilo export ses_main/)
  assert.ok(!prompt.includes('hidden reminder'))
  assert.equal(host.callsOf('terminal.create').length, 0)
})

/** Orca as it is when it will not let a terminal have `ses_main`, which `kind` holds. */
function held(kind: 'chat' | 'terminal'): OrcaCli {
  return async ([, , id]) => {
    if (id === 'ses_main') {
      throw new Error("ses_main is the agent's own conversation id. Address it as orca_session_id:5a68-cf15.")
    }
    return { orcaSessionId: id, kind }
  }
}
const refuseUnlessForked = ({ command }: { command: string }) => {
  if (!command.endsWith('--fork')) {
    throw hostError('action_failed', 'Orca could not complete this action')
  }
  return { terminalId: 't2' }
}

test('makes no copy of a session that an Orca chat holds unless told to', async () => {
  const { worker, host } = await start({ cli: held('chat') })
  host.respond('terminal.create', refuseUnlessForked)
  await assert.rejects(worker.request('sessions.resume', { profile: database, id: 'ses_main', anyway: false }), /belongs to an Orca chat/)
  assert.equal(host.callsOf('terminal.create').length, 1)
})

test('opens a copy of a session that an Orca chat holds, when the settings allow it', async () => {
  const { worker, host } = await start({ cli: held('chat'), settings: { copyChats: true } })
  host.respond('terminal.create', refuseUnlessForked)
  assert.deepEqual(await worker.request('sessions.resume', { profile: database, id: 'ses_main', anyway: false }), { workspace: 'web-app', copied: true })
  assert.deepEqual(host.callsOf('terminal.create').map((call) => (call as { command: string }).command), ['kilo --session ses_main', 'kilo --session ses_main --fork'])
})

test('makes no copy when a terminal fails for another reason', async () => {
  for (const cli of [held('terminal'), (async () => Promise.reject(new Error('No such agent'))) as OrcaCli]) {
    const { worker, host } = await start({ cli, settings: { copyChats: true } })
    host.respond('terminal.create', refuseUnlessForked)
    await assert.rejects(worker.request('sessions.resume', { profile: database, id: 'ses_main', anyway: false }), /could not complete/)
    assert.equal(host.callsOf('terminal.create').length, 1)
  }
})

test('starts no chat about a session in which nothing was said', async () => {
  const { worker } = await start()
  await assert.rejects(worker.request('sessions.handoff', { profile: database, id: 'ses_sub' }), /Nothing has been said/)
})

test('names workspaces the way the orca CLI takes them', () => {
  assert.equal(selectorOf('identity:wt2:local:42ac'), 'identity:wt2:local:42ac')
  assert.equal(selectorOf('folder:fda0'), 'folder:fda0')
  assert.equal(selectorOf('df7e::/code/app::workspace:dc35'), 'id:df7e::/code/app::workspace:dc35')
})

test('passes on why a chat could not start', async () => {
  const { worker } = await start({ cli: async () => Promise.reject(new Error('Kilo is not installed')) })
  await assert.rejects(worker.request('sessions.chat', { profile: database, id: 'ses_main', prompt: 'Go on' }), /not installed/)
})

test('keeps the start and the end of a long message, with its code blocks whole', () => {
  assert.equal(shorten('a'.repeat(4_000)), 'a'.repeat(4_000))
  const cut = shorten(`First.\n\`\`\`ts\n${'x'.repeat(9_000)}\n\`\`\`\nSo it was the cache.`)
  assert.match(cut, /^First\./)
  assert.match(cut, /x\n```\n\n\[… [\d,]+ characters left out …\]\n\n```\nx/)
  assert.match(cut, /So it was the cache\.$/)
})

test('sees a Kilo that was started for a session', () => {
  assert.ok(startedFor('ses_a1', '/bin/zsh\n/opt/kilo/libexec/kilo --session ses_a1\n'))
  assert.ok(startedFor('ses_a1', '"C:\\npm\\kilo.exe" C:\\app -s "ses_a1"\r\n'))
  for (const other of ['kilo --session ses_a12', 'kilo --session ses_a1 --fork', 'grep --session ses_a1', 'kilo export ses_a1', '']) {
    assert.equal(startedFor('ses_a1', other), false, other)
  }
})

test('asks before it resumes a session that is open, and goes on when told to', async () => {
  const { worker, host } = await start({ processes: 'kilo --session ses_main' })
  assert.deepEqual(await worker.request('sessions.resume', { profile: database, id: 'ses_main', anyway: false }), { inUse: 'open' })
  assert.equal(host.callsOf('terminal.create').length, 0)
  assert.deepEqual(await worker.request('sessions.resume', { profile: database, id: 'ses_main', anyway: true }), { workspace: 'web-app', copied: false })
})

test('asks while an answer is being written, but not about one that broke off long ago', async () => {
  const { worker } = await start()
  const write = (time: number, data: unknown): void => {
    const db = new DatabaseSync(database)
    db.prepare('INSERT OR REPLACE INTO message VALUES (?, ?, ?, ?, ?)').run('msg_z', 'ses_main', 9_000, time, JSON.stringify(data))
    db.close()
  }
  const resume = () => worker.request('sessions.resume', { profile: database, id: 'ses_main', anyway: false })
  write(Date.now(), { role: 'assistant', time: { created: 1 } })
  assert.deepEqual(await resume(), { inUse: 'working' })
  write(Date.now(), { role: 'assistant', time: { created: 1, completed: 2 } })
  assert.deepEqual(await resume(), { workspace: 'web-app', copied: false })
  write(Date.now() - 3_600_000, { role: 'assistant', time: { created: 1 } })
  assert.deepEqual(await resume(), { workspace: 'web-app', copied: false })
})
