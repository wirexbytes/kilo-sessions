import { assert, test } from 'orca/testing'
import type { Preview, SessionList, SessionRow, Turn } from '../protocol.ts'
import { createController, type Page } from './controller.ts'
import { sessions } from './view.ts'

const session = (id: string): SessionRow => ({ id, title: id, directory: '/a', agent: null, model: null, provider: null, updatedAt: 0, isSubagent: false, snippet: null, matches: 0 })
const listOf = (...ids: string[]): SessionList => ({
  profiles: [], profile: '/kilo.db', lookedIn: [], problems: [], workspace: { name: 'a', path: '/a' }, sessions: ids.map(session), total: ids.length, agents: [], models: [], partial: false
})
const turn = (id: string): Turn => ({ id, role: 'user', at: 0, text: id, tools: [] })
const previewOf = (...ids: string[]): Preview => ({
  turns: ids.map(turn), earlier: { at: 1, id: ids[0] }, command: 'kilo', place: { workspace: 'a', own: true, folderExists: true }
})

/** A panel whose worker answers when the test says so. */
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
    const call = asked.shift()
    assert.equal(call?.name, name)
    return call!
  }
  return { panel, next, asked, toasts, saved, isBusy: () => busy, draws: () => draws }
}

async function opened(...ids: string[]) {
  const all = open()
  void all.panel.start({})
  await all.next('sessions.query').answer(listOf(...ids))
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
  await next('sessions.query').answer(listOf('ses_b'))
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
