import type { CommandRunInput, On } from 'claude-code'
import { expect, test } from 'claude-code/testing'

const FILE = '/tmp/x/claude-usage-bar/s1.json'

// Stands in for the engine: the store, the session, and the files the mod
// writes. The store and the files are the maps it returns, so a test can
// change the store the way another session would.
const engine = (on: On) => {
  const store = new Map<string, unknown>()
  const files = new Map<string, string>()
  on('store.get', (_$, e) => ({ value: store.get(e.key) }))
  on('store.set', (_$, e) => {
    store.set(e.key, e.value)
    return { value: undefined }
  })
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('session.measure', (_$, e) => ({ changed: e.changed }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('env.get', () => ({ value: '/tmp/x/' }))
  on('session.id', () => ({ value: 's1' }))
  on('fs.write', (_$, e) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })

  return { store, files }
}

// The person typing /usage-bar.
const toggle: CommandRunInput = {
  command: 'usage-bar',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: true, columns: 120 },
}

test('shows the bar from the start of a session', async ($, on) => {
  const { files } = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect(files.get(FILE)).toBe('true')
})

test('/usage-bar hides the bar, then shows it again', async ($, on) => {
  const { files } = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect((await $.command.run(toggle)).text).toBe('Usage bar hidden.')
  expect(files.get(FILE)).toBe('false')
  expect((await $.command.run(toggle)).text).toBe('Usage bar shown.')
  expect(files.get(FILE)).toBe('true')
})

test('follows a toggle made in another session at the next measurement', async ($, on) => {
  const { store, files } = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })
  store.set('isShown', false)

  await $.session.measure({ context: { window: 200_000 }, rateLimits: [], changed: ['context'] })
  expect(files.get(FILE)).toBe('false')
})
