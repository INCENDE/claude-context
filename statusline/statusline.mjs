// Claude Code's status line, the rows between the prompt and the mode badge:
// the /usage limits bar, then the model, its effort level, and the context
// bar.
//
// Claude Code pipes the session as JSON on stdin; the model, effort and
// rate-limit windows come from there, live. The bar's /context breakdown has
// no field there, so the context-bar mod (plugins/context-bar) writes it to a
// file per session, and the statusLine's `refreshInterval` picks up each
// rewrite. The usage-bar mod (plugins/usage-bar) writes only whether its bar
// is shown, the same way.
import { readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

// The row's indent; the bar keeps the same margin at its end.
const INDENT = 2

const SEPARATOR = ' · '

// Narrower than this, the bar says too little to be worth its row.
const MIN_BAR_COLUMNS = 10

// The rate-limit windows the limits bar draws, in order, named as /usage
// names them, shortened.
const WINDOWS = [
  ['five_hour', 'Session'],
  ['seven_day', 'Week'],
]

// Box-drawing lines, a thin stroke through the middle of the row: a heavy
// line for used tokens, a light one for the free space and the compaction
// buffer.
const USED = '━'
const UNUSED = '─'

// The status line prints ANSI, not theme keys, so the dark theme's values
// for the keys /context colors its categories with, as Claude Code draws
// them. `inactive` is also the grey it draws dim text in.
const DIM = '153;153;153'
const RGB = {
  promptBorder: '136;136;136',
  inactive: DIM,
  claude: '215;119;87',
  warning: '255;193;7',
  permission: '177;185;249',
  purple_FOR_SUBAGENTS_ONLY: '130;125;189',
  cyan_FOR_SUBAGENTS_ONLY: '8;145;178',
  green_FOR_SUBAGENTS_ONLY: '22;163;74',
}

// The color /usage fills its limit bars with.
const LIMIT = RGB.permission

const paint = (rgb, text) => `\x1b[38;2;${rgb}m${text}\x1b[39m`

// Token counts the way /context prints them: 910, 109.9k, 500k, 1M.
export function formatTokens(tokens) {
  const [value, unit] = tokens >= 1_000_000 ? [tokens / 1_000_000, 'M'] : [tokens / 1000, 'k']
  return tokens < 1000 ? String(Math.round(tokens)) : `${Number(value.toFixed(1))}${unit}`
}

// Splits `columns` cells across the segments by largest remainder, then
// makes sure every non-empty used category shows at least one cell, taking
// it from the widest segment, so a small category never vanishes.
export function widths(rows, columns) {
  const total = rows.reduce((sum, row) => sum + row.tokens, 0)
  if (total <= 0 || columns <= 0) {
    return rows.map(() => 0)
  }

  const exact = rows.map(row => (row.tokens / total) * columns)
  const cells = exact.map(Math.floor)
  let left = columns - cells.reduce((sum, n) => sum + n, 0)
  const byRemainder = exact
    .map((value, i) => ({ i, rest: value - Math.floor(value) }))
    .sort((a, b) => b.rest - a.rest)
  for (const { i } of byRemainder) {
    if (left === 0) break
    cells[i] += 1
    left -= 1
  }

  rows.forEach((row, i) => {
    if (!row.isUsed || row.tokens === 0 || cells[i] !== 0) return
    const widest = cells.indexOf(Math.max(...cells))
    if (cells[widest] > 1) {
      cells[widest] -= 1
      cells[i] = 1
    }
  })

  return cells
}

// `Opus 5.5 · high · ━━━─── 41.2k / 500k`, the bar filling the row
// to its margin; without a breakdown, or with no room for it, the model and
// effort alone.
export function lineOf(session, usage, columns) {
  const level = session.effort?.level
  const head = level ? `${session.model.display_name}${paint(DIM, SEPARATOR)}${level}` : session.model.display_name
  const headColumns = session.model.display_name.length + (level ? SEPARATOR.length + level.length : 0)
  if (!usage || usage.segments.length === 0) {
    return head
  }

  const total = ` ${formatTokens(usage.tokens)} / ${formatTokens(usage.window)}`
  const room = columns - 2 * INDENT - headColumns - SEPARATOR.length - total.length
  if (room < MIN_BAR_COLUMNS) {
    return head
  }
  const cells = widths(usage.segments, room)
  const bar = usage.segments.map((row, i) => paint(RGB[row.color] ?? DIM, (row.isUsed ? USED : UNUSED).repeat(cells[i])))

  return `${head}${paint(DIM, SEPARATOR)}${bar.join('')}${paint(DIM, total)}`
}

// When a window resets, the way /usage says it: `6:10pm` today,
// `Oct 9 at 1am` on another day, in the local time zone.
export function formatReset(resetsAt, now) {
  const date = new Date(resetsAt * 1000)
  const hours = date.getHours() % 12 || 12
  const minutes = date.getMinutes() ? `:${String(date.getMinutes()).padStart(2, '0')}` : ''
  const time = `${hours}${minutes}${date.getHours() < 12 ? 'am' : 'pm'}`
  if (date.toDateString() === new Date(now).toDateString()) {
    return time
  }
  const month = date.toLocaleString('en-US', { month: 'short' })

  return `${month} ${date.getDate()} at ${time}`
}

// `Session ━━━━──── 10% · resets 6:10pm · Week ━━━━━━── 45% · resets Oct 9
// at 1am`, the bars sharing what the text leaves of the row; without the
// reset times when that is too little, and null without a reading or the
// room for one. A window whose reset has passed counts from zero again.
export function limitsLineOf(rateLimits, columns, now) {
  const windows = WINDOWS.filter(([key]) => rateLimits?.[key]).map(([key, name]) => {
    const { used_percentage: used, resets_at: resetsAt } = rateLimits[key]
    const isStale = resetsAt * 1000 <= now
    const percent = isStale ? 0 : Math.min(100, Math.max(0, used))
    return { name, percent, reset: isStale ? null : `resets ${formatReset(resetsAt, now)}` }
  })
  if (windows.length === 0) {
    return null
  }

  for (const hasResets of [true, false]) {
    const tails = windows.map(w => ({
      percent: ` ${Math.round(w.percent)}%`,
      reset: hasResets && w.reset ? `${SEPARATOR}${w.reset}` : '',
    }))
    const text = windows.reduce((sum, w, i) => sum + w.name.length + 1 + tails[i].percent.length + tails[i].reset.length, 0)
    const room = columns - 2 * INDENT - text - SEPARATOR.length * (windows.length - 1)
    // Each window's bar an even share of the room.
    const cells = widths(windows.map(() => ({ tokens: 1 })), room)
    if (cells.some(n => n < MIN_BAR_COLUMNS)) {
      continue
    }

    const groups = windows.map((w, i) => {
      const used = Math.round((w.percent / 100) * cells[i])
      const bar = `${paint(LIMIT, USED.repeat(used))}${paint(DIM, UNUSED.repeat(cells[i] - used))}`
      return `${w.name} ${bar}${tails[i].percent}${tails[i].reset && paint(DIM, tails[i].reset)}`
    })

    return groups.join(paint(DIM, SEPARATOR))
  }

  return null
}

// What the context-bar mod last wrote for the session, or null when it has
// written nothing yet (or the person hid the bar).
export function breakdownOf(sessionId, tmpdir = process.env.TMPDIR ?? '/tmp') {
  try {
    return JSON.parse(readFileSync(join(tmpdir, 'claude-context-bar', `${sessionId}.json`), 'utf8'))
  } catch {
    return null
  }
}

// Whether the usage-bar mod has the limits bar shown for the session; hidden
// until the mod says otherwise.
export function isLimitsBarShown(sessionId, tmpdir = process.env.TMPDIR ?? '/tmp') {
  try {
    return JSON.parse(readFileSync(join(tmpdir, 'claude-usage-bar', `${sessionId}.json`), 'utf8')) === true
  } catch {
    return false
  }
}

// The status line's rows for one refresh: the limits bar while the usage-bar
// mod has it shown, then the model, effort and context bar.
export function render(session, columns, now = Date.now()) {
  const limits = isLimitsBarShown(session.session_id) ? limitsLineOf(session.rate_limits, columns, now) : null
  const line = lineOf(session, breakdownOf(session.session_id), columns)
  return limits ? `${limits}\n${line}` : line
}

// Run as the status line, not imported. Node resolves the main module's
// symlinks, so the check holds when the script is run through one.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.stdout.write(render(JSON.parse(readFileSync(0, 'utf8')), Number(process.env.COLUMNS) || 80))
}
