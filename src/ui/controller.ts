import type { PluginRequestInput, PluginRequestOutput, PluginRequests } from 'orca'
import type { Agent, Scope, SessionList, Settings } from '../protocol.ts'
import type { Asking, Question, State } from './view.ts'

const PAGE = 100
const SEARCH_TIMEOUT_MS = 40_000
const SLOW_TIMEOUT_MS = 70_000

const KILO: Agent = { id: 'kilo', name: 'Kilo' }

export type SavedView = { scope?: Scope; profile?: string | null; subagents?: boolean }

export type Scroll = 'stay' | 'newest' | 'earlier'

export type Page = {
  ask: <K extends keyof PluginRequests>(
    name: K,
    input: PluginRequestInput<K>,
    options?: { signal?: AbortSignal; timeoutMs?: number }
  ) => Promise<PluginRequestOutput<K>>
  save: (view: SavedView) => void
  set: (key: keyof Settings, value: string | boolean) => Promise<unknown>
  busy: (busy: boolean) => void
  drawFilters: (state: State) => void
  drawList: (state: State, scroll: Scroll) => void
  toast: (text: string) => void
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export function createController(page: Page) {
  const state: State = {
    scope: 'worktree',
    profile: null,
    agent: null,
    model: null,
    subagents: false,
    search: '',
    limit: PAGE,
    list: null,
    error: null,
    expanded: null,
    previews: new Map(),
    counts: new Map(),
    menu: null,
    resuming: null,
    asking: null,
    settings: { databasePaths: '', kiloCommand: 'kilo', copyChats: false, windowsShell: 'powershell' },
    configuring: false
  }
  let running: AbortController | null = null
  let counting: AbortController | null = null
  let loading = false
  const outdated = new Set<string>()
  // Don't redraw over a settings field being edited.
  const redraw = (scroll: Scroll): void => {
    if (!state.configuring) {
      page.drawList(state, scroll)
    }
  }
  const listed = (id: string): boolean => state.list?.sessions.some((session) => session.id === id) ?? false
  const showBusy = (): void => page.busy(loading || state.resuming !== null)

  async function load(): Promise<void> {
    running?.abort()
    const mine = new AbortController()
    running = mine
    loading = true
    showBusy()
    const { profile, scope, agent, model, subagents, search, limit } = state
    try {
      const list = await page.ask(
        'sessions.query',
        { profile, scope, agent, model, subagents, search, limit },
        { signal: mine.signal, timeoutMs: SEARCH_TIMEOUT_MS }
      )
      if (running !== mine) {
        return
      }
      if (state.list && state.list.profile !== list.profile) {
        forgetPreviews()
        state.counts = new Map()
      }
      forgetChanged(list)
      state.list = list
      state.profile = list.profile
      if (state.asking && !listed(state.asking.id)) {
        state.asking = null
      }
      state.error = null
    } catch (error) {
      if (running !== mine) {
        return
      }
      state.error = messageOf(error)
    }
    loading = false
    showBusy()
    if (state.configuring) {
      return
    }
    page.drawFilters(state)
    redraw('stay')
    void loadCounts()
    const { expanded } = state
    if (expanded && !state.previews.has(expanded) && listed(expanded)) {
      await loadPreview(expanded)
    }
  }

  function forgetChanged({ sessions }: SessionList): void {
    const before = new Map(state.list?.sessions.map(({ id, updatedAt }) => [id, updatedAt]))
    for (const { id, updatedAt } of sessions) {
      if (!before.has(id) || before.get(id) === updatedAt) {
        continue
      }
      if (id === state.expanded) {
        outdated.add(id)
      } else {
        state.previews.delete(id)
      }
    }
  }

  async function loadCounts(): Promise<void> {
    counting?.abort()
    const mine = new AbortController()
    counting = mine
    const { list, counts, profile } = state
    const changed = (list?.sessions ?? []).filter(({ id, updatedAt }) => counts.get(id)?.at !== updatedAt)
    if (!profile || changed.length === 0) {
      return
    }
    try {
      const counted = await page.ask('sessions.counts', { profile, ids: changed.map(({ id }) => id) }, { signal: mine.signal, timeoutMs: SEARCH_TIMEOUT_MS })
      for (const { id, updatedAt } of changed) {
        counts.set(id, { at: updatedAt, count: counted[id] ?? 0 })
      }
    } catch {
      return
    }
    if (counting === mine && state.counts === counts) {
      redraw('stay')
    }
  }

  async function loadPreview(id: string, earlier = false): Promise<void> {
    const { previews } = state
    const profile = state.list?.profile
    const known = previews.get(id)
    const shown = known && 'turns' in known ? known : null
    if (!profile || (earlier && !shown?.earlier)) {
      return
    }
    try {
      const preview = await page.ask('sessions.preview', { profile, id, before: earlier && shown ? shown.earlier : null })
      // Pressed twice: the turns are already there.
      if (state.previews !== previews || previews.get(id) !== known) {
        return
      }
      previews.set(id, earlier && shown ? { ...shown, turns: [...preview.turns, ...shown.turns], earlier: preview.earlier } : preview)
    } catch (error) {
      if (state.previews !== previews) {
        return
      }
      if (earlier) {
        page.toast(messageOf(error))
        return
      }
      previews.set(id, { error: messageOf(error) })
    }
    if (state.expanded === id) {
      redraw(earlier ? 'earlier' : 'newest')
    }
  }

  async function act(id: string, what: string, work: (profile: string) => Promise<Asking | void>, from?: string): Promise<void> {
    const { previews } = state
    const profile = from ?? state.list?.profile
    if (!profile || state.resuming) {
      return
    }
    state.resuming = id
    state.asking = null
    state.menu = null
    showBusy()
    redraw('stay')
    try {
      const asking = await work(profile)
      if (asking && state.previews === previews && listed(id)) {
        state.asking = { ...asking, id, profile }
      }
    } catch (error) {
      page.toast(`Could not ${what}: ${messageOf(error)}`)
    }
    state.resuming = null
    showBusy()
    redraw('stay')
  }

  const resume = (id: string, anyway: boolean, from?: string): Promise<void> =>
    act(id, 'resume', async (profile) => {
      const answer = await page.ask('sessions.resume', { profile, id, anyway }, { timeoutMs: SLOW_TIMEOUT_MS })
      if ('inUse' in answer) {
        return { about: answer.inUse }
      }
      page.toast(answer.copied ? `This session belongs to an Orca chat, so a copy with its full history opened in ${answer.workspace}.` : `Resumed in ${answer.workspace}.`)
    }, from)

  const askChat = (id: string, others: boolean): Promise<void> =>
    act(id, others ? 'hand off' : 'start the chat', async (profile) => {
      const [{ agents }, told] = await Promise.all([
        others ? page.ask('agents.list', {}, { timeoutMs: SLOW_TIMEOUT_MS }) : { agents: [KILO] },
        page.ask('sessions.handoff', { profile, id })
      ])
      if (agents.length === 0) {
        throw new Error('Orca found no other agent on this computer.')
      }
      return { about: 'chat', ...told, agents, agent: agents[0].id }
    })

  const startChat = (asking: Extract<Question, { about: 'chat' }>): Promise<void> =>
    act(asking.id, 'start the chat', async (profile) => {
      const { id, agent, prompt, agents } = asking
      const { workspace, chat } = await page.ask('sessions.chat', { profile, id, prompt, agent }, { timeoutMs: SLOW_TIMEOUT_MS })
      const name = agents.find((known) => known.id === agent)?.name ?? agent
      const started = chat ? `Started a new chat in ${workspace}.` : `Orca could not open a chat, so the new session started in a terminal in ${workspace}.`
      page.toast(agent === KILO.id ? started : `Started ${name} in ${workspace}.`)
    }, asking.profile)

  const askDelete = (id: string): Promise<void> =>
    act(id, 'delete', async (profile) => {
      const { inUse, children, chat } = await page.ask('sessions.beforeDelete', { profile, id }, { timeoutMs: SLOW_TIMEOUT_MS })
      if (inUse === 'open' || inUse === 'working') {
        throw new Error(inUse === 'open' ? 'it is open in Kilo. Close it there first.' : 'Kilo is still answering in it.')
      }
      return { about: 'delete', children, chat, unchecked: inUse === 'unknown' }
    })

  async function remove({ id, profile: from, unchecked }: Extract<Question, { about: 'delete' }>): Promise<void> {
    let removed = false
    await act(id, 'delete', async (profile) => {
      const { title } = await page.ask('sessions.delete', { profile, id, unchecked }, { timeoutMs: SLOW_TIMEOUT_MS })
      removed = true
      page.toast(`Deleted “${title}”.`)
    }, from)
    if (removed) {
      state.expanded = state.expanded === id ? null : state.expanded
      state.previews.delete(id)
      await load()
    }
  }

  function forgetPreviews(): void {
    state.previews = new Map()
    state.asking = null
    state.menu = null
  }

  function changed(): Promise<void> {
    state.limit = PAGE
    state.expanded = null
    state.asking = null
    state.menu = null
    page.save({ scope: state.scope, profile: state.profile, subagents: state.subagents })
    return load()
  }

  return {
    state,
    load,

    start(saved: SavedView): Promise<void> {
      state.scope = saved.scope ?? state.scope
      state.profile = saved.profile ?? null
      state.subagents = saved.subagents ?? false
      return load()
    },

    refresh(): Promise<void> {
      forgetPreviews()
      return load()
    },

    setScope(scope: Scope): Promise<void> {
      state.scope = scope
      page.drawFilters(state)
      return changed()
    },

    setFilter(filter: 'agent' | 'model', value: string | null): Promise<void> {
      state[filter] = value
      return changed()
    },

    clearFilters(): Promise<void> {
      state.agent = null
      state.model = null
      return changed()
    },

    setSubagents(shown: boolean): Promise<void> {
      state.subagents = shown
      return changed()
    },

    setProfile(id: string): Promise<void> {
      state.profile = id
      state.agent = null
      state.model = null
      state.counts = new Map()
      forgetPreviews()
      return changed()
    },

    search(text: string): Promise<void> {
      state.search = text
      state.asking = null
      state.menu = null
      state.limit = PAGE
      state.expanded = null
      return load()
    },

    more(): Promise<void> {
      state.limit += PAGE
      return load()
    },

    async toggle(id: string): Promise<void> {
      state.expanded = state.expanded === id ? null : id
      state.menu = null
      if (outdated.delete(id)) {
        state.previews.delete(id)
      }
      redraw('newest')
      const known = state.previews.get(id)
      if (state.expanded && (!known || 'error' in known)) {
        await loadPreview(id)
      }
    },

    earlier: (id: string): Promise<void> => loadPreview(id, true),

    resume: (id: string): Promise<void> => resume(id, false),
    chat: (id: string): Promise<void> => askChat(id, false),
    handOff: (id: string): Promise<void> => askChat(id, true),
    remove: askDelete,

    show: (id: string): Promise<void> =>
      act(id, 'open the workspace', async (profile) => {
        const { workspace } = await page.ask('sessions.show', { profile, id })
        page.toast(`Opened ${workspace}.`)
      }),

    async menu(id: string | null): Promise<void> {
      const next = state.menu === id ? null : id
      if (next !== state.menu) {
        state.menu = next
        redraw('stay')
      }
    },

    pickAgent(agent: string): void {
      if (state.asking?.about === 'chat') {
        state.asking = { ...state.asking, agent }
      }
    },

    async commandOf(id: string): Promise<string> {
      const known = state.previews.get(id)
      if (!known || 'error' in known) {
        await loadPreview(id)
      }
      const preview = state.previews.get(id)
      if (!preview || 'error' in preview) {
        throw new Error(preview?.error ?? 'The list changed. Try again.')
      }
      if (preview.command === null) {
        throw new Error('The name of its folder cannot be written in a command.')
      }
      return preview.command
    },

    async confirm(): Promise<void> {
      const { asking } = state
      if (asking?.about === 'chat') {
        await startChat(asking)
      } else if (asking?.about === 'delete') {
        await remove(asking)
      } else if (asking) {
        await resume(asking.id, true, asking.profile)
      }
    },

    async cancel(): Promise<void> {
      state.asking = null
      redraw('stay')
    },

    useSettings(settings: Partial<Settings>): void {
      state.settings = { ...state.settings, ...settings }
    },

    showSettings(shown: boolean): void {
      state.configuring = shown
      page.drawFilters(state)
      page.drawList(state, 'stay')
      if (shown) {
        return
      }
      void loadCounts()
      if (state.expanded && !state.previews.has(state.expanded)) {
        void loadPreview(state.expanded)
      }
    },

    async setSetting(key: keyof Settings, value: string | boolean): Promise<void> {
      state.settings = { ...state.settings, [key]: value }
      try {
        await page.set(key, value)
      } catch (error) {
        page.toast(`Could not save: ${messageOf(error)}`)
      }
    },

    async locate(): Promise<void> {
      page.toast('Asking kilo…')
      try {
        const { path } = await page.ask('kilo.locate', {}, { timeoutMs: SLOW_TIMEOUT_MS })
        page.toast(`Found ${path}`)
        await load()
      } catch (error) {
        page.toast(messageOf(error))
      }
    }
  }
}
