import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, assert, beforeEach, hostError, mockHost, mountWorker, test } from 'orca/testing'
import type { Preview, SessionList, SessionQuery } from './protocol.ts'
import { createWorker } from './worker.ts'
import { handoff, selectorOf, type OrcaCli } from './worker/chat.ts'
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

async function start({ focused = 'w-main' as string | null, settings = {}, env = {}, workspaces = WORKSPACES(), cli = (async () => ({})) as OrcaCli, processes = '' as string | null } = {}) {
  const host = mockHost({
    settings: { databasePaths: '', kiloCommand: 'kilo', windowsShell: 'powershell', ...settings },
    results: {
      'workspace.list': { workspaces, truncated: false },
      'workspace.readContext': focused ? { workspaceId: focused, branch: 'main', displayName: 'x', terminals: [] } : null,
      'terminal.create': { terminalId: 't1' },
      'terminal.focus': { focused: true },
      'workspace.open': { opened: true }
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
    const { workspace, remote } = await query()
    assert.deepEqual([workspace, remote], [null, focused === 'w-remote'])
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
  assert.deepEqual(await worker.request('sessions.chat', { profile: database, id: 'ses_main', prompt: told, agent: 'kilo' }), { workspace: 'web-app', chat: true })
  const args = calls[0]
  assert.equal(args[args.indexOf('--worktree') + 1], 'id:w-main')
  const prompt = args[args.indexOf('--prompt') + 1]
  assert.match(prompt, /"Fix the checkout"/)
  assert.match(prompt, /User: The checkout says "50% off" twice/)
  assert.match(prompt, /KILO_DB='.*kilo\.db' kilo export ses_main/)
  assert.ok(!prompt.includes('hidden reminder'))
  assert.equal(host.callsOf('terminal.create').length, 0)
})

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
  await assert.rejects(worker.request('sessions.chat', { profile: database, id: 'ses_main', prompt: 'Go on', agent: 'kilo' }), /not installed/)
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

test('does not wrap one hand-off in another', () => {
  const user = (text: string) => ({ id: text, role: 'user' as const, at: 0, text, tools: [] })
  const kilo = (text: string) => ({ ...user(text), role: 'assistant' as const })
  let prompt = handoff('Pick a colour', [user('Teal, please.'), kilo('Noted.')], 'kilo export ses_1')
  for (const at of [2, 3, 4]) {
    prompt = handoff(`Chat ${at}`, [user(prompt), kilo(`Summary ${at}.`)], `kilo export ses_${at}`)
  }
  assert.equal(prompt.match(/Continue an earlier Kilo session/g)?.length, 1)
  assert.equal(prompt.match(/earlier-conversation>/g)?.length, 2)
  assert.match(prompt, /kilo export ses_4\n/)
  assert.ok(!prompt.includes('ses_3'))
  assert.match(prompt, /<earlier-conversation>\nUser: Teal, please\.\n\nAssistant: Noted\.\n\nAssistant: Summary 2\.\n\nAssistant: Summary 3\.\n\nAssistant: Summary 4\.\n</)
  assert.match(handoff('x', [user('Say "Continue an earlier Kilo session" again')], 'k'), /User: Say "Continue an earlier Kilo session" again/)
})

test('shows the newest thing said, and counts an answer of many steps once', async () => {
  const { query, worker } = await start()
  const [first, second] = (await query()).sessions
  assert.deepEqual([first.last, first.working], ['The discount was applied in two reducers. Fixed.', false])
  assert.equal(second.last, null)
  assert.deepEqual(await worker.request('sessions.counts', { profile: database, ids: ['ses_main', 'ses_sub'] }), { ses_main: 2, ses_sub: 0 })
})

test('shows neither hidden nor blank text as the last thing said', async () => {
  const messages = [
    { role: 'user' as const, parts: [said('Paint\n\n  it   teal')] },
    { role: 'assistant' as const, parts: [said(' \n '), ran('bash', {}, 'x'), { type: 'text', text: 'hidden', synthetic: true }] }
  ]
  const { path, settings } = another({ id: 'ses_blank', title: 'x', directory: main, updated: 1, messages })
  const { query } = await start({ settings })
  assert.equal((await query({ profile: path })).sessions[0].last, 'Paint it teal')
})

test('marks a session that is being answered', async () => {
  const db = new DatabaseSync(database)
  db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)').run('msg_z', 'ses_main', 9_000, Date.now(), '{"role":"assistant","time":{"created":1}}')
  db.close()
  const { query } = await start()
  assert.deepEqual((await query()).sessions.map(({ working }) => working), [true, false])
})

test('gives the first prompt with every page of a conversation', async () => {
  const messages = [{ role: 'user' as const, parts: [{ type: 'text', text: 'hidden', synthetic: true }] }, ...Array.from({ length: 12 }, (_, at) => ({ role: 'user' as const, parts: [said(`ask ${at}`)] }))]
  const { path, settings } = another({ id: 'ses_long', title: 'x', directory: main, updated: 1, messages })
  const { worker } = await start({ settings })
  const preview = (await worker.request('sessions.preview', { profile: path, id: 'ses_long', before: null })) as unknown as Preview
  assert.equal(preview.first?.text, 'ask 0')
  assert.equal(preview.turns.at(-1)?.text, 'ask 11')
})

test('opens the workspace of a session, but no other in its place', async () => {
  const { worker, host } = await start({ focused: 'w-main' })
  assert.deepEqual(await worker.request('sessions.show', { profile: database, id: 'ses_feature' }), { workspace: 'feature' })
  assert.deepEqual(host.callsOf('workspace.open'), [{ workspaceId: 'w-feature' }])
  await assert.rejects(worker.request('sessions.show', { profile: database, id: 'ses_gone' }), /not an Orca workspace/)
  assert.deepEqual(worker.refusals, [])
})

test('hands off to another installed agent, the way Orca opens it', async () => {
  const calls: (readonly string[])[] = []
  const cli: OrcaCli = async (args) => {
    calls.push(args)
    return args[1] === 'installed' ? { agents: [{ id: 'kilo', name: 'Kilocode', default: true }, { id: 'claude', name: 'Claude', default: false }] } : { outcome: { kind: 'terminal' } }
  }
  const { worker } = await start({ cli })
  assert.deepEqual(await worker.request('agents.list', {}), { agents: [{ id: 'claude', name: 'Claude' }] })
  await worker.request('sessions.chat', { profile: database, id: 'ses_main', prompt: 'Go on', agent: 'claude' })
  assert.deepEqual(calls[1].slice(0, 4), ['agent', 'launch', '--agent', 'claude'])
  assert.ok(!calls[1].includes('--surface'))
  await assert.rejects(worker.request('sessions.chat', { profile: database, id: 'ses_main', prompt: 'x', agent: '--help' }), /not an agent/)
  assert.equal(calls.length, 2)
})

function fakeKilo(complaint = '') {
  const script = join(root, 'fake-kilo.mjs')
  const log = join(root, 'kilo.log')
  writeFileSync(
    script,
    `import { DatabaseSync } from 'node:sqlite'
     import { appendFileSync } from 'node:fs'
     const args = process.argv.slice(2)
     appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args, db: process.env.KILO_DB ?? null }) + '\\n')
     if (${JSON.stringify(complaint)}) { console.error('\\x1b[91mError: \\x1b[0m' + ${JSON.stringify(complaint)}); process.exit(1) }
     const db = new DatabaseSync(process.env.KILO_DB ?? ${JSON.stringify(database)})
     db.prepare('DELETE FROM session WHERE id = ? OR parent_id = ?').run(args[2], args[2])`
  )
  const runs = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [])
  return { settings: { kiloCommand: `"${process.execPath}" "${script}"` }, runs }
}
// Enough environment for a child process to start.
const ENV = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ELECTRON_RUN_AS_NODE: '1' }

test('has Kilo delete a session, and says what goes with it', async () => {
  const { settings, runs } = fakeKilo()
  const { worker, ids } = await start({ settings, env: ENV })
  assert.deepEqual(await worker.request('sessions.beforeDelete', { profile: database, id: 'ses_main' }), { inUse: null, children: 1, chat: false })
  assert.deepEqual(runs(), [])
  assert.deepEqual(await worker.request('sessions.delete', { profile: database, id: 'ses_main', unchecked: false }), { title: 'Fix the checkout' })
  assert.deepEqual(runs(), [{ args: ['session', 'delete', 'ses_main'], db: database }])
  assert.deepEqual(await ids({ scope: 'all', subagents: true }), ['ses_sub', 'ses_feature', 'ses_gone', 'ses_other'])
})

test('deletes from the profile that is shown', async () => {
  const { settings, runs } = fakeKilo()
  const other = another({ id: 'ses_main', title: 'Same id', directory: main, updated: 1 })
  const { worker, ids } = await start({ settings: { ...settings, ...other.settings }, env: ENV })
  await worker.request('sessions.delete', { profile: other.path, id: 'ses_main', unchecked: false })
  assert.equal(runs()[0].db, other.path)
  assert.deepEqual(await ids({ profile: other.path }), [])
  assert.ok((await ids()).includes('ses_main'))
})

test('passes on why Kilo did not delete, and never claims it did', async () => {
  const id = 'ses_main'
  const refusing = await start({ settings: fakeKilo('Session is locked').settings, env: ENV })
  await assert.rejects(refusing.worker.request('sessions.delete', { profile: database, id, unchecked: false }), /^Error: Session is locked$|Session is locked/)
  const missing = await start({ settings: { kiloCommand: 'no-such-kilo-here' }, env: ENV })
  await assert.rejects(missing.worker.request('sessions.delete', { profile: database, id, unchecked: false }), /Kilo did not run/)
  assert.ok((await missing.ids()).includes(id))
})

test('deletes no session that is in use, nor one whose subagent is', async () => {
  const { settings, runs } = fakeKilo()
  for (const open of ['ses_main', 'ses_child']) {
    const { worker } = await start({ settings, env: ENV, processes: `kilo --session ${open}` })
    assert.equal(((await worker.request('sessions.beforeDelete', { profile: database, id: 'ses_main' })) as { inUse: string }).inUse, 'open')
    await assert.rejects(worker.request('sessions.delete', { profile: database, id: 'ses_main', unchecked: false }), /open in Kilo/)
  }
  assert.deepEqual(runs(), [])
})

test('runs nothing for an id Kilo did not make', async () => {
  const { settings, runs } = fakeKilo()
  const { worker } = await start({ settings, env: ENV })
  for (const id of ['ses_main; touch /tmp/x', '--help', 'ses_nope']) {
    await assert.rejects(worker.request('sessions.beforeDelete', { profile: database, id }))
    await assert.rejects(worker.request('sessions.delete', { profile: database, id, unchecked: false }))
  }
  await assert.rejects(worker.request('sessions.delete', { profile: '/etc/passwd', id: 'ses_main', unchecked: false }))
  assert.deepEqual(runs(), [])
})

test('survives odd subagent ids, and subagents that go in a circle', async () => {
  const odd = another(
    { id: 'ses_a', title: 'a', directory: main, updated: 1, parent: 'ses_(b' },
    { id: 'ses_(b', title: 'b', directory: main, updated: 1, parent: 'ses_a' }
  )
  const { worker } = await start({ settings: odd.settings, processes: 'kilo --session ses_z' })
  assert.deepEqual(await worker.request('sessions.beforeDelete', { profile: odd.path, id: 'ses_a' }), { inUse: null, children: 1, chat: false })
})

test('says so when it cannot tell whether a session is open', async () => {
  const { settings, runs } = fakeKilo()
  const { worker, host } = await start({ settings, env: ENV, processes: null })
  assert.deepEqual(await worker.request('sessions.resume', { profile: database, id: 'ses_main', anyway: false }), { inUse: 'unknown' })
  assert.equal(host.callsOf('terminal.create').length, 0)
  assert.equal(((await worker.request('sessions.beforeDelete', { profile: database, id: 'ses_main' })) as { inUse: string }).inUse, 'unknown')
  await assert.rejects(worker.request('sessions.delete', { profile: database, id: 'ses_main', unchecked: false }), /Could not check/)
  assert.equal(runs().length, 0)
  await worker.request('sessions.delete', { profile: database, id: 'ses_main', unchecked: true })
  assert.equal(runs().length, 1)
})

test('lists sessions whose times make no sense', async () => {
  const db = new DatabaseSync(database)
  db.exec(`UPDATE session SET time_updated = 'soon' WHERE id = 'ses_main'; UPDATE session SET time_updated = 9223372036854775807 WHERE id = 'ses_sub';
    UPDATE message SET time_updated = 9223372036854775807; UPDATE part SET time_created = 9223372036854775807`)
  db.close()
  const { query } = await start()
  assert.deepEqual((await query()).sessions.map(({ updatedAt }) => updatedAt), [0, 0])
  assert.equal((await query({ search: 'reducers' })).total, 1)
})

test('previews a session whose message times make no sense', async () => {
  const db = new DatabaseSync(database)
  db.exec(`UPDATE message SET time_created = 9223372036854775807 WHERE session_id = 'ses_main'`)
  db.close()
  const { worker } = await start()
  const preview = (await worker.request('sessions.preview', { profile: database, id: 'ses_main', before: null })) as unknown as Preview
  assert.equal(preview.first?.at, 0)
  assert.equal(preview.command, 'kilo --session ses_main')
})

test('previews a session whose folder no command can name', async () => {
  const odd = another({ id: 'ses_odd', title: 'x', directory: join(root, 'two\nlines'), updated: 1, messages: [{ role: 'user', parts: [said('Hello')] }] })
  mkdirSync(join(root, 'two\nlines'))
  const { worker } = await start({ settings: odd.settings })
  const preview = (await worker.request('sessions.preview', { profile: odd.path, id: 'ses_odd', before: null })) as unknown as Preview
  assert.deepEqual([preview.command, preview.first?.text], [null, 'Hello'])
  await assert.rejects(worker.request('sessions.resume', { profile: odd.path, id: 'ses_odd', anyway: true }), /cannot be used in a command line/)
})

test('takes a search of any length', async () => {
  const { ids } = await start()
  assert.deepEqual(await ids({ search: 'x'.repeat(60_000) }), [])
})
