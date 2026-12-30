// Finds Kilo's databases. Each is a profile: Kilo keeps every session of one in a single SQLite
// file, `kilo.db` in its data folder, and KILO_DB points it at another.
import { readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import type { Profile } from '../protocol.ts'
import { spellings } from './paths.ts'
import { isKiloDatabase } from './store.ts'

export type Machine = { env: Record<string, string | undefined>; home: string }

export const thisMachine = (): Machine => ({ env: process.env, home: homedir() })

export type Found = { profiles: Profile[]; lookedIn: string[]; problems: string[] }

/** Kilo follows the XDG base folders on every platform, Windows included. */
function shareFolders({ env, home }: Machine): string[] {
  const standard = join(home, '.local', 'share')
  const xdg = env.XDG_DATA_HOME
  return xdg && isAbsolute(xdg) && xdg !== standard ? [xdg, standard] : [standard]
}

/** The database a plain `kilo` opens. */
export function standardDatabase({ home }: Machine): string {
  return join(home, '.local', 'share', 'kilo', 'kilo.db')
}

function list(folder: string): string[] {
  try {
    return readdirSync(folder)
  } catch {
    return []
  }
}

function kindOf(path: string): 'file' | 'folder' | null {
  try {
    return statSync(path).isDirectory() ? 'folder' : 'file'
  } catch {
    return null
  }
}

function expandHome(path: string, home: string): string {
  return path === '~' || /^~[\\/]/.test(path) ? join(home, path.slice(1)) : path
}

/** One setting line: a path, or `Name = path`. */
function parseLine(line: string): { label: string | null; path: string } {
  const named = /^([^=\\/]+?)\s*=\s*(.+)$/.exec(line)
  return named ? { label: named[1], path: named[2].trim() } : { label: null, path: line }
}

/** The database a path names: the file itself, or the one inside a Kilo data folder. */
function databaseAt(path: string): string | null {
  const kind = kindOf(path)
  if (kind !== 'folder') {
    return kind && path
  }
  return [join(path, 'kilo.db'), join(path, 'kilo', 'kilo.db')].find((file) => kindOf(file) === 'file') ?? null
}

export function findProfiles(configured: string, machine: Machine = thisMachine()): Found {
  const found: Found = { profiles: [], lookedIn: [], problems: [] }
  const seen = new Set<string>()
  // Terminals inherit Orca's variables, so with one of these set a plain `kilo` opens another.
  const redirected = Boolean(machine.env.KILO_DB || machine.env.XDG_DATA_HOME)
  const standard = redirected ? [] : spellings(standardDatabase(machine))

  const add = (path: string, label: string): boolean => {
    const known = spellings(path)
    if (known.some((spelling) => seen.has(spelling))) {
      return true
    }
    if (!isKiloDatabase(path)) {
      return false
    }
    known.forEach((spelling) => seen.add(spelling))
    const isDefault = known.some((spelling) => standard.includes(spelling))
    found.profiles.push({ id: path, label, path, isDefault })
    return true
  }

  // Named in settings first, so a name given there wins over the one found on disk.
  for (const line of configured.split(/\r?\n/).map((text) => text.trim()).filter(Boolean)) {
    const { label, path: written } = parseLine(line)
    const path = expandHome(written, machine.home)
    if (!isAbsolute(path)) {
      found.problems.push(`${written}: use a full path`)
      continue
    }
    const file = databaseAt(path)
    if (!file) {
      found.problems.push(`${written}: not found`)
    } else if (!add(file, label ?? labelOf(file))) {
      found.problems.push(`${written}: not a Kilo database`)
    }
  }

  const shares = shareFolders(machine)
  const chosen = machine.env.KILO_DB
  if (chosen && chosen !== ':memory:') {
    // Kilo reads a relative KILO_DB from its data folder.
    const path = isAbsolute(chosen) ? chosen : join(shares[0], 'kilo', chosen)
    found.lookedIn.push(path)
    if (kindOf(path) === 'file') {
      add(path, labelOf(path))
    }
  }
  for (const share of shares) {
    const main = join(share, 'kilo', 'kilo.db')
    found.lookedIn.push(main)
    if (kindOf(main) === 'file') {
      add(main, share === shares.at(-1) ? 'Default' : 'XDG data folder')
    }
    for (const name of list(join(share, 'kilo'))) {
      if (name.endsWith('.db') && name !== 'kilo.db') {
        add(join(share, 'kilo', name), basename(name, '.db'))
      }
    }
    for (const name of list(share)) {
      const file = join(share, name, 'kilo.db')
      if (/^kilo[-_.]/.test(name) && kindOf(file) === 'file') {
        add(file, name.slice(5) || name)
      }
    }
  }
  // The one Kilo itself would open comes first.
  const expected = found.lookedIn.map((path) => spellings(path).at(-1))
  const rank = ({ path }: Profile): number => {
    const at = expected.indexOf(spellings(path).at(-1))
    return at < 0 ? expected.length : at
  }
  found.profiles.sort((a, b) => rank(a) - rank(b))
  return found
}

function labelOf(path: string): string {
  const name = basename(path, '.db')
  if (name !== 'kilo') {
    return name
  }
  const folder = basename(dirname(path))
  return folder === 'kilo' ? basename(dirname(dirname(path))) : folder
}
