// What the panel does, apart from the page: its state, what it asks the worker, and in what order
// answers may arrive. main.ts connects it to the page.
import type { PluginRequestInput, PluginRequestOutput, PluginRequests } from 'orca'
import type { Scope, Settings } from '../protocol.ts'
import type { Question, State } from './view.ts'

export const PAGE = 100
const SEARCH_TIMEOUT_MS = 40_000
const CHAT_TIMEOUT_MS = 70_000

export type SavedView = { scope?: Scope; profile?: string | null; subagents?: boolean }

/** Where the open conversation scrolls: to its newest message, or to stay put as older ones load. */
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
    resuming: null,
    asking: null,
    settings: { databasePaths: '', kiloCommand: 'kilo', copyChats: false, windowsShell: 'powershell' },
    configuring: false
  }
  let running: AbortController | null = null

  async function load(): Promise<void> {
    running?.abort()
    const mine = new AbortController()
    running = mine
    page.busy(true)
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
      state.list = list
      state.profile = list.profile
      state.error = null
    } catch (error) {
      if (running !== mine) {
        return
      }
      state.error = messageOf(error)
    }
    page.busy(false)
    // A redraw would take away what is being typed; closing the settings draws the new list.
    if (state.configuring) {
      return
    }
    page.drawFilters(state)
    page.drawList(state, 'stay')
    const { expanded } = state
    if (expanded && !state.previews.has(expanded) && state.list?.sessions.some((session) => session.id === expanded)) {
      await loadPreview(expanded)
    }
  }

  /** Reads the end of a conversation, or the turns before the ones already shown. */
  async function loadPreview(id: string, earlier = false): Promise<void> {
    const { previews, profile } = state
    const known = previews.get(id)
    const shown = known && 'turns' in known ? known : null
    if (!profile || (earlier && !shown?.earlier)) {
      return
    }
    try {
      const preview = await page.ask('sessions.preview', { profile, id, before: earlier && shown ? shown.earlier : null })
      // A second press while the first was read would add the same turns twice.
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
      page.drawList(state, earlier ? 'earlier' : 'newest')
    }
  }

  /** Without `confirmed`, a chat first shows what it will send, and a session in use is not opened. */
  async function open(id: string, where: 'terminal' | 'chat', confirmed: Question | null = null): Promise<void> {
    if (!state.profile || state.resuming) {
      return
    }
    state.resuming = id
    state.asking = null
    page.drawList(state, 'stay')
    try {
      if (where === 'chat' && confirmed?.about !== 'chat') {
        state.asking = { id, about: 'chat', ...(await page.ask('sessions.handoff', { profile: state.profile, id })) }
      } else if (confirmed?.about === 'chat') {
        const { workspace, chat } = await page.ask('sessions.chat', { profile: state.profile, id, prompt: confirmed.prompt }, { timeoutMs: CHAT_TIMEOUT_MS })
        page.toast(chat ? `Started a new chat in ${workspace}.` : `Orca could not open a chat, so the new session started in a terminal in ${workspace}.`)
      } else {
        const answer = await page.ask('sessions.resume', { profile: state.profile, id, anyway: confirmed !== null }, { timeoutMs: CHAT_TIMEOUT_MS })
        if ('inUse' in answer) {
          state.asking = { id, about: answer.inUse }
        } else {
          page.toast(answer.copied ? `This session belongs to an Orca chat, so a copy with its full history opened in ${answer.workspace}.` : `Resumed in ${answer.workspace}.`)
        }
      }
    } catch (error) {
      page.toast(`Could not ${where === 'chat' ? 'start the chat' : 'resume'}: ${messageOf(error)}`)
    }
    state.resuming = null
    page.drawList(state, 'stay')
  }

  /** Previews name the workspace they resume in, so they go when the workspace does. */
  function forgetPreviews(): void {
    state.previews = new Map()
    state.asking = null
  }

  /** A changed filter starts again at the newest sessions. */
  function changed(): Promise<void> {
    state.limit = PAGE
    state.expanded = null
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
      forgetPreviews()
      return changed()
    },

    search(text: string): Promise<void> {
      state.search = text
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
      page.drawList(state, 'newest')
      if (state.expanded && !state.previews.has(id)) {
        await loadPreview(id)
      }
    },

    earlier: (id: string): Promise<void> => loadPreview(id, true),

    resume: (id: string): Promise<void> => open(id, 'terminal'),
    chat: (id: string): Promise<void> => open(id, 'chat'),

    async confirm(): Promise<void> {
      const { asking } = state
      if (asking) {
        await open(asking.id, asking.about === 'chat' ? 'chat' : 'terminal', asking)
      }
    },

    async cancel(): Promise<void> {
      state.asking = null
      page.drawList(state, 'stay')
    },

    useSettings(settings: Partial<Settings>): void {
      state.settings = { ...state.settings, ...settings }
    },

    showSettings(shown: boolean): void {
      state.configuring = shown
      page.drawFilters(state)
      page.drawList(state, 'stay')
      if (!shown && state.expanded && !state.previews.has(state.expanded)) {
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
        const { path } = await page.ask('kilo.locate', {})
        page.toast(`Found ${path}`)
        await load()
      } catch (error) {
        page.toast(messageOf(error))
      }
    }
  }
}
