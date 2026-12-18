import type { EngineInterface, Register } from 'claude-code'

// The bar is drawn on the statusLine's row, which no mod element reaches.
// The statusLine's stdin already carries the rate-limit windows, so the mod
// only owns the toggle: it writes whether the bar is shown here, one file
// per session, and the statusLine script (statusline/statusline.mjs)
// draws the bar above the model and effort while it says `true`.
const BAR_DIR = 'claude-usage-bar'

async function isShown($: EngineInterface): Promise<boolean> {
  return (await $.store.get('isShown')) !== false
}

async function refresh($: EngineInterface) {
  const dir = `${((await $.env.get('TMPDIR')) ?? '/tmp').replace(/\/$/, '')}/${BAR_DIR}`
  await $.fs.write(`${dir}/${await $.session.id()}.json`, JSON.stringify(await isShown($)))
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'usage-bar',
      description: 'Toggle the /usage limits bar on the status line',
    })
    const result = await next(e)
    await refresh($)

    return result
  })

  // The toggle is kept across sessions, so a session follows one made in
  // another at its next turn.
  on('session.measure', async ($, e, next) => {
    const result = await next(e)
    await refresh($)

    return result
  })

  on('command.run', { command: 'usage-bar' }, async $ => {
    const shown = !(await isShown($))
    await $.store.set('isShown', shown)
    await refresh($)

    return { text: shown ? 'Usage bar shown.' : 'Usage bar hidden.' }
  })
}
