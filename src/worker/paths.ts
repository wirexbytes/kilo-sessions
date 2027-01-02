import { realpathSync } from 'node:fs'
import { posix, win32 } from 'node:path'

export function comparable(path: string, platform: string = process.platform): string {
  const windows = platform === 'win32'
  const normal = windows ? win32.normalize(path).replace(/\\/g, '/') : posix.normalize(path)
  const trimmed = normal.length > 1 ? normal.replace(/\/+$/, '') : normal
  return windows ? trimmed.toLowerCase() : trimmed
}

export function isWithin(path: string, folder: string): boolean {
  return path === folder || path.startsWith(folder.endsWith('/') ? folder : `${folder}/`)
}

// Kilo may have stored the symlink or its target.
export function spellings(path: string, platform: string = process.platform): string[] {
  const written = comparable(path, platform)
  try {
    return [...new Set([written, comparable(realpathSync.native(path), platform)])]
  } catch {
    return [written]
  }
}
