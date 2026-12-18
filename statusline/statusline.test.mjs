import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

// Reset times print in the local zone; pin it so the tests mean the same
// everywhere.
process.env.TZ = 'Asia/Singapore'

const { breakdownOf, formatReset, formatTokens, isLimitsBarShown, limitsLineOf, lineOf, widths } = await import(
  './statusline.mjs'
)

const SESSION = { session_id: 's1', model: { display_name: 'Opus 5.5' }, effort: { level: 'high' } }

const USAGE = {
  segments: [
    { color: 'promptBorder', tokens: 20_000, isUsed: true },
    { color: 'claude', tokens: 100, isUsed: true },
    { color: 'purple_FOR_SUBAGENTS_ONLY', tokens: 60_000, isUsed: true },
    { color: 'promptBorder', tokens: 87_900, isUsed: false },
    { color: 'inactive', tokens: 32_000, isUsed: false },
  ],
  tokens: 80_100,
  window: 200_000,
}

// 2026-10-04 at 1:15pm in Singapore, and the windows' resets after it.
const NOW = Date.parse('2026-10-04T13:15:00+08:00')
const at = iso => Date.parse(iso) / 1000
const RATE_LIMITS = {
  five_hour: { used_percentage: 10, resets_at: at('2026-10-04T18:10:00+08:00') },
  seven_day: { used_percentage: 45, resets_at: at('2026-10-09T01:00:00+08:00') },
}

// The line's text and its colored runs, ANSI taken apart.
const textOf = line => line.replace(/\x1b\[[\d;]*m/g, '')
const runsOf = line => [...line.matchAll(/\x1b\[38;2;([\d;]+)m([^\x1b]*)/g)].map(([, rgb, text]) => ({ rgb, text }))

test('formats tokens the way /context does', () => {
  assert.deepEqual([910, 109_900, 500_000, 1_000_000].map(formatTokens), ['910', '109.9k', '500k', '1M'])
})

test('splits the cells by share and keeps a tiny used category visible', () => {
  const cells = widths(USAGE.segments, 50)
  assert.equal(cells.reduce((sum, n) => sum + n, 0), 50)
  assert.equal(cells[1], 1)
})

test('draws model, effort and a bar that fills the row to its margin', () => {
  const line = lineOf(SESSION, USAGE, 120)

  assert.match(textOf(line), /^Opus 5\.5 · high · ━+─+ 80\.1k \/ 200k$/)
  assert.equal(textOf(line).length, 116)
  assert.deepEqual(
    runsOf(line).filter(run => /^[━─]+$/.test(run.text)).map(run => run.rgb),
    ['136;136;136', '215;119;87', '130;125;189', '136;136;136', '153;153;153'],
  )
})

test('falls back to dim for a color key it does not know', () => {
  const line = lineOf(SESSION, { segments: [{ color: 'mystery', tokens: 1, isUsed: true }], tokens: 1, window: 2 }, 80)
  assert.equal(runsOf(line).find(run => run.text.startsWith('━'))?.rgb, '153;153;153')
})

test('shows model and effort alone without a breakdown or the room for one', () => {
  assert.equal(textOf(lineOf(SESSION, null, 120)), 'Opus 5.5 · high')
  assert.equal(textOf(lineOf(SESSION, USAGE, 42)), 'Opus 5.5 · high')
  assert.equal(textOf(lineOf({ ...SESSION, effort: undefined }, null, 120)), 'Opus 5.5')
})

test("reads the context-bar mod's file for the session, null when there is none", () => {
  const dir = mkdtempSync(join(tmpdir(), 'statusline-'))
  mkdirSync(join(dir, 'claude-context-bar'))
  writeFileSync(join(dir, 'claude-context-bar', 's1.json'), JSON.stringify(USAGE))

  assert.deepEqual(breakdownOf('s1', dir), USAGE)
  assert.equal(breakdownOf('s2', dir), null)
})

test('says when a window resets the way /usage does', () => {
  assert.equal(formatReset(at('2026-10-04T18:10:00+08:00'), NOW), '6:10pm')
  assert.equal(formatReset(at('2026-10-04T12:00:00+08:00'), NOW), '12pm')
  assert.equal(formatReset(at('2026-10-09T01:00:00+08:00'), NOW), 'Oct 9 at 1am')
  assert.equal(formatReset(at('2026-10-05T00:05:00+08:00'), NOW), 'Oct 5 at 12:05am')
})

test('draws both windows with their reset times, filling the row to its margin', () => {
  const line = limitsLineOf(RATE_LIMITS, 120, NOW)

  assert.match(textOf(line), /^Session ━+─+ 10% · resets 6:10pm · Week ━+─+ 45% · resets Oct 9 at 1am$/)
  assert.equal(textOf(line).length, 116)
  const bars = runsOf(line).filter(run => /^[━─]+$/.test(run.text))
  assert.deepEqual(
    bars.map(run => run.rgb),
    ['177;185;249', '153;153;153', '177;185;249', '153;153;153'],
  )
  assert.equal(bars[0].text.length + bars[1].text.length, bars[2].text.length + bars[3].text.length)
})

test('drops the reset times before the bars get too short, then the row', () => {
  assert.match(textOf(limitsLineOf(RATE_LIMITS, 60, NOW)), /^Session ━+─+ 10% · Week ━+─+ 45%$/)
  assert.equal(limitsLineOf(RATE_LIMITS, 40, NOW), null)
})

test('draws only the windows it has a reading for, and nothing without one', () => {
  assert.match(textOf(limitsLineOf({ five_hour: RATE_LIMITS.five_hour }, 80, NOW)), /^Session ━+─+ 10% · resets 6:10pm$/)
  assert.equal(limitsLineOf(undefined, 120, NOW), null)
  assert.equal(limitsLineOf({}, 120, NOW), null)
})

test('counts a window from zero once its reset has passed', () => {
  const line = limitsLineOf({ five_hour: { used_percentage: 80, resets_at: at('2026-10-04T13:00:00+08:00') } }, 80, NOW)
  assert.match(textOf(line), /^Session ─+ 0%$/)
})

test("reads the usage-bar mod's file for the session, hidden when there is none", () => {
  const dir = mkdtempSync(join(tmpdir(), 'statusline-'))
  mkdirSync(join(dir, 'claude-usage-bar'))
  writeFileSync(join(dir, 'claude-usage-bar', 'on.json'), 'true')
  writeFileSync(join(dir, 'claude-usage-bar', 'off.json'), 'false')

  assert.equal(isLimitsBarShown('on', dir), true)
  assert.equal(isLimitsBarShown('off', dir), false)
  assert.equal(isLimitsBarShown('none', dir), false)
})
