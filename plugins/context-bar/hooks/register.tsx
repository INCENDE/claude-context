import type { EngineInterface, Register, Timer } from 'claude-code'

import type { Usage } from '../types'

// The bar is drawn on the statusLine's row, which no mod element reaches:
// the mod writes the /context breakdown here, one file per session, and
// the statusLine script (statusline/statusline.mjs) draws it beside the
// model and effort. `null` while the person has the bar hidden.
const BAR_DIR = 'claude-context-bar'

// Rows land in bursts (a response block, then each tool result), so one
// recount after the burst settles is enough.
const REFRESH_DELAY_MS = 500

// Left to right as /context's grid fills: what is in use, the free space,
// then the compaction buffer at the far end.
const ORDER: Record<string, number> = { used: 0, free: 1, buffer: 2 }

let pending: Timer | undefined

async function isShown($: EngineInterface): Promise<boolean> {
  return (await $.store.get('isShown')) !== false
}

async function refresh($: EngineInterface) {
  let snapshot: Usage | null = null
  if (await isShown($)) {
    const breakdown = (await $.session.usage({ breakdown: 'summary' })).context.breakdown
    snapshot = breakdown
      ? {
          segments: breakdown.categories
            .filter(row => row.kind !== 'deferred')
            .sort((a, b) => (ORDER[a.kind] ?? 0) - (ORDER[b.kind] ?? 0))
            .map(row => ({ color: row.color, tokens: row.tokens, isUsed: row.kind === 'used' })),
          tokens: breakdown.totalTokens,
          window: breakdown.rawMaxTokens,
        }
      : null
  }
  const dir = `${((await $.env.get('TMPDIR')) ?? '/tmp').replace(/\/$/, '')}/${BAR_DIR}`
  await $.fs.write(`${dir}/${await $.session.id()}.json`, JSON.stringify(snapshot))
}

function scheduleRefresh($: EngineInterface) {
  pending?.cancel()
  pending = $.clock.after(REFRESH_DELAY_MS, () => void refresh($))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'context-bar',
      description: 'Toggle the stacked context-window bar on the status line',
    })
    const result = await next(e)
    await refresh($)

    return result
  })

  // Only the doors cc-plugin-sec-default never sends past user plugins, where an
  // organization manages Claude Code: a hook on the others is skipped, and the
  // engine tells the person so each session.
  on('session.append', { door: ['prompt', 'command', 'response', 'tool-result', 'delivery', 'notice'] }, async ($, e, next) => {
    const result = await next(e)
    scheduleRefresh($)

    return result
  })

  on('command.run', { command: 'context-bar' }, async $ => {
    const shown = !(await isShown($))
    await $.store.set('isShown', shown)
    await refresh($)

    return { text: shown ? 'Context bar shown.' : 'Context bar hidden.' }
  })
}
