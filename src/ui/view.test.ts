import { assert, test } from 'orca/testing'
import { MAX_ROWS, type Preview, type SessionRow, type Settings, type Turn } from '../protocol.ts'
import { ago, counted, filters, mark, prose, sessions, type State } from './view.ts'

const settings: Settings = { databasePaths: '', kiloCommand: 'kilo', copyChats: true, windowsShell: 'powershell' }

test('escapes what it marks', () => {
  assert.equal(mark('<b>Cart</b>', ['cart']), '&#60;b&#62;<mark>Cart</mark>&#60;/b&#62;')
  assert.equal(mark('a&b', []), 'a&#38;b')
})

test('reads code blocks, inline code and bold, all escaped', () => {
  assert.equal(prose('Run `a<b` **now**\n```sh\n<x>\n```\nDone', []), '<p>Run <code>a&#60;b</code> <strong>now</strong></p><pre>&#60;x&#62;</pre><p>Done</p>')
})

test('says how long ago', () => {
  const now = Date.UTC(2026, 5, 15)
  assert.deepEqual([0, 5, 60 * 3, 60 * 50].map((minutes) => ago(now - minutes * 60_000, now)), ['now', '5m ago', '3h ago', '2d ago'])
})

test('explains how to start when there is no database', () => {
  const list = { profiles: [], profile: null, lookedIn: ['/x/<kilo>.db'], problems: [], workspace: null, remote: false, sessions: [], total: 0, agents: [], models: [], partial: false }
  const state: State = { scope: 'worktree', profile: null, agent: null, model: null, subagents: false, search: '', limit: 1, list, error: null, expanded: null, previews: new Map(), counts: new Map(), menu: null, resuming: null, asking: null, settings, configuring: false }
  const html = sessions(state, 0)
  assert.match(html, /No Kilo database found/)
  assert.match(html, /\/x\/&#60;kilo&#62;\.db/)
})

test('stops offering more at the most one answer holds', () => {
  const session = { id: 'ses_a', title: 'a', directory: '/a', agent: null, model: null, provider: null, updatedAt: 0, last: null, working: false, snippet: null, matches: 0 }
  const show = (count: number): string => {
    const list = { profiles: [], profile: '/k', lookedIn: [], problems: [], workspace: null, remote: false, sessions: Array(count).fill(session), total: 9_999, agents: [], models: [], partial: false }
    return sessions({ scope: 'all', profile: '/k', agent: null, model: null, subagents: false, search: '', limit: 1, list, error: null, expanded: null, previews: new Map(), counts: new Map(), menu: null, resuming: null, asking: null, settings, configuring: false }, 0)
  }
  assert.match(show(100), /data-act="more"/)
  assert.ok(!/data-act="more"/.test(show(MAX_ROWS)))
})

test('marks every session as Kilo, and shows the settings escaped', () => {
  const session = { id: 'ses_a', title: 'a', directory: '/a', agent: null, model: null, provider: null, updatedAt: 0, last: null, working: false, snippet: null, matches: 0 }
  const list = { profiles: [], profile: '/k', lookedIn: [], problems: [], workspace: null, remote: false, sessions: [session], total: 1, agents: [], models: [], partial: false }
  const state: State = { scope: 'all', profile: '/k', agent: null, model: null, subagents: false, search: '', limit: 1, list, error: null, expanded: null, previews: new Map(), counts: new Map(), menu: null, resuming: null, asking: null, settings: { ...settings, windowsShell: 'cmd', databasePaths: '</textarea><b>' }, configuring: false }
  assert.match(sessions(state, 0), /<img class="kilo" src=".\/kilo.png" alt="Kilo"/)
  const form = sessions({ ...state, configuring: true }, 0)
  assert.match(form, /value="cmd" selected/)
  assert.match(form, /type="checkbox" checked/)
  assert.ok(!form.includes('</textarea><b>'))
})

const row: SessionRow = { id: 'ses_a', title: 'Fix <it>', directory: '/code/shop', agent: 'code', model: 'kilo/x/sonnet', provider: 'kilo', updatedAt: 0, last: null, working: false, snippet: null, matches: 0 }
const showing = (session: Partial<SessionRow>, change: Partial<State> = {}): State => ({
  scope: 'all', profile: '/k', agent: null, model: null, subagents: false, search: '', limit: 1, error: null, expanded: null, previews: new Map(), counts: new Map(), menu: null, resuming: null, asking: null, settings, configuring: false,
  list: { profiles: [], profile: '/k', lookedIn: [], problems: [], workspace: { name: 'shop', path: '/code/shop' }, remote: false, sessions: [{ ...row, ...session }], total: 1, agents: [], models: [], partial: false },
  ...change
})
const turn = (id: string, text: string): Turn => ({ id, role: 'user', at: 0, text, tools: [] })

test('shows the last thing said, or what a search matched instead', () => {
  assert.match(sessions(showing({ last: '**All** `<b>done</b>`' }), 0), /class="last">All &#60;b&#62;done/)
  const found = sessions(showing({ last: 'All done', snippet: { text: 'the cart', from: 'user', tool: null, at: 0 } }, { search: 'cart' }), 0)
  assert.match(found, /the <mark>cart<\/mark>/)
  assert.ok(!found.includes('All done'))
})

test('marks a session being answered, and names the folder unless it is plain', () => {
  assert.match(sessions(showing({ working: true }), 0), /class="working">Working[^]*class="folder"[^>]*>shop</)
  const here = sessions(showing({}, { scope: 'worktree' }), 0)
  assert.ok(!here.includes('class="folder"') && !here.includes('class="working"'))
})

test('counts sessions, or matches', () => {
  assert.equal(counted(showing({})), '1 session')
  assert.equal(counted(showing({}, { search: 'cart' })), '1 match')
  assert.equal(counted(showing({}, { list: null })), '')
})

test('shows the first prompt once, apart from the latest messages', () => {
  const open = (...turns: Turn[]): string => {
    const preview: Preview = { first: turn('t1', 'Start <here>'), turns, earlier: null, command: 'kilo', place: { workspace: 'shop', own: true, folderExists: true } }
    return sessions(showing({}, { expanded: 'ses_a', previews: new Map([['ses_a', preview]]) }), 0)
  }
  const whole = open(turn('t1', 'Start <here>'), turn('t2', 'Go on'))
  assert.equal(whole.match(/Start &#60;here&#62;/g)?.length, 1)
  assert.match(whole, /Go on/)
  assert.match(whole, /code · sonnet/)
  assert.ok(!open(turn('t1', 'Start <here>')).includes('class="turns"'))
})

test('explains a workspace on another computer', () => {
  const state = showing({}, { scope: 'worktree' })
  const list = { ...state.list!, sessions: [], total: 0, workspace: null }
  assert.match(sessions({ ...state, list: { ...list, remote: true } }, 0), /only shows sessions on this computer/)
  assert.match(sessions({ ...state, list }, 0), /No workspace focused/)
})

test('lets no text from a database or from Orca become markup', () => {
  const bad = `"'><img src=x onerror=alert(1)>`
  const said: Turn = { id: bad, role: 'assistant', at: 0, text: `${bad} \`${bad}\` **${bad}**\n\`\`\`${bad}\n${bad}\n\`\`\``, tools: [{ name: bad, count: 2 }] }
  const preview: Preview = { first: { ...said, id: 'f' }, turns: [said], earlier: { at: 0, id: bad }, command: bad, place: { workspace: bad, own: false, folderExists: true } }
  const session = { id: bad, title: bad, directory: `/${bad}`, agent: bad, model: bad, last: bad, working: true }
  const askings = [
    { about: 'chat' as const, prompt: bad, workspace: bad, agents: [{ id: bad, name: bad }], agent: bad },
    { about: 'delete' as const, children: 1, chat: true, unchecked: false }
  ]
  for (const search of ['', 'img', '"']) {
    for (const asking of askings) {
      for (const expanded of [bad, null]) {
        const snippet = search ? { text: bad, from: 'tool' as const, tool: bad, at: 0 } : null
        const state = showing({ ...session, snippet }, { search, expanded, menu: bad, asking: { ...asking, id: bad, profile: bad }, previews: new Map([[bad, preview]]) })
        state.list!.agents = state.list!.models = [bad]
        state.list!.problems = [bad]
        const html = sessions(state, 0) + filters(state)
        assert.deepEqual([...new Set(html.match(/<img[^>]*>/g))], ['<img class="kilo" src="./kilo.png" alt="Kilo" />'])
        assert.ok(!/<[^>]*(onerror|""[^\s/>])/.test(html.replace(/"[^"]*"/g, '""')), html)
      }
    }
  }
})
