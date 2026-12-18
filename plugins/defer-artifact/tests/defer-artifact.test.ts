import type { On, ToolInfo } from 'claude-code'
import { expect, test } from 'claude-code/testing'

const engine = { plugin: 'engine', tier: 'core' } as const

// Stands in for the engine: every built-in tool is listed in the prompt.
const listed = (on: On) => on('tool.describe', (_$, e) => ({ description: e.description }))

// Stands in for the session's tool list, with or without ToolSearch.
const tools = (on: On, names: string[]) =>
  on('tool.list', () => ({
    value: names.map((name): ToolInfo => ({ name, description: name, mcp: false })),
  }))

test('moves the Artifact tool behind ToolSearch', async ($, on) => {
  listed(on)
  tools(on, ['Bash', 'ToolSearch', 'Artifact'])
  const result = await $.tool.describe({ tool: 'Artifact', description: 'Publish a page', provider: engine })

  expect(result).toEqual({ description: 'Publish a page', isDeferred: true })
})

test('keeps the Artifact tool listed when the session has no ToolSearch', async ($, on) => {
  listed(on)
  tools(on, ['Bash', 'Artifact'])
  const result = await $.tool.describe({ tool: 'Artifact', description: 'Publish a page', provider: engine })

  expect(result).toEqual({ description: 'Publish a page' })
})

test('leaves every other tool where the engine put it', async ($, on) => {
  listed(on)
  tools(on, ['Bash', 'ToolSearch', 'Artifact'])
  const result = await $.tool.describe({ tool: 'Bash', description: 'Run a command', provider: engine })

  expect(result).toEqual({ description: 'Run a command' })
})
