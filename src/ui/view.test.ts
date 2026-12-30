import { assert, test } from 'orca/testing'
import { MAX_ROWS, type Settings } from '../protocol.ts'
import { ago, mark, prose, sessions, type State } from './view.ts'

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
  const list = { profiles: [], profile: null, lookedIn: ['/x/<kilo>.db'], problems: [], workspace: null, sessions: [], total: 0, agents: [], models: [], partial: false }
  const state: State = { scope: 'worktree', profile: null, agent: null, model: null, subagents: false, search: '', limit: 1, list, error: null, expanded: null, previews: new Map(), resuming: null, asking: null, settings, configuring: false }
  const html = sessions(state, 0)
  assert.match(html, /No Kilo database found/)
  assert.match(html, /\/x\/&#60;kilo&#62;\.db/)
})

test('stops offering more at the most one answer holds', () => {
  const session = { id: 'ses_a', title: 'a', directory: '/a', agent: null, model: null, provider: null, updatedAt: 0, isSubagent: false, snippet: null, matches: 0 }
  const show = (count: number): string => {
    const list = { profiles: [], profile: '/k', lookedIn: [], problems: [], workspace: null, sessions: Array(count).fill(session), total: 9_999, agents: [], models: [], partial: false }
    return sessions({ scope: 'all', profile: '/k', agent: null, model: null, subagents: false, search: '', limit: 1, list, error: null, expanded: null, previews: new Map(), resuming: null, asking: null, settings, configuring: false }, 0)
  }
  assert.match(show(100), /data-act="more"/)
  assert.ok(!/data-act="more"/.test(show(MAX_ROWS)))
})

test('marks every session as Kilo, and shows the settings escaped', () => {
  const session = { id: 'ses_a', title: 'a', directory: '/a', agent: null, model: null, provider: null, updatedAt: 0, isSubagent: false, snippet: null, matches: 0 }
  const list = { profiles: [], profile: '/k', lookedIn: [], problems: [], workspace: null, sessions: [session], total: 1, agents: [], models: [], partial: false }
  const state: State = { scope: 'all', profile: '/k', agent: null, model: null, subagents: false, search: '', limit: 1, list, error: null, expanded: null, previews: new Map(), resuming: null, asking: null, settings: { ...settings, windowsShell: 'cmd', databasePaths: '</textarea><b>' }, configuring: false }
  assert.match(sessions(state, 0), /<span class="source">Kilo</)
  const form = sessions({ ...state, configuring: true }, 0)
  assert.match(form, /value="cmd" selected/)
  assert.match(form, /type="checkbox" checked/)
  assert.ok(!form.includes('</textarea><b>'))
})
