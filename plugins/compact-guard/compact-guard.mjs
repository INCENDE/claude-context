// Claude Code's PreCompact hook for auto-compaction (hooks/hooks.json). It skips
// an auto-compaction while the current turn is in the middle of a big read,
// so a session compacts early in general but a turn that needs the room keeps
// it.
//
// The rule: block while the turn, counted from the user's prompt or from the
// last compaction inside it, has added more than 100k tokens and the context
// is under 367k; otherwise allow. With `autoCompactWindow` at 200000 Claude
// Code offers to compact at about 168k, and 367k is where a 400k window would
// compact. In the author's transcripts the median turn grows 6k, the 90th
// percentile 70k, 4.1% of turns more than 138k and 1.4% more than 200k, so
// 100k leaves nearly every turn compacting at 168k. COMPACT_GUARD_TURN_TOKENS
// and COMPACT_GUARD_CAP_TOKENS override the two, so a test session can force
// them low.
//
// A block (exit 2) skips that compaction and the session goes on uncompacted.
// Claude Code asks the hook again before each later request, so the session
// compacts on the first request of the next turn, or once the context reaches
// the cap. Blocking the compaction Claude Code runs after a "prompt is too
// long" error would end the turn instead, and the hook input cannot tell that
// one apart. It only happens near the model's 1M window, far past the cap,
// where this hook always allows. An idle (precomputed) compaction is not told
// apart either: with a window under the billing boundary Claude Code compacts
// without one, and none showed in testing. If `Precomputed compact blocked by
// PreCompact hook` ever shows in a debug log, the rule needs revisiting.
//
// A subagent's call is always allowed, since its `transcript_path` is the
// parent's transcript and says nothing about the subagent's own context.
// Anything unreadable allows too: a guard that fails must not block.
import { readFileSync, realpathSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const DEFAULT_TURN_TOKENS = 100_000
const DEFAULT_CAP_TOKENS = 367_000

// What a result not yet in any usage costs. Measured on the author's
// transcripts (404 sessions, 2026-10-27 to 2026-12-10) at gaps where one user
// row sits between two responses, as the second's usage total minus the
// first's total and output: 380 text results of 5000+ characters ran a median
// 2.54 characters to a token, and 106 results holding one image cost at most
// 3181 tokens beyond their text (median 1735), whatever the base64 length. A
// document's cost grows with its pages, so it keeps a rough four characters of
// its JSON to a token, which overcounts the one PDF seen (6608 tokens) and so
// errs towards blocking, never past the cap.
const TEXT_CHARS_PER_TOKEN = 2.54
const IMAGE_TOKENS = 3181
const DOCUMENT_JSON_CHARS_PER_TOKEN = 4

// How long to wait for the transcript to hold the results of the last
// response's tool calls, and how often to look. The results land 20-30 ms
// after the hook starts.
const DEFAULT_SETTLE_CEILING_MS = 1000
const SETTLE_POLL_MS = 10

// Why the hook blocks this compaction, or null to let it run. `input` is the
// PreCompact hook input, `env` holds the threshold overrides, and
// `settleCeilingMs` caps the wait for the transcript.
export async function blockReason(input, env, settleCeilingMs = DEFAULT_SETTLE_CEILING_MS) {
  if (input.trigger !== 'auto') return null
  if (input.agent_id) return null
  const rows = await settledTranscriptRows(input.transcript_path, settleCeilingMs)
  if (!rows) return null
  const turn = turnTokensOf(rows, input.prompt_id)
  if (!turn) return null
  const turnLimit = positiveIntegerOr(env.COMPACT_GUARD_TURN_TOKENS, DEFAULT_TURN_TOKENS)
  const cap = positiveIntegerOr(env.COMPACT_GUARD_CAP_TOKENS, DEFAULT_CAP_TOKENS)
  const growth = turn.current - turn.start
  if (growth > turnLimit && turn.current < cap) {
    return `compact-guard: this turn has added ${growth} tokens (limit ${turnLimit}) and the context is ${turn.current}, under the cap of ${cap}, so auto-compaction waits`
  }
  return null
}

// The transcript's rows once it holds the results of every tool call in the
// last response, or as they are when the ceiling passes. Claude Code starts
// the hook before it writes the tool results that took the context over the
// threshold, so a first read would decide one result late. Past the ceiling
// the guard decides on what is there, as it would without the wait.
async function settledTranscriptRows(path, ceilingMs) {
  const deadline = Date.now() + ceilingMs
  for (;;) {
    const rows = transcriptRows(path)
    if (!rows || hasAllToolResults(rows) || Date.now() >= deadline) return rows
    await sleep(SETTLE_POLL_MS)
  }
}

// The transcript's rows, or null when it cannot be read. Claude Code may be
// writing the last line as the hook reads it, so a line that is not JSON is
// skipped.
function transcriptRows(path) {
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return null
  }
  return text.split('\n').flatMap(line => {
    try {
      return [JSON.parse(line)]
    } catch {
      return []
    }
  })
}

// Whether each tool call of the last response has its result in a user row
// after the response's first row. A response with no tool call has nothing
// to wait for.
function hasAllToolResults(rows) {
  const start = lastResponseStart(rows)
  if (start === -1) return true
  const { id } = rows[start].message
  const later = rows.slice(start)
  const results = new Set(
    later.filter(row => row.type === 'user').flatMap(row => blocksOf(row, 'tool_result').map(block => block.tool_use_id)),
  )
  return later
    .filter(row => row.type === 'assistant' && row.message.id === id)
    .flatMap(row => blocksOf(row, 'tool_use'))
    .every(block => results.has(block.id))
}

// The content blocks of `type` in a row's message. A prompt's content is a
// string, with no blocks.
function blocksOf(row, type) {
  const { content } = row.message
  return Array.isArray(content) ? content.filter(block => block.type === type) : []
}

// The context at the start of the current turn and now, in tokens, or null
// when there is nothing to measure yet. The turn starts at its prompt row, the
// first user row with its `promptId` (the turn's tool results and compact
// summary carry the same one), or at the last compaction since, as anything
// before that is already summarised. Its start is the first API usage after
// that point with a non-zero total: a zero total is a `<synthetic>` reply
// Claude Code writes itself, such as after a resume, not an API call. Now is
// the last usage, plus that response's output, which the next request
// carries, plus the user rows written since the response's first row: the
// results of its tool calls, which Claude Code often writes between the
// response's rows when it makes several.
function turnTokensOf(rows, promptId) {
  const prompt = rows.findIndex(row => row.type === 'user' && row.promptId === promptId)
  if (prompt === -1) return null
  const boundary = rows.findLastIndex(row => row.type === 'system' && row.subtype === 'compact_boundary')
  const from = Math.max(prompt, boundary)
  const first = rows.findIndex((row, i) => i > from && row.type === 'assistant' && usageTotal(row.message.usage) > 0)
  if (first === -1) return null
  const lastStart = lastResponseStart(rows)
  const { usage } = rows[lastStart].message
  const unsentTokens = rows
    .slice(lastStart + 1)
    .filter(row => row.type === 'user')
    .reduce((sum, row) => sum + estimateTokens(row.message.content), 0)
  return { start: usageTotal(rows[first].message.usage), current: usageTotal(usage) + usage.output_tokens + unsentTokens }
}

// The index of the last API response's first row, or -1 when there is none.
// Claude Code writes one row per content block of a response, each with the
// response's `message.id` and usage.
function lastResponseStart(rows) {
  const last = rows.findLast(row => row.type === 'assistant')
  if (!last) return -1
  return rows.findIndex(row => row.type === 'assistant' && row.message.id === last.message.id)
}

// Every row of a response carries its usage, so any of them gives its total.
function usageTotal(usage) {
  return usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens
}

// The tokens of a user row's `message.content`, the part that goes to the API
// (a tool result row repeats it in `toolUseResult`): its text, a fixed cost
// per image, and a document by its JSON length. A tool result's content is a
// string or blocks of the same kinds. Other blocks and the JSON around them
// are not counted.
function estimateTokens(content) {
  if (typeof content === 'string') return Math.ceil(content.length / TEXT_CHARS_PER_TOKEN)
  return content.reduce((sum, block) => sum + blockTokens(block), 0)
}

// One content block's tokens, as `estimateTokens` counts them.
function blockTokens(block) {
  switch (block.type) {
    case 'text':
      return Math.ceil(block.text.length / TEXT_CHARS_PER_TOKEN)
    case 'image':
      return IMAGE_TOKENS
    case 'document':
      return Math.ceil(JSON.stringify(block).length / DOCUMENT_JSON_CHARS_PER_TOKEN)
    case 'tool_result':
      return estimateTokens(block.content)
    default:
      return 0
  }
}

// The override as a number of tokens, or the default when it is unset or not
// a positive integer, so a typo cannot switch the guard off.
function positiveIntegerOr(value, fallback) {
  const number = Number(value)
  return Number.isInteger(number) && number > 0 ? number : fallback
}

// Run as the hook, not imported by the tests. Node resolves the main module's
// symlinks, so the check holds when the script is run through one.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const reason = await blockReason(JSON.parse(readFileSync(0, 'utf8')), process.env)
  if (reason) {
    process.stderr.write(`${reason}\n`)
    process.exit(2)
  }
}
