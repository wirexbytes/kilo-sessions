import { assert, test } from 'orca/testing'
import { comparable, isWithin } from './paths.ts'
import { quote, resumeCommand } from './resume.ts'

test('writes the command each shell reads', () => {
  const at = { kilo: 'kilo', folder: null, database: 'C:\\Kilo Data\\kilo.db' }
  assert.equal(resumeCommand('ses_a1', { ...at, shell: 'powershell' }), `$env:KILO_DB='C:\\Kilo Data\\kilo.db'; kilo --session ses_a1`)
  assert.equal(resumeCommand('ses_a1', { ...at, shell: 'cmd' }), `set "KILO_DB=C:\\Kilo Data\\kilo.db"&& kilo --session ses_a1`)
})

test('keeps paths from ending their quotes', () => {
  assert.equal(quote(`it's $(x)`, 'posix'), `'it'\\''s $(x)'`)
  assert.equal(quote(`it's`, 'powershell'), `'it''s'`)
  assert.equal(quote('C:\\', 'cmd'), '"C:\\\\"')
  assert.equal(quote('C:\\app', 'cmd'), '"C:\\app"')
  assert.throws(() => quote('a"&calc', 'cmd'))
  assert.throws(() => quote('a\nb', 'posix'))
})

test('compares Windows paths without case or slash direction', () => {
  assert.ok(isWithin(comparable('C:\\Code\\App\\src', 'win32'), comparable('c:/code/app/', 'win32')))
  assert.ok(!isWithin(comparable('/code/app-2', 'linux'), comparable('/code/app', 'linux')))
})
