// Connects the controller to the page and to Orca.
import type { Scope, Settings } from '../protocol.ts'
import { createController, type SavedView, type Scroll } from './controller.ts'
import { filters, sessions } from './view.ts'

const SEARCH_DELAY_MS = 250
/** Long enough to read: some messages say what to do next. */
const toastMs = (text: string): number => Math.max(4_000, text.length * 70)
const VIEW_KEY = 'view'

const byId = (id: string): HTMLElement => document.getElementById(id) as HTMLElement

// --- drawing ---

/** Replaces a region, keeping keyboard focus where it was. */
function draw(id: string, html: string): void {
  const region = byId(id)
  const active = document.activeElement as HTMLElement | null
  const focused = active && region.contains(active) ? selectorOf(active) : null
  region.innerHTML = html
  if (focused) {
    region.querySelector<HTMLElement>(focused)?.focus({ preventScroll: true })
  }
}

function selectorOf(element: HTMLElement): string | null {
  const { act, id, value, filter } = element.dataset
  if (filter) {
    return `[data-filter="${filter}"]`
  }
  if (!act) {
    return null
  }
  const kind = element.className ? `.${element.className.split(' ')[0]}` : ''
  return `${kind}[data-act="${act}"]${id ? `[data-id="${CSS.escape(id)}"]` : ''}${value ? `[data-value="${value}"]` : ''}`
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
  drawList: (state, scroll) => drawList(sessions(state, Date.now()), scroll),
  toast
})

// --- what the person does ---

async function copyCommand(id: string): Promise<void> {
  const preview = panel.state.previews.get(id)
  if (preview && 'command' in preview) {
    toast((await copy(preview.command)) ? 'Command copied.' : 'Could not copy to the clipboard.')
  }
}

async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // The frame may not be allowed the clipboard API; the older way works from a click.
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
  locate: panel.locate
}

document.addEventListener('click', (event) => {
  const target = (event.target as Element).closest<HTMLElement>('[data-act]')
  if (target) {
    void ACTIONS[target.dataset.act ?? '']?.(target.dataset.id ?? '', target.dataset.value ?? '')
  }
})

document.addEventListener('change', (event) => {
  const control = event.target as HTMLSelectElement | HTMLInputElement
  const { filter, setting } = control.dataset
  if (setting) {
    void panel.setSetting(setting as keyof Settings, control instanceof HTMLInputElement && control.type === 'checkbox' ? control.checked : control.value)
  } else if (filter === 'agent' || filter === 'model') {
    void panel.setFilter(filter, control.value || null)
  } else if (filter === 'subagents') {
    void panel.setSubagents((control as HTMLInputElement).checked)
  } else if (filter === 'profile') {
    void panel.setProfile(control.value)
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

// --- start ---

async function start(): Promise<void> {
  document.documentElement.classList.toggle('windows', navigator.userAgent.includes('Windows'))
  const saved = await orca.storage.get(VIEW_KEY).catch(() => null)
  // Heard from before the first load, so no change of workspace falls between. It fires at once
  // with the current one, and again whenever that one's terminals change.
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
}

void start()
