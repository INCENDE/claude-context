import type { CommandRunInput, ContextCategory, On, SessionUsage } from 'claude-code'
import { expect, mock, test } from 'claude-code/testing'

const row = (name: string, tokens: number, color: string, kind: ContextCategory['kind']): ContextCategory => ({
  name,
  tokens,
  color,
  kind,
  isDeferred: kind === 'deferred',
})

const CATEGORIES = [
  row('System prompt', 20_000, 'promptBorder', 'used'),
  row('Memory files', 100, 'claude', 'used'),
  row('Messages', 60_000, 'purple_FOR_SUBAGENTS_ONLY', 'used'),
  row('MCP tools', 50_000, 'inactive', 'deferred'),
  row('Autocompact buffer', 32_000, 'inactive', 'buffer'),
  row('Free space', 87_900, 'promptBorder', 'free'),
]

const usageOf = (categories: ContextCategory[]): SessionUsage => ({
  startedAt: 0,
  rateLimits: [],
  context: {
    window: 200_000,
    breakdown: {
      categories,
      totalTokens: 80_100,
      maxTokens: 200_000,
      rawMaxTokens: 200_000,
      autocompactSource: 'model-default',
      percentage: 40,
      gridRows: [],
      model: 'claude-opus-5-5',
      memoryFiles: [],
      mcpTools: [],
      agents: [],
      isAutoCompactEnabled: true,
      apiUsage: null,
    },
  },
})

const FILE = '/tmp/x/claude-context-bar/s1.json'

// Stands in for the engine: the store, the session and its context
// figures, and the files the mod writes, kept in the map it returns.
const engine = (on: On) => {
  const files = new Map<string, string>()
  mock.store(on)
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('command.register', (_$, e) => ({ value: { command: e.name } }))
  on('env.get', () => ({ value: '/tmp/x/' }))
  on('session.id', () => ({ value: 's1' }))
  on('session.usage', () => ({ value: usageOf(CATEGORIES) }))
  on('fs.write', (_$, e) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })

  return files
}

// The person typing /context-bar.
const toggle: CommandRunInput = {
  command: 'context-bar',
  args: '',
  origin: { kind: 'composer' },
  presentation: { isFullscreen: true, columns: 120 },
}

test('writes the breakdown for the status line, in /context order, deferred tools out', async ($, on) => {
  const files = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect(JSON.parse(files.get(FILE) ?? 'null')).toEqual({
    segments: [
      { color: 'promptBorder', tokens: 20_000, isUsed: true },
      { color: 'claude', tokens: 100, isUsed: true },
      { color: 'purple_FOR_SUBAGENTS_ONLY', tokens: 60_000, isUsed: true },
      { color: 'promptBorder', tokens: 87_900, isUsed: false },
      { color: 'inactive', tokens: 32_000, isUsed: false },
    ],
    tokens: 80_100,
    window: 200_000,
  })
})

test('/context-bar writes null to hide the bar and the breakdown to show it', async ($, on) => {
  const files = engine(on)
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  expect((await $.command.run(toggle)).text).toBe('Context bar hidden.')
  expect(files.get(FILE)).toBe('null')
  expect((await $.command.run(toggle)).text).toBe('Context bar shown.')
  expect(JSON.parse(files.get(FILE) ?? 'null')?.tokens).toBe(80_100)
})
