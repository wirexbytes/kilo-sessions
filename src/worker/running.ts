import { execFile } from 'node:child_process'
import type { DatabaseSync } from 'node:sqlite'
import { safeTime } from './store.ts'

const LIST_MS = 5_000
// After this long, Kilo was probably closed mid-answer.
const WORKING_MS = 10 * 60_000

export type Processes = () => Promise<string | null>

export const runningProcesses: Processes = () =>
  new Promise((resolve) => {
    const [file, args] =
      process.platform === 'win32'
        ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object CommandLine']]
        : ['ps', ['-axww', '-o', 'command=']]
    execFile(file as string, args as string[], { timeout: LIST_MS, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8', windowsHide: true }, (error, stdout) =>
      resolve(error ? null : stdout)
    )
  })

export function startedFor(id: string, processes: string): boolean {
  const names = new RegExp(`\\s(?:--session|-s)[= ]["']?${id.replace(/\W/g, '\\$&')}(?![A-Za-z0-9])`)
  return processes.split(/\r?\n/).some((line) => /kilo/i.test(line) && names.test(line) && !/\s--fork\b/.test(line))
}

export function isWorking(db: DatabaseSync, id: string, now: number): boolean {
  const last = db
    .prepare(
      `SELECT id, ${safeTime('time_updated')} AS at, json_extract(data, '$.role') AS role, json_extract(data, '$.time.completed') IS NOT NULL AS completed
       FROM message WHERE session_id = ? AND json_valid(data) ORDER BY time_created DESC, id DESC LIMIT 1`
    )
    .get(id)
  if (!last || (last.role === 'assistant' && last.completed)) {
    return false
  }
  const part = db.prepare(`SELECT max(${safeTime('time_updated')}) AS at FROM part WHERE message_id = ?`).get(String(last.id))
  return now - Math.max(Number(last.at), Number(part?.at ?? 0)) < WORKING_MS
}
