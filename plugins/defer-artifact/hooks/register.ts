import type { Register } from 'claude-code'

// The Artifact tool's description is the longest in the prompt, and most
// sessions never publish a page. Behind ToolSearch the prompt lists it by
// name alone, so it stays usable when asked for. A session without
// ToolSearch, such as one behind a gateway with tool search off, has no way
// to load a deferred tool, so there the engine's placement stands.
export const register: Register = on => {
  on('tool.describe', { tool: 'Artifact' }, async ($, e, next) => {
    const described = await next(e)
    const tools = await $.tool.list()
    return tools.some(tool => tool.name === 'ToolSearch') ? { ...described, isDeferred: true } : described
  })
}
