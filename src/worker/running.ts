// Tells whether a session is open somewhere already. Two Kilos in one session would each write to
// it without knowing of the other.
import { execFile } from 'node:child_process'
import type { DatabaseSync } from 'node:sqlite'

const LIST_MS = 5_000
/** An answer that has not finished by now most likely never will: its Kilo was closed. */
const WORKING_MS = 10 * 60_000

/** The command lines of this machine's processes, one per line; empty when they cannot be read. */
export type Processes = () => Promise<string>

export const runningProcesses: Processes = () =>
  new Promise((resolve) => {
    const [file, args] =
      process.platform === 'win32'
        ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | ForEach-Object CommandLine']]
        : ['ps', ['-axww', '-o', 'command=']]
    execFile(file as string, args as string[], { timeout: LIST_MS, maxBuffer: 64 * 1024 * 1024, encoding: 'utf8', windowsHide: true }, (error, stdout) =>
      resolve(error ? '' : stdout)
    )
  })

/** Whether a Kilo was started for the session. One that opened it from its own menu does not show. */
export function startedFor(id: string, processes: string): boolean {
  const names = new RegExp(`\\s(?:--session|-s)[= ]["']?${id}(?![A-Za-z0-9])`)
  return processes.split(/\r?\n/).some((line) => /kilo/i.test(line) && names.test(line) && !/\s--fork\b/.test(line))
}

/** Whether the last message is still being answered. */
export function isWorking(db: DatabaseSync, id: string, now: number): boolean {
  const last = db
    .prepare(
      `SELECT id, time_updated, json_extract(data, '$.role') AS role, json_extract(data, '$.time.completed') AS completed
       FROM message WHERE session_id = ? AND json_valid(data) ORDER BY time_created DESC, id DESC LIMIT 1`
    )
    .get(id)
  if (!last || (last.role === 'assistant' && last.completed !== null)) {
    return false
  }
  const part = db.prepare('SELECT max(time_updated) AS at FROM part WHERE message_id = ?').get(String(last.id))
  return now - Math.max(Number(last.time_updated), Number(part?.at ?? 0)) < WORKING_MS
}
