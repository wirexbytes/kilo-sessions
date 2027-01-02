import type { Scope, Settings } from '../protocol.ts'
import { createController, type SavedView, type Scroll } from './controller.ts'
import { counted, filters, sessions } from './view.ts'

const SEARCH_DELAY_MS = 250
const toastMs = (text: string): number => Math.max(4_000, text.length * 70)
const WORKING_MS = 20_000
const VIEW_KEY = 'view'

const byId = (id: string): HTMLElement => document.getElementById(id) as HTMLElement

const drawn = new Map<string, string>()
let wanted: string[] = []

function draw(id: string, html: string): void {
  if (drawn.get(id) === html) {
    return
  }
  drawn.set(id, html)
  const region = byId(id)
  const active = document.activeElement as HTMLElement | null
  if (active && region.contains(active)) {
    wanted = selectorsOf(active)
  }
  const asked = region.querySelector('.question') !== null
  const scrolled = Array.from(region.querySelectorAll<HTMLElement>('[data-key]')).map((area) => [area.dataset.key, area.scrollTop] as const)
  region.innerHTML = html
  for (const [key, top] of scrolled) {
    const area = region.querySelector(`[data-key="${CSS.escape(key ?? '')}"]`)
    if (area) {
      area.scrollTop = top
    }
  }
  // Leave focus alone if the user moved on, e.g. to the terminal Resume opened.
  if (!document.hasFocus() || document.activeElement !== document.body) {
    return
  }
  const answer = asked ? null : region.querySelector<HTMLElement>('.question [data-act="cancel"]')
  if (answer) {
    answer.focus()
  } else {
    const target = wanted.map((selector) => region.querySelector<HTMLElement>(selector)).find(Boolean)
    target?.focus({ preventScroll: true })
  }
}

document.addEventListener('focusin', () => (wanted = []))
document.addEventListener('pointerdown', () => (wanted = []))
window.addEventListener('blur', () => (wanted = []))

function selectorsOf(element: HTMLElement): string[] {
  const data = Object.entries(element.dataset).map(([name, value]) => `[data-${name}="${CSS.escape(value ?? '')}"]`)
  const kind = element instanceof HTMLButtonElement && element.className ? `.${element.classList[0]}` : ''
  const session = element.closest('.session')?.querySelector<HTMLElement>('.row')?.dataset.id
  return [
    data.length > 0 ? kind + data.join('') : '',
    session ? `[data-act="menu"][data-id="${CSS.escape(session)}"]` : '',
    '.summary-button'
  ].filter(Boolean)
}

function drawList(html: string, scroll: Scroll): void {
  const turns = (): Element | null => byId('list').querySelector('.turns')
  const { scrollTop = 0, scrollHeight = 0 } = turns() ?? {}
  draw('list', html)
  const shown = turns()
  if (shown) {
    shown.scrollTop =
      scroll === 'newest' ? shown.scrollHeight : scroll === 'earlier' ? scrollTop + shown.scrollHeight - scrollHeight : scrollTop
  }
}

const menuItems = (): HTMLElement[] => Array.from(document.querySelectorAll<HTMLElement>('.menu .item'))

function placeMenu(): void {
  const menu = document.querySelector('.menu')
  const row = menu?.parentElement?.querySelector('.row')
  if (menu && row) {
    const { height } = menu.getBoundingClientRect()
    const { top, bottom } = row.getBoundingClientRect()
    menu.classList.toggle('up', bottom + height > window.innerHeight && top - height > document.querySelector('header')!.offsetHeight)
  }
}

let toastTimer = 0
function toast(text: string): void {
  byId('toast').textContent = text
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => (byId('toast').textContent = ''), toastMs(text))
}

const panel = createController({
  ask: (name, input, options) => orca.plugin.request(name, input, options),
  save: (view) => void orca.storage.set(VIEW_KEY, view),
  set: (key, value) => orca.settings.set(key, value),
  busy: (busy) => (byId('busy').hidden = !busy),
  drawFilters: (state) => draw('filters', filters(state)),
  drawList: (state, scroll) => {
    byId('count').textContent = counted(state)
    drawList(sessions(state, Date.now()), scroll)
    placeMenu()
  },
  toast
})

async function copyCommand(id: string): Promise<void> {
  await panel.menu(null)
  try {
    await copied('Command', await panel.commandOf(id))
  } catch (error) {
    toast(`Could not copy: ${error instanceof Error ? error.message : String(error)}`)
  }
}

async function copied(what: string, text: string | null): Promise<void> {
  toast(text !== null && (await copy(text)) ? `${what} copied.` : 'Could not copy to the clipboard.')
}

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // The clipboard API can be blocked in the panel frame.
    const area = document.createElement('textarea')
    area.value = text
    area.className = 'offscreen'
    document.body.append(area)
    area.select()
    const copied = document.execCommand('copy')
    area.remove()
    return copied
  }
}

const ACTIONS: Record<string, (id: string, value: string) => Promise<void>> = {
  refresh: panel.refresh,
  scope: (_, value) => panel.setScope(value as Scope),
  clear: panel.clearFilters,
  more: panel.more,
  toggle: panel.toggle,
  earlier: panel.earlier,
  resume: panel.resume,
  chat: panel.chat,
  confirm: panel.confirm,
  cancel: panel.cancel,
  settings: async () => {
    panel.showSettings(!panel.state.configuring)
    document.querySelector('header [data-act="settings"]')?.setAttribute('aria-pressed', String(panel.state.configuring))
  },
  copy: copyCommand,
  'copy-id': async (id) => {
    await panel.menu(null)
    await copied('Session ID', id)
  },
  'copy-first': async (id) => {
    const preview = panel.state.previews.get(id)
    await copied('First prompt', preview && 'first' in preview ? (preview.first?.text ?? null) : null)
  },
  menu: async (id) => {
    await panel.menu(id)
    menuItems()[0]?.focus()
  },
  handoff: panel.handOff,
  show: panel.show,
  delete: panel.remove,
  locate: panel.locate
}

document.addEventListener('click', (event) => {
  const target = (event.target as Element).closest<HTMLElement>('[data-act]')
  if (!(event.target as Element).closest('.menu, [data-act="menu"]')) {
    void panel.menu(null)
  }
  if (target) {
    void ACTIONS[target.dataset.act ?? '']?.(target.dataset.id ?? '', target.dataset.value ?? '')
  }
})

document.addEventListener('change', (event) => {
  const control = event.target as HTMLSelectElement | HTMLInputElement
  const { filter, setting, pick } = control.dataset
  if (pick === 'agent') {
    panel.pickAgent(control.value)
  } else if (setting) {
    void panel.setSetting(setting as keyof Settings, control instanceof HTMLInputElement && control.type === 'checkbox' ? control.checked : control.value)
  } else if (filter === 'agent' || filter === 'model') {
    void panel.setFilter(filter, control.value || null)
  } else if (filter === 'subagents') {
    void panel.setSubagents((control as HTMLInputElement).checked)
  } else if (filter === 'profile') {
    void panel.setProfile(control.value)
  }
})

document.addEventListener('contextmenu', (event) => {
  const row = (event.target as Element).closest<HTMLElement>('.row')
  if (row?.dataset.id && !panel.state.resuming) {
    event.preventDefault()
    if (panel.state.menu !== row.dataset.id) {
      void ACTIONS.menu(row.dataset.id, '')
    }
  }
})

document.addEventListener('keydown', (event) => {
  const id = panel.state.menu
  if (!id) {
    return
  }
  const items = menuItems()
  const at = items.indexOf(document.activeElement as HTMLElement)
  const to = { ArrowDown: at + 1, ArrowUp: at < 0 ? -1 : at - 1, Home: 0, End: -1 }[event.key]
  if (to !== undefined) {
    event.preventDefault()
    items.at(to % items.length)?.focus()
  } else if (event.key === 'Escape' || event.key === 'Tab') {
    event.preventDefault()
    void panel.menu(null)
    document.querySelector<HTMLElement>(`[data-act="menu"][data-id="${CSS.escape(id)}"]`)?.focus()
  }
})

let searchTimer = 0
byId('search').addEventListener('input', (event) => {
  const { value } = event.target as HTMLInputElement
  clearTimeout(searchTimer)
  searchTimer = window.setTimeout(() => {
    if (panel.state.configuring) {
      void ACTIONS.settings('', '')
    }
    void panel.search(value)
  }, SEARCH_DELAY_MS)
})

async function start(): Promise<void> {
  document.documentElement.classList.toggle('windows', navigator.userAgent.includes('Windows'))
  const saved = await orca.storage.get(VIEW_KEY).catch(() => null)
  // Fires immediately, and again when only the terminals change.
  let focused: string | undefined | null = null
  orca.on('workspace.changed', ({ context }) => {
    const before = focused
    focused = context?.workspaceId
    if (before !== null && before !== focused) {
      void panel.refresh()
    }
  })
  const readSettings = async (): Promise<void> => {
    const keys = Object.keys(panel.state.settings) as (keyof Settings)[]
    const values = await Promise.all(keys.map((key) => orca.settings.get(key)))
    panel.useSettings(Object.fromEntries(keys.flatMap((key, at) => (typeof values[at] === typeof panel.state.settings[key] ? [[key, values[at]]] : []))))
  }
  await readSettings()
  orca.settings.onDidChange(() => void readSettings().then(panel.refresh))
  await panel.start((saved ?? {}) as SavedView)
  setInterval(() => {
    // Don't close an open dropdown or clear a selection.
    const selecting = document.activeElement instanceof HTMLSelectElement || !getSelection()?.isCollapsed
    const { list, menu, asking, resuming, search, configuring } = panel.state
    const busy = menu || asking || resuming || search || configuring
    if (!document.hidden && !selecting && !busy && list?.sessions.some((session) => session.working)) {
      void panel.load()
    }
  }, WORKING_MS)
}

void start()
