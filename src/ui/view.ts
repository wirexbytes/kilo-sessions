import { MAX_ROWS, type Agent, type InUse, type Place, type Preview, type Scope, type SessionList, type SessionRow, type Settings, type Turn } from '../protocol.ts'
import { parseTerms, termsPattern } from '../search.ts'

export type Asking =
  | { about: InUse }
  | { about: 'chat'; prompt: string; workspace: string; agents: Agent[]; agent: string }
  | { about: 'delete'; children: number; chat: boolean; unchecked: boolean }
export type Question = Asking & { id: string; profile: string }

export type State = {
  scope: Scope
  profile: string | null
  agent: string | null
  model: string | null
  subagents: boolean
  search: string
  limit: number
  list: SessionList | null
  error: string | null
  expanded: string | null
  previews: Map<string, Preview | { error: string }>
  counts: Map<string, { at: number; count: number }>
  menu: string | null
  resuming: string | null
  asking: Question | null
  settings: Settings
  configuring: boolean
}

const SCOPES: { value: Scope; label: string; hint: string }[] = [
  { value: 'worktree', label: 'Workspace', hint: 'Sessions in the focused workspace' },
  { value: 'repo', label: 'Project', hint: 'Sessions in any worktree of this project' },
  { value: 'all', label: 'All', hint: 'Every session in this Kilo database' }
]

const ICONS = {
  play: '<path d="M7 5v14l11-7z" />',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h8" />',
  dots: '<circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" />',
  send: '<path d="M4 12h15m-6-6 6 6-6 6" />',
  folder: '<path d="M3 6h6l2 2h10v11H3z" />',
  hash: '<path d="M9 4 7 20M17 4l-2 16M4 9h16M4 15h16" />',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />',
  tool: '<path d="m5 8 4 4-4 4" /><path d="M12 17h7" />',
  chat: '<path d="M4 5h16v11H9l-5 4z" />'
}

const icon = (name: keyof typeof ICONS): string =>
  `<svg class="icon icon-${name}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`

export function escape(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)
}

export function mark(text: string, terms: readonly string[]): string {
  if (terms.length === 0) {
    return escape(text)
  }
  let html = ''
  let end = 0
  for (const match of text.matchAll(termsPattern(terms))) {
    html += `${escape(text.slice(end, match.index))}<mark>${escape(match[0])}</mark>`
    end = match.index + match[0].length
  }
  return html + escape(text.slice(end))
}

export function prose(text: string, terms: readonly string[]): string {
  return text
    .split(/^```[^\n]*\n?/m)
    .map((block, index) => {
      if (index % 2) {
        return `<pre>${mark(block.replace(/\n$/, ''), terms)}</pre>`
      }
      const trimmed = block.trim()
      return trimmed && `<p>${inline(trimmed, terms)}</p>`
    })
    .join('')
}

function inline(text: string, terms: readonly string[]): string {
  return text
    .split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/)
    .map((piece, index) => {
      if (index % 2 === 0) {
        return mark(piece, terms)
      }
      return piece.startsWith('`')
        ? `<code>${mark(piece.slice(1, -1), terms)}</code>`
        : `<strong>${mark(piece.slice(2, -2), terms)}</strong>`
    })
    .join('')
}

const plain = (text: string): string => text.replace(/\*\*|`+|^#+ /g, '')

export function ago(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m ago`
  if (minutes < 60 * 24) return `${Math.floor(minutes / 60)}h ago`
  if (minutes < 60 * 24 * 7) return `${Math.floor(minutes / 60 / 24)}d ago`
  const sameYear = new Date(at).getFullYear() === new Date(now).getFullYear()
  return new Date(at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: sameYear ? undefined : 'numeric' })
}

const lastSegment = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path

function select(name: string, label: string, value: string | null, any: string | null, options: { value: string; label: string }[]): string {
  const choices = any === null ? options : [{ value: '', label: any }, ...options]
  return `<select data-filter="${name}" aria-label="${label}"${value && any !== null ? ' class="set"' : ''}>${choices
    .map((option) => `<option value="${escape(option.value)}"${option.value === (value ?? '') ? ' selected' : ''}>${escape(option.label)}</option>`)
    .join('')}</select>`
}

export function filters(state: State): string {
  const { list } = state
  const scopes = SCOPES.map(
    ({ value, label, hint }) =>
      `<button type="button" data-act="scope" data-value="${value}" aria-pressed="${value === state.scope}" title="${hint}">${label}</button>`
  ).join('')
  if (!list?.profile || state.configuring) {
    return ''
  }
  // Keep the active filter listed so it can be cleared.
  const withCurrent = (values: string[], current: string | null): { value: string; label: string }[] =>
    (current && !values.includes(current) ? [...values, current] : values).map((value) => ({ value, label: value }))
  const agents = withCurrent(list.agents, state.agent)
  const models = withCurrent(list.models, state.model).map(({ value }) => ({ value, label: lastSegment(value) }))
  const profiles = list.profiles.map(({ id, label }) => ({ value: id, label }))
  return `<div class="segments" role="group" aria-label="Where">${scopes}</div>
    <div class="selects">
      ${profiles.length > 1 ? select('profile', 'Kilo profile', list.profile, null, profiles) : ''}
      ${select('agent', 'Agent', state.agent, 'Any agent', agents)}
      ${select('model', 'Model', state.model, 'Any model', models)}
    </div>`
}

function place(state: State): string {
  const name = state.list?.workspace?.name
  if (state.scope === 'all') {
    return 'in all workspaces'
  }
  return state.scope === 'repo' ? 'in this project' : name ? `in ${name}` : 'in this workspace'
}

export function counted({ list, search }: State): string {
  if (!list?.profile) {
    return ''
  }
  const noun = parseTerms(search).length > 0 ? (list.total === 1 ? 'match' : 'matches') : list.total === 1 ? 'session' : 'sessions'
  return `${list.total.toLocaleString()} ${noun}`
}

export function sessions(state: State, now: number): string {
  const { list, error } = state
  if (state.configuring) {
    return settingsForm(state.settings)
  }
  if (error) {
    return empty('Could not read the sessions', escape(error), button('refresh', 'Try again'))
  }
  if (!list) {
    return ''
  }
  if (!list.profile) {
    return setup(list)
  }
  const problems = list.problems.length
    ? `<p class="problem">Check “More Kilo databases” in the settings. ${list.problems.map(escape).join('; ')}.</p>`
    : ''
  const searching = parseTerms(state.search).length > 0
  const where = place(state)
  const summary = `<div class="summary"><span>${escape(where[0].toUpperCase() + where.slice(1))}</span>
    <label title="Sessions that agents started for their own subtasks"><input type="checkbox" data-filter="subagents"${state.subagents ? ' checked' : ''} /> Subagents</label></div>`
  const partial = list.partial ? `<p class="problem">The search stopped early. Older sessions were not searched; narrow it to reach them.</p>` : ''
  if (list.sessions.length === 0) {
    return problems + summary + partial + nothing(state, searching)
  }
  const cut = list.total > list.sessions.length
  const more = !cut
    ? ''
    : list.sessions.length < MAX_ROWS
      ? `<div class="more">${button('more', 'Show more')}</div>`
      : `<p class="quiet more">These are the newest ${MAX_ROWS}. Search or filter to reach older ones.</p>`
  return `${problems}${summary}${partial}<ul>${list.sessions.map((session) => row(session, state, now)).join('')}</ul>${more}`
}

function row(session: SessionRow, state: State, now: number): string {
  const terms = parseTerms(state.search)
  const open = state.expanded === session.id
  const { snippet } = session
  const id = escape(session.id)
  const off = state.resuming ? ' disabled' : ''
  const elsewhere = state.scope !== 'worktree' || session.directory !== state.list?.workspace?.path
  const count = state.counts.get(session.id)?.count
  const meta = [
    session.working && '<span class="working">Working</span>',
    elsewhere && `<span class="folder" title="${escape(session.directory)}">${escape(lastSegment(session.directory))}</span>`,
    count !== undefined && `<span>${count === 1 ? '1 message' : `${count.toLocaleString()} messages`}</span>`,
    `<time datetime="${new Date(session.updatedAt).toISOString()}">${ago(session.updatedAt, now)}</time>`
  ].filter(Boolean)
  const from = snippet && (snippet.from === 'user' ? 'You' : snippet.from === 'tool' ? escape(snippet.tool ?? 'Tool') : 'Kilo')
  const matches = session.matches > 1 ? `<span class="count">${session.matches >= 100 ? '100+' : session.matches} matches</span>` : ''
  const says = snippet
    ? `<span class="snippet"><b>${from}:</b> ${mark(snippet.text, terms)}${matches}</span>`
    : session.last && !open
      ? `<span class="last">${escape(plain(session.last))}</span>`
      : ''
  return `<li class="session${open ? ' open' : ''}">
    <div class="row" data-id="${id}">
      <button type="button" class="summary-button" data-act="toggle" data-id="${id}" aria-expanded="${open}">
        <span class="title">${mark(session.title, terms)}</span>
        ${says}
        <span class="meta"><img class="kilo" src="./kilo.png" alt="Kilo" />${meta.join('')}</span>
      </button>
      <button type="button" class="icon-button" data-act="resume" data-id="${id}" aria-label="Resume ${escape(session.title)} in a terminal" title="Resume in terminal"${off}>${icon('play')}</button>
      <button type="button" class="icon-button" data-act="menu" data-id="${id}" aria-label="More for ${escape(session.title)}" title="More" aria-haspopup="menu" aria-expanded="${state.menu === session.id}"${off}>${icon('dots')}</button>
    </div>
    ${state.menu === session.id ? menu(id) : ''}
    ${state.asking?.id === session.id ? question(state.asking) : ''}
    ${open ? detail(session, state, terms, now) : ''}
  </li>`
}

function menu(id: string): string {
  const item = (act: string, name: keyof typeof ICONS, label: string, kind = ''): string =>
    `<button type="button" class="item${kind}" role="menuitem" tabindex="-1" data-act="${act}" data-id="${id}">${icon(name)}${label}</button>`
  return `<div class="menu" role="menu" aria-label="Session">
    ${item('resume', 'play', 'Resume in terminal')}
    ${item('chat', 'chat', 'Start new chat from this')}
    ${item('handoff', 'send', 'Hand off to another agent…')}
    <hr />
    ${item('show', 'folder', 'Open workspace')}
    ${item('copy', 'copy', 'Copy resume command')}
    ${item('copy-id', 'hash', 'Copy session ID')}
    <hr />
    ${item('delete', 'trash', 'Delete session…', ' danger')}
  </div>`
}

function question(asking: Question): string {
  const [says, go, kind] = asks(asking)
  return `<div class="question" role="group" aria-label="Before it goes on">${says}
    <div class="actions"><button type="button" class="${kind}" data-act="confirm">${go}</button>${button('cancel', 'Cancel')}</div>
  </div>`
}

const IN_USE: Record<InUse, string> = {
  open: 'This session is already open in another Kilo.',
  working: 'Kilo is still answering in this session.',
  unknown: 'Could not check whether this session is open in another Kilo.'
}

function asks(asking: Question): [says: string, go: string, kind: 'primary' | 'destructive'] {
  if (asking.about === 'chat') {
    const kilo = asking.agent === 'kilo'
    const options = asking.agents.map(({ id, name }) => `<option value="${escape(id)}"${id === asking.agent ? ' selected' : ''}>${escape(name)}</option>`).join('')
    const agent = kilo ? '' : `<label class="pick">Agent <select data-pick="agent">${options}</select></label>`
    return [
      `${agent}<p>This starts a new session in <b>${escape(asking.workspace)}</b> and sends it this message:</p><pre class="prompt" data-key="prompt" tabindex="0">${escape(asking.prompt)}</pre>`,
      kilo ? 'Start chat' : 'Hand off',
      'primary'
    ]
  }
  if (asking.about === 'delete') {
    const { children, chat, unchecked } = asking
    const warnings = [
      children === 1 && 'Its subagent session goes with it.',
      children > 1 && `Its ${children} subagent sessions go with it.`,
      chat && 'An Orca chat belongs to it and may stop working.'
    ]
    const caveat = unchecked ? 'Could not check whether it is.' : 'An idle one cannot always be detected.'
    return [
      `<p><b>Delete this session?</b> ${['Kilo removes it for good, with all its messages.', ...warnings].filter(Boolean).join(' ')}</p>
      <p class="quiet">If it is open in Kilo, close it there first. ${caveat}</p>`,
      'Delete',
      'destructive'
    ]
  }
  return [
    `<p>${IN_USE[asking.about]} Two at once can mix up the conversation.</p>`,
    'Resume anyway',
    'primary'
  ]
}

function detail(session: SessionRow, state: State, terms: readonly string[], now: number): string {
  const preview = state.previews.get(session.id)
  if (!preview) {
    return `<div class="detail"><p class="quiet">Reading the conversation…</p></div>`
  }
  if ('error' in preview) {
    return `<div class="detail"><p class="problem">${escape(preview.error)}</p></div>`
  }
  const id = escape(session.id)
  const { first, place } = preview
  const earlier = preview.earlier ? `<button type="button" class="link" data-act="earlier" data-id="${id}">Show earlier messages</button>` : ''
  const off = state.resuming || !place.workspace ? ' disabled' : ''
  const rest = preview.turns.filter((turn) => turn.id !== first?.id)
  const turns = rest.map((turn) => turnOf(turn, terms, now)).join('')
  const made = [session.agent, session.model && lastSegment(session.model)].filter((part) => part !== null).map(escape).join(' · ')
  return `<div class="detail">
    <div class="actions">
      <button type="button" class="primary" data-act="resume" data-id="${id}"${off}>${icon('play')}${state.resuming === session.id ? 'One moment…' : 'Resume in terminal'}</button>
      <button type="button" class="secondary" data-act="chat" data-id="${id}" title="A new session that is told the last messages of this one"${off}>${icon('chat')}New chat</button>
    </div>
    <p class="quiet">${placeNote(place)}</p>
    ${made && `<p class="quiet" title="Agent and model">${made}</p>`}
    ${first ? firstPrompt(first, id, terms) : ''}
    ${turns || earlier ? `<div class="turns" data-key="turns:${id}" tabindex="0" role="region" aria-label="Latest messages">${earlier}${turns}</div>` : ''}
    ${first || turns ? '' : '<p class="quiet">No messages yet.</p>'}
  </div>`
}

function firstPrompt({ text }: Turn, id: string, terms: readonly string[]): string {
  return `<section class="first">
    <h3>First prompt
      <button type="button" class="icon-button" data-act="copy-first" data-id="${id}" aria-label="Copy the first prompt" title="Copy">${icon('copy')}</button>
    </h3>
    <div class="first-text" data-key="first:${id}" tabindex="0">${prose(text, terms)}</div>
  </section>`
}

function placeNote({ workspace, own, folderExists }: Place): string {
  if (!workspace) {
    return 'Open a workspace to resume here, or copy the command.'
  }
  const name = `<b>${escape(workspace)}</b>`
  if (own) {
    return `Opens a terminal in ${name}.`
  }
  return folderExists
    ? `Its folder is not an Orca workspace. Opens a terminal in ${name} and starts Kilo in that folder.`
    : `Its folder no longer exists. Opens a terminal in ${name} instead.`
}

function turnOf(turn: Turn, terms: readonly string[], now: number): string {
  const calls = turn.tools.map(({ name, count }) => (count > 1 ? `${escape(name)} ×${count}` : escape(name))).join(', ')
  return `<article class="turn ${turn.role}">
    <h3>${turn.role === 'user' ? 'You' : 'Kilo'} <time>${ago(turn.at, now)}</time></h3>
    ${calls ? `<p class="tools">${icon('tool')}<span>${calls}</span></p>` : ''}
    ${prose(turn.text, terms)}
  </article>`
}

function settingsForm(settings: Settings): string {
  const options = (values: [string, string][], current: string): string =>
    values.map(([value, label]) => `<option value="${value}"${value === current ? ' selected' : ''}>${label}</option>`).join('')
  return `<div class="settings">
    <div class="settings-head"><h2>Settings</h2>${button('settings', 'Done')}</div>
    <label>More Kilo databases
      <textarea data-setting="databasePaths" rows="3" spellcheck="false" placeholder="Work = ~/work/kilo/kilo.db">${escape(settings.databasePaths)}</textarea></label>
    <p class="quiet">One per line. Databases in Kilo's usual folders are found without this.</p>
    <label>Kilo command
      <input data-setting="kiloCommand" type="text" spellcheck="false" value="${escape(settings.kiloCommand)}" placeholder="kilo" /></label>
    <p class="quiet">What starts Kilo in your terminal. Chats use the Kilo that Orca finds.</p>
    <label class="check"><input data-setting="copyChats" type="checkbox"${settings.copyChats ? ' checked' : ''} /> Resume a copy of sessions that belong to an Orca chat</label>
    <p class="quiet">Orca does not let a terminal resume those. The copy has the full history and is a new Kilo session.</p>
    <label class="windows-only">Shell of your Orca terminals
      <select data-setting="windowsShell">${options([['powershell', 'PowerShell'], ['cmd', 'Command Prompt'], ['posix', 'Git Bash']], settings.windowsShell)}</select></label>
    <p class="quiet">Changes are saved as you make them. The same settings are in Orca under Settings → Plugins → Kilo Sessions.</p>
  </div>`
}

const button = (act: string, label: string, value = ''): string =>
  `<button type="button" class="secondary" data-act="${act}"${value && ` data-value="${value}"`}>${label}</button>`

function empty(title: string, html: string, actions = ''): string {
  return `<div class="empty"><h2>${title}</h2><p>${html}</p>${actions && `<div class="actions">${actions}</div>`}</div>`
}

function nothing(state: State, searching: boolean): string {
  const wider = `${state.scope === 'worktree' && state.list?.workspace ? button('scope', 'Look in the project', 'repo') : ''}${
    state.scope === 'all' ? '' : button('scope', 'Look everywhere', 'all')
  }`
  if (state.scope !== 'all' && !state.list?.workspace) {
    return state.list?.remote
      ? empty('This workspace is on another computer', 'Kilo Sessions only shows sessions on this computer.', wider)
      : empty('No workspace focused', 'Open a workspace to see its sessions.', wider)
  }
  if (searching) {
    return empty('Nothing found', `No title or conversation ${escape(place(state))} has “${escape(state.search.trim())}”.`, wider)
  }
  if (state.agent || state.model) {
    return empty('No sessions with these filters', 'Choose another agent or model.', button('clear', 'Clear filters'))
  }
  return empty('No Kilo sessions here yet', 'Run <code>kilo</code> in a terminal to start one, or look further.', wider)
}

function setup(list: SessionList): string {
  return `<div class="empty setup"><h2>No Kilo database found</h2>
    <ol>
      <li>Install the Kilo Code CLI: <code>npm install -g @kilocode/cli</code></li>
      <li>Run <code>kilo</code> in a project and send a first message.</li>
      <li>Come back here and refresh.</li>
    </ol>
    <div class="actions">${button('refresh', 'Refresh')}${button('locate', 'Ask kilo where it is')}</div>
    <p class="quiet">Looked for ${list.lookedIn.map((path) => `<code>${escape(path)}</code>`).join(', ')}. If yours is elsewhere, add it under “More Kilo databases” in the settings.</p>
    ${list.problems.length ? `<p class="problem">${list.problems.map(escape).join('; ')}</p>` : ''}</div>`
}
