// Path comparison that behaves the same on macOS, Linux and Windows.
import { realpathSync } from 'node:fs'
import { posix, win32 } from 'node:path'

/** A path in the one form it is compared in: resolved, no trailing slash, no case on Windows. */
export function comparable(path: string, platform: string = process.platform): string {
  const windows = platform === 'win32'
  const normal = windows ? win32.normalize(path).replace(/\\/g, '/') : posix.normalize(path)
  const trimmed = normal.length > 1 ? normal.replace(/\/+$/, '') : normal
  return windows ? trimmed.toLowerCase() : trimmed
}

/** Whether `path` is `folder` or inside it; both already `comparable`. */
export function isWithin(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder.endsWith('/') ? folder : `${folder}/`)
}

/** A folder as written and with its symlinks resolved: Kilo may have stored either. */
export function spellings(path: string, platform: string = process.platform): string[] {
  const written = comparable(path, platform)
  try {
    return [...new Set([written, comparable(realpathSync.native(path), platform)])]
  } catch {
    return [written]
  }
}
