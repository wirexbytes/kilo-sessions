import { assert, test } from 'orca/testing'
import type { Preview, SessionList, SessionRow, Turn } from '../protocol.ts'
import { createController, type Page } from './controller.ts'
import { sessions } from './view.ts'

const session = (id: string): SessionRow => ({ id, title: id, directory: '/a', agent: null, model: null, provider: null, updatedAt: 0, last: null, working: false, snippet: null, matches: 0 })
const listOf = (...ids: string[]): SessionList => ({
  profiles: [], profile: '/kilo.db', lookedIn: [], problems: [], workspace: { name: 'a', path: '/a' }, remote: false, sessions: ids.map(session), total: ids.length, agents: [], models: [], partial: false
})
const turn = (id: string): Turn => ({ id, role: 'user', at: 0, text: id, tools: [] })
const previewOf = (...ids: string[]): Preview => ({
  first: null, turns: ids.map(turn), earlier: { at: 1, id: ids[0] }, command: 'kilo', place: { workspace: 'a', own: true, folderExists: true }
})

function open() {
  const asked: { name: string; input: any; signal?: AbortSignal; answer: (value: unknown) => Promise<void>; fail: (message: string) => Promise<void> }[] = []
  const toasts: string[] = []
  const saved: unknown[] = []
  let busy = false
  let draws = 0
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
  const page: Page = {
    ask: (name, input, options) =>
      new Promise((resolve, reject) => {
        asked.push({
          name, input, signal: options?.signal,
          answer: (value) => (resolve(value as never), settle()),
          fail: (message) => (reject(new Error(message)), settle())
        })
      }),
    save: (view) => saved.push(view),
    set: async (key, value) => saved.push([key, value]),
    busy: (now) => (busy = now),
    drawFilters: () => undefined,
    drawList: () => (draws += 1),
    toast: (text) => toasts.push(text)
  }
  const panel = createController(page)
  const next = (name: string) => {
    // Counts load in parallel, so look those up by name.
    const at = name === 'sessions.counts' ? asked.findIndex((call) => call.name === name) : 0
    const [call] = asked.splice(at, 1)
    assert.equal(call?.name, name)
    return call!
  }
  return { panel, next, asked, toasts, saved, isBusy: () => busy, draws: () => draws }
}

async function opened(...ids: string[]) {
  const all = open()
  void all.panel.start({})
  await all.next('sessions.query').answer(listOf(...ids))
  await all.next('sessions.counts').answer(Object.fromEntries(ids.map((id) => [id, 1])))
  return all
}

test('starts in the focused worktree, or where it was left', () => {
  const fresh = open()
  void fresh.panel.start({})
  assert.equal(fresh.next('sessions.query').input.scope, 'worktree')
  const left = open()
  void left.panel.start({ scope: 'all', profile: '/work.db' })
  assert.deepEqual([left.asked[0].input.scope, left.asked[0].input.profile], ['all', '/work.db'])
})

test('a new search stops the last one and ignores its late answer', async () => {
  const { panel, next, isBusy } = await opened('ses_a')
  void panel.search('one')
  void panel.search('two')
  const [first, second] = [next('sessions.query'), next('sessions.query')]
  assert.ok(first.signal?.aborted)
  await second.answer(listOf('ses_two'))
  await first.answer(listOf('ses_one'))
  assert.deepEqual(panel.state.list?.sessions.map(({ id }) => id), ['ses_two'])
  assert.equal(isBusy(), false)
})

test('reads an open conversation again after the workspace changes', async () => {
  const { panel, next } = await opened('ses_a')
  void panel.toggle('ses_a')
  await next('sessions.preview').answer(previewOf('t2'))
  void panel.refresh()
  await next('sessions.query').answer(listOf('ses_a'))
  await next('sessions.preview').answer(previewOf('t3'))
  assert.deepEqual((panel.state.previews.get('ses_a') as Preview).turns.map(({ id }) => id), ['t3'])
})

test('drops a preview asked for before the profile changed', async () => {
  const { panel, next } = await opened('ses_a')
  void panel.toggle('ses_a')
  const late = next('sessions.preview')
  void panel.setProfile('/work.db')
  await late.answer(previewOf('t1'))
  assert.equal(panel.state.previews.size, 0)
})

test('adds earlier messages once, even when pressed twice', async () => {
  const { panel, next } = await opened('ses_a')
  void panel.toggle('ses_a')
  await next('sessions.preview').answer(previewOf('t2'))
  void panel.earlier('ses_a')
  void panel.earlier('ses_a')
  await next('sessions.preview').answer(previewOf('t1'))
  await next('sessions.preview').answer(previewOf('t1'))
  assert.deepEqual((panel.state.previews.get('ses_a') as Preview).turns.map(({ id }) => id), ['t1', 't2'])
})

test('resumes once at a time and says when it fails', async () => {
  const { panel, next, asked, toasts } = await opened('ses_a')
  void panel.resume('ses_a')
  void panel.resume('ses_a')
  const only = next('sessions.resume')
  assert.equal(asked.length, 0)
  await only.fail('no terminal')
  assert.deepEqual(toasts, ['Could not resume: no terminal'])
  assert.equal(panel.state.resuming, null)
})

test('recovers from an error', async () => {
  const { panel, next } = await opened('ses_a')
  void panel.refresh()
  await next('sessions.query').fail('locked')
  assert.equal(panel.state.error, 'locked')
  void panel.refresh()
  await next('sessions.query').answer(listOf('ses_a'))
  assert.equal(panel.state.error, null)
})

test('remembers the view but not the search', async () => {
  const { panel, saved } = await opened('ses_a')
  void panel.search('secret')
  void panel.setScope('all')
  assert.deepEqual(saved, [{ scope: 'all', profile: '/kilo.db', subagents: false }])
})

test('saves a setting, and says when a new chat became a terminal', async () => {
  const { panel, next, toasts, saved } = await opened('ses_a')
  await panel.setSetting('kiloCommand', 'kilo2')
  assert.deepEqual(saved, [['kiloCommand', 'kilo2']])
  void panel.chat('ses_a')
  await next('sessions.handoff').answer({ prompt: 'Continue', workspace: 'a' })
  void panel.confirm()
  await next('sessions.chat').answer({ workspace: 'a', chat: false })
  assert.match(toasts.at(-1) ?? '', /started in a terminal/)
})

test('says when it had to open a copy', async () => {
  const { panel, next, toasts } = await opened('ses_a')
  void panel.resume('ses_a')
  await next('sessions.resume').answer({ workspace: 'a', copied: true })
  assert.match(toasts.at(-1) ?? '', /a copy with its full history opened in a/)
})

test('leaves the settings alone while the list loads behind them', async () => {
  const { panel, next, draws } = await opened('ses_a')
  panel.showSettings(true)
  const before = draws()
  void panel.refresh()
  await next('sessions.query').answer(listOf('ses_a'))
  assert.equal(draws(), before)
  panel.showSettings(false)
  assert.equal(draws(), before + 1)
})

test('shows what a chat will be told, and sends just that once confirmed', async () => {
  const { panel, next, asked } = await opened('ses_a')
  void panel.chat('ses_a')
  await next('sessions.handoff').answer({ prompt: 'Continue <this>', workspace: 'a' })
  assert.equal(asked.length, 0)
  assert.match(sessions(panel.state, 0), /Continue &#60;this&#62;/)
  void panel.confirm()
  assert.equal(next('sessions.chat').input.prompt, 'Continue <this>')
})

test('warns about a session in use, then cancels or goes on', async () => {
  const { panel, next, asked, toasts } = await opened('ses_a')
  void panel.resume('ses_a')
  const first = next('sessions.resume')
  assert.equal(first.input.anyway, false)
  await first.answer({ inUse: 'open' })
  assert.match(sessions(panel.state, 0), /already open in another Kilo/)
  assert.equal(toasts.length, 0)
  await panel.cancel()
  await panel.confirm()
  assert.equal(asked.length, 0)
  void panel.resume('ses_a')
  await next('sessions.resume').answer({ inUse: 'working' })
  void panel.confirm()
  const again = next('sessions.resume')
  assert.equal(again.input.anyway, true)
  await again.answer({ workspace: 'a', copied: false })
  assert.equal(panel.state.asking, null)
})

test('counts messages after the list shows, and again only where something changed', async () => {
  const { panel, next, asked } = open()
  void panel.start({})
  await next('sessions.query').answer(listOf('ses_a', 'ses_b'))
  assert.ok(!/message/.test(sessions(panel.state, 0)))
  const counting = next('sessions.counts')
  assert.deepEqual(counting.input.ids, ['ses_a', 'ses_b'])
  await counting.answer({ ses_a: 1, ses_b: 1200 })
  assert.match(sessions(panel.state, 0), /1 message<[^]*1,200 messages</)
  void panel.refresh()
  const list = listOf('ses_a', 'ses_b')
  list.sessions[1].updatedAt = 5
  await next('sessions.query').answer(list)
  assert.deepEqual(next('sessions.counts').input.ids, ['ses_b'])
  assert.equal(asked.length, 0)
})

test('keeps the counts of one profile out of another', async () => {
  const { panel, next } = open()
  void panel.start({})
  await next('sessions.query').answer(listOf('ses_a'))
  const late = next('sessions.counts')
  void panel.setProfile('/work.db')
  await late.answer({ ses_a: 7 })
  assert.equal(panel.state.counts.size, 0)
})

test('opens one menu at a time and closes it when something is done', async () => {
  const { panel, next } = await opened('ses_a', 'ses_b')
  await panel.menu('ses_a')
  await panel.menu('ses_b')
  assert.equal(sessions(panel.state, 0).match(/role="menu"/g)?.length, 1)
  await panel.menu('ses_b')
  assert.equal(panel.state.menu, null)
  await panel.menu('ses_a')
  void panel.show('ses_a')
  assert.equal(panel.state.menu, null)
  await next('sessions.show').answer({ workspace: 'a' })
})

test('deletes only after asking, then reads the list again', async () => {
  const { panel, next, asked, toasts } = await opened('ses_a', 'ses_b')
  void panel.toggle('ses_a')
  await next('sessions.preview').answer(previewOf('t1'))
  void panel.remove('ses_a')
  await next('sessions.beforeDelete').answer({ inUse: null, children: 2, chat: true })
  assert.equal(asked.length, 0)
  assert.match(sessions(panel.state, 0), /Delete this session\?[^]*2 subagent sessions go with it[^]*An Orca chat/)
  void panel.confirm()
  const deleting = next('sessions.delete')
  assert.deepEqual(deleting.input, { profile: '/kilo.db', id: 'ses_a', unchecked: false })
  await deleting.answer({ title: 'ses_a' })
  assert.deepEqual([panel.state.expanded, panel.state.previews.has('ses_a')], [null, false])
  await next('sessions.query').answer(listOf('ses_b'))
  assert.deepEqual(toasts, ['Deleted “ses_a”.'])
})

test('deletes nothing when cancelled, in use, or refused', async () => {
  const { panel, next, asked, toasts } = await opened('ses_a')
  void panel.remove('ses_a')
  await next('sessions.beforeDelete').answer({ inUse: null, children: 0, chat: false })
  await panel.cancel()
  await panel.confirm()
  assert.equal(asked.length, 0)
  void panel.remove('ses_a')
  await next('sessions.beforeDelete').answer({ inUse: 'open', children: 0, chat: false })
  assert.equal(panel.state.asking, null)
  assert.match(toasts.at(-1) ?? '', /open in Kilo/)
  void panel.remove('ses_a')
  await next('sessions.beforeDelete').answer({ inUse: null, children: 0, chat: false })
  void panel.confirm()
  await next('sessions.delete').fail('Kilo left it in place.')
  assert.equal(asked.length, 0)
  assert.equal(toasts.at(-1), 'Could not delete: Kilo left it in place.')
})

test('drops a question about a profile that is no longer shown', async () => {
  const { panel, next } = await opened('ses_a')
  void panel.remove('ses_a')
  const late = next('sessions.beforeDelete')
  void panel.setProfile('/work.db')
  await late.answer({ inUse: null, children: 0, chat: false })
  assert.equal(panel.state.asking, null)
})

test('hands off to the agent that was picked', async () => {
  const { panel, next, toasts } = await opened('ses_a')
  void panel.handOff('ses_a')
  const listing = next('agents.list')
  await next('sessions.handoff').answer({ prompt: 'Continue', workspace: 'a' })
  await listing.answer({ agents: [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }] })
  assert.match(sessions(panel.state, 0), /value="claude" selected/)
  panel.pickAgent('codex')
  void panel.confirm()
  const starting = next('sessions.chat')
  assert.equal(starting.input.agent, 'codex')
  await starting.answer({ workspace: 'a', chat: false })
  assert.equal(toasts.at(-1), 'Started Codex in a.')
})

test('says when there is no agent to hand off to', async () => {
  const { panel, next, toasts } = await opened('ses_a')
  void panel.handOff('ses_a')
  const listing = next('agents.list')
  await next('sessions.handoff').answer({ prompt: 'Continue', workspace: 'a' })
  await listing.answer({ agents: [] })
  assert.match(toasts[0], /no other agent/)
  assert.equal(panel.state.asking, null)
})

test('copies the command of a session that was never opened', async () => {
  const { panel, next } = await opened('ses_a')
  const command = panel.commandOf('ses_a')
  await next('sessions.preview').answer(previewOf('t1'))
  assert.equal(await command, 'kilo')
  assert.equal(await panel.commandOf('ses_a'), 'kilo')
})

test('reads a conversation again once it went on, but leaves an open one alone', async () => {
  const { panel, next } = await opened('ses_a', 'ses_b')
  for (const id of ['ses_a', 'ses_b']) {
    void panel.toggle(id)
    await next('sessions.preview').answer(previewOf('t1'))
  }
  const later = listOf('ses_a', 'ses_b')
  later.sessions.forEach((row) => (row.updatedAt = 9))
  void panel.load()
  await next('sessions.query').answer(later)
  assert.deepEqual([...panel.state.previews.keys()], ['ses_b'])
})

test('reads an open conversation that went on again once it is reopened', async () => {
  const { panel, next } = await opened('ses_a')
  void panel.toggle('ses_a')
  await next('sessions.preview').answer(previewOf('t1'))
  const later = listOf('ses_a')
  later.sessions[0].updatedAt = 9
  void panel.load()
  await next('sessions.query').answer(later)
  await next('sessions.counts').answer({ ses_a: 2 })
  void panel.toggle('ses_a')
  void panel.toggle('ses_a')
  await next('sessions.preview').answer(previewOf('t2'))
  const preview = panel.state.previews.get('ses_a')
  assert.ok(preview && 'turns' in preview && preview.turns.some(({ id }) => id === 't2'))
})

test('stops counting for a list that was replaced', async () => {
  const { panel, next } = open()
  void panel.start({})
  await next('sessions.query').answer(listOf('ses_a'))
  const first = next('sessions.counts')
  void panel.search('x')
  await next('sessions.query').answer(listOf('ses_b'))
  assert.ok(first.signal?.aborted)
  assert.deepEqual(next('sessions.counts').input.ids, ['ses_b'])
})

test('shows that it is busy while a session is being deleted', async () => {
  const { panel, next, isBusy } = await opened('ses_a')
  void panel.remove('ses_a')
  await next('sessions.beforeDelete').answer({ inUse: null, children: 0, chat: false })
  assert.equal(isBusy(), false)
  void panel.confirm()
  assert.equal(isBusy(), true)
  await next('sessions.delete').answer({ title: 'a' })
  await next('sessions.query').answer(listOf())
  assert.equal(isBusy(), false)
})

const inProfile = (profile: string, ...ids: string[]): SessionList => ({ ...listOf(...ids), profile })
const DELETABLE = { inUse: null, children: 0, chat: false }

test('drops a question when another database takes the place of its own', async () => {
  const { panel, next, asked } = await opened('ses_a')
  void panel.remove('ses_a')
  await next('sessions.beforeDelete').answer(DELETABLE)
  void panel.more()
  await next('sessions.query').answer(inProfile('/other.db', 'ses_a'))
  assert.equal(panel.state.asking, null)
  next('sessions.counts')
  await panel.confirm()
  assert.equal(asked.length, 0)
})

test('acts on the database whose rows are on screen, not the one being loaded', async () => {
  const { panel, next } = await opened('ses_a')
  void panel.setProfile('/work.db')
  const loading = next('sessions.query')
  void panel.remove('ses_a')
  const before = next('sessions.beforeDelete')
  assert.equal(before.input.profile, '/kilo.db')
  await before.answer(DELETABLE)
  void panel.confirm()
  const deleting = next('sessions.delete')
  assert.equal(deleting.input.profile, '/kilo.db')
  void panel.toggle('ses_a')
  const preview = next('sessions.preview')
  assert.equal(preview.input.profile, '/kilo.db')
  await preview.answer(previewOf('t1'))
  await loading.answer(inProfile('/work.db', 'ses_a'))
  assert.equal(panel.state.previews.size, 0)
})

test('a new search takes back what was asked', async () => {
  const { panel, next } = await opened('ses_a')
  void panel.remove('ses_a')
  await next('sessions.beforeDelete').answer(DELETABLE)
  void panel.search('x')
  assert.equal(panel.state.asking, null)
})

test('never draws over the settings', async () => {
  const { panel, next, draws } = await opened('ses_a')
  void panel.toggle('ses_a')
  void panel.resume('ses_a')
  panel.showSettings(true)
  const before = draws()
  await next('sessions.preview').answer(previewOf('t1'))
  await next('sessions.resume').answer({ workspace: 'a', copied: false })
  assert.equal(draws(), before)
})

test('tries a conversation that could not be read again, and says why a copy failed', async () => {
  const { panel, next } = await opened('ses_a')
  void panel.toggle('ses_a')
  await next('sessions.preview').fail('locked')
  void panel.toggle('ses_a')
  void panel.toggle('ses_a')
  await next('sessions.preview').fail('still locked')
  const command = panel.commandOf('ses_a')
  const failed = assert.rejects(command, /locked for good/)
  await next('sessions.preview').fail('locked for good')
  await failed
  const other = panel.commandOf('ses_a')
  const refused = assert.rejects(other, /cannot be written/)
  await next('sessions.preview').answer({ ...previewOf('t1'), command: null })
  await refused
})

test('warns before deleting what it could not check', async () => {
  const { panel, next } = await opened('ses_a')
  void panel.remove('ses_a')
  await next('sessions.beforeDelete').answer({ ...DELETABLE, inUse: 'unknown' })
  assert.match(sessions(panel.state, 0), /Could not check whether it is/)
  void panel.confirm()
  assert.equal(next('sessions.delete').input.unchecked, true)
})

test('asks nothing about a session that left the list', async () => {
  const { panel, next } = await opened('ses_a')
  void panel.remove('ses_a')
  const late = next('sessions.beforeDelete')
  void panel.search('x')
  await next('sessions.query').answer(listOf('ses_b'))
  await late.answer(DELETABLE)
  assert.equal(panel.state.asking, null)
  next('sessions.counts')
  void panel.remove('ses_b')
  await next('sessions.beforeDelete').answer(DELETABLE)
  void panel.load()
  await next('sessions.query').answer(listOf('ses_c'))
  assert.equal(panel.state.asking, null)
})
