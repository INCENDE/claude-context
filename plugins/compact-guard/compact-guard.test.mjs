import assert from 'node:assert/strict'
import { appendFileSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

const { blockReason } = await import('./compact-guard.mjs')

const PROMPT = 'prompt-2'
const EARLIER_PROMPT = 'prompt-1'

// Transcript rows as Claude Code writes them, cut down to the fields the
// guard reads.
const prompt = promptId => ({ type: 'user', promptId, message: { role: 'user', content: 'Read the files' } })
const toolResult = (promptId, toolUseId, text = 'file contents') => ({
  type: 'user',
  promptId,
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: text }] },
  toolUseResult: { content: text },
})
// A row of an API response whose usage adds up to `tokens` of context, with a
// tool call when `toolUseId` is given. Every row of one response carries the
// same usage; `id` defaults to one derived from it, so give two separate
// responses of equal size distinct ids.
const response = (tokens, toolUseId, id = `msg_${tokens}`) => ({
  type: 'assistant',
  message: {
    id,
    role: 'assistant',
    content: toolUseId ? [{ type: 'tool_use', id: toolUseId, name: 'Read', input: {} }] : [{ type: 'text', text: 'Done' }],
    usage: { input_tokens: 10, cache_creation_input_tokens: 2_000, cache_read_input_tokens: tokens - 2_010, output_tokens: 50 },
  },
})
// The reply Claude Code writes itself after a resume, with no API call.
const syntheticResponse = {
  type: 'assistant',
  message: {
    id: 'msg_synthetic',
    model: '<synthetic>',
    role: 'assistant',
    content: [{ type: 'text', text: 'No response requested.' }],
    usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 },
  },
}
const compactBoundary = { type: 'system', subtype: 'compact_boundary' }
const apiRequest = { type: 'api-request' }
// Text of about `tokens` tokens, at the 2.54 characters a token the guard
// counts text at.
const textOf = tokens => 'x'.repeat(Math.round(tokens * 2.54))

// A file of `rows` as JSONL, with `tail` appended as is.
function transcriptOf(rows, tail = '') {
  const path = join(mkdtempSync(join(tmpdir(), 'compact-guard-')), 'transcript.jsonl')
  writeFileSync(path, rows.map(row => JSON.stringify(row)).join('\n') + '\n' + tail)
  return path
}

const inputFor = (transcript_path, fields = {}) => ({
  session_id: 's1',
  transcript_path,
  cwd: '/tmp',
  prompt_id: PROMPT,
  hook_event_name: 'PreCompact',
  trigger: 'auto',
  custom_instructions: null,
  ...fields,
})

// A turn that has grown 120k tokens, from 50k to 170k.
const BIG_READ = [
  prompt(PROMPT),
  response(50_000, 'toolu_1'),
  toolResult(PROMPT, 'toolu_1'),
  apiRequest,
  response(100_000, 'toolu_2'),
  toolResult(PROMPT, 'toolu_2'),
  response(170_000),
]

test('blocks a turn that has grown past the limit while the context is under the cap', async () => {
  const path = transcriptOf(BIG_READ, '{"type":"attachm')
  assert.match(await blockReason(inputFor(path), {}), /added 120050 tokens \(limit 100000\).* 170050, under the cap of 367000/)
})

test('allows once the context reaches the cap', async () => {
  const path = transcriptOf([prompt(PROMPT), response(200_000, 'toolu_1'), toolResult(PROMPT, 'toolu_1'), response(367_000)])
  assert.equal(await blockReason(inputFor(path), {}), null)
})

test('allows a turn that has grown no more than the limit', async () => {
  const path = transcriptOf([prompt(PROMPT), response(70_050, 'toolu_1'), toolResult(PROMPT, 'toolu_1'), response(170_000)])
  assert.equal(await blockReason(inputFor(path), {}), null)
})

test("allows a subagent's compaction", async () => {
  const path = transcriptOf(BIG_READ)
  assert.equal(await blockReason(inputFor(path, { agent_id: 'a1', agent_type: 'general-purpose' }), {}), null)
})

test('allows a manual compaction', async () => {
  const path = transcriptOf(BIG_READ)
  assert.equal(await blockReason(inputFor(path, { trigger: 'manual' }), {}), null)
})

test('measures the turn from its last compaction', async () => {
  const path = transcriptOf([
    prompt(PROMPT),
    response(20_000, 'toolu_1'),
    toolResult(PROMPT, 'toolu_1'),
    response(170_000),
    compactBoundary,
    { type: 'user', promptId: PROMPT, isCompactSummary: true, message: { role: 'user', content: 'Summary' } },
    response(100_000, 'toolu_2'),
    toolResult(PROMPT, 'toolu_2'),
    response(180_000),
  ])
  assert.equal(await blockReason(inputFor(path), {}), null)
})

test('counts the rows written after the last response', async () => {
  const path = transcriptOf([
    prompt(PROMPT),
    response(50_000, 'toolu_1'),
    toolResult(PROMPT, 'toolu_1'),
    response(140_000, 'toolu_2'),
    toolResult(PROMPT, 'toolu_2', textOf(60_000)),
  ])
  assert.match(await blockReason(inputFor(path), {}), /added 150\d{3} tokens/)
})

test('allows when the transcript is missing', async () => {
  assert.equal(await blockReason(inputFor('/nonexistent/transcript.jsonl'), {}), null)
})

test('takes the thresholds from the environment, and the defaults for values that are not positive integers', async () => {
  const path = transcriptOf(BIG_READ)
  assert.equal(await blockReason(inputFor(path), { COMPACT_GUARD_TURN_TOKENS: '130000' }), null)
  assert.equal(await blockReason(inputFor(path), { COMPACT_GUARD_CAP_TOKENS: '150000' }), null)
  assert.match(await blockReason(inputFor(path), { COMPACT_GUARD_TURN_TOKENS: '100k' }), /limit 100000/)
  assert.match(await blockReason(inputFor(path), { COMPACT_GUARD_CAP_TOKENS: '-1' }), /cap of 367000/)
})

test('measures from the current prompt, not an earlier one', async () => {
  const path = transcriptOf([
    prompt(EARLIER_PROMPT),
    response(20_000, 'toolu_1'),
    toolResult(EARLIER_PROMPT, 'toolu_1'),
    response(160_000),
    prompt(PROMPT),
    response(165_000, 'toolu_2'),
    toolResult(PROMPT, 'toolu_2'),
    response(200_000),
  ])
  assert.equal(await blockReason(inputFor(path), {}), null)
})

// Claude Code starts the hook before it writes the tool results that set off
// the compaction, so the guard waits for them.
const appendLater = (path, row, ms) => setTimeout(() => appendFileSync(path, JSON.stringify(row) + '\n'), ms)

test('waits for the result of the last tool call before measuring', async () => {
  const path = transcriptOf([prompt(PROMPT), response(50_000, 'toolu_1'), toolResult(PROMPT, 'toolu_1'), response(140_000, 'toolu_2')])
  appendLater(path, toolResult(PROMPT, 'toolu_2', textOf(60_000)), 50)
  assert.match(await blockReason(inputFor(path), {}), /added 150\d{3} tokens/)
})

test('waits for the results of every parallel tool call and counts them all', async () => {
  // One response with two tool calls, its rows written between their results.
  // Growth is 90k without the results and about 96k with either one alone.
  const path = transcriptOf([
    prompt(PROMPT),
    response(50_000, 'toolu_1'),
    toolResult(PROMPT, 'toolu_1'),
    response(140_000, 'toolu_2'),
    toolResult(PROMPT, 'toolu_2', textOf(6_000)),
    response(140_000, 'toolu_3'),
  ])
  appendLater(path, toolResult(PROMPT, 'toolu_3', textOf(6_000)), 50)
  assert.match(await blockReason(inputFor(path), {}), /added 102\d{3} tokens/)
})

test('waits for every parallel tool call when their results follow all of its rows', async () => {
  // The other order Claude Code writes a response with two tool calls in.
  // Neither a user row after the last assistant row nor the last call's
  // result means that every result is in.
  const path = transcriptOf([
    prompt(PROMPT),
    response(50_000, 'toolu_1'),
    toolResult(PROMPT, 'toolu_1'),
    response(140_000, 'toolu_2'),
    response(140_000, 'toolu_3'),
    toolResult(PROMPT, 'toolu_3', textOf(6_000)),
  ])
  appendLater(path, toolResult(PROMPT, 'toolu_2', textOf(6_000)), 50)
  assert.match(await blockReason(inputFor(path), {}), /added 102\d{3} tokens/)
})

test('decides on the rows there once the wait reaches its ceiling', async () => {
  const path = transcriptOf([prompt(PROMPT), response(50_000, 'toolu_1'), toolResult(PROMPT, 'toolu_1'), response(170_000, 'toolu_2')])
  const started = Date.now()
  const reason = await blockReason(inputFor(path), {}, 100)
  assert.ok(Date.now() - started >= 100)
  assert.match(reason, /added 120050 tokens/)
})

test('counts unsent text at the measured ratio, not four characters a token', async () => {
  // 30000 characters: 11812 tokens at 2.54 a token, which takes growth past
  // the limit, and 7500 at four, which would not.
  const path = transcriptOf([
    prompt(PROMPT),
    response(50_000, 'toolu_1'),
    toolResult(PROMPT, 'toolu_1'),
    response(140_000, 'toolu_2'),
    toolResult(PROMPT, 'toolu_2', 'x'.repeat(30_000)),
  ])
  assert.match(await blockReason(inputFor(path), {}), /added 101862 tokens/)
})

test('counts an image at a fixed cost, not by its base64 length', async () => {
  // A screenshot's base64 runs to 572k characters, 143k tokens at four
  // characters a token, but costs about 2k. Growth before it is 90050.
  const screenshot = [
    { type: 'text', text: 'x'.repeat(254) },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'A'.repeat(572_000) } },
  ]
  const path = transcriptOf([
    prompt(PROMPT),
    response(50_000, 'toolu_1'),
    toolResult(PROMPT, 'toolu_1'),
    response(140_000, 'toolu_2'),
    toolResult(PROMPT, 'toolu_2', screenshot),
  ])
  assert.equal(await blockReason(inputFor(path), {}), null)
  assert.match(await blockReason(inputFor(path), { COMPACT_GUARD_TURN_TOKENS: '93000' }), /added 93331 tokens/)
})

test('counts a document by four characters of its JSON a token', async () => {
  // A PDF's cost grows with its pages, so its base64 length stands in for it:
  // about 10k tokens here, taking growth from 90050 past the limit.
  const pdf = [{ type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: 'A'.repeat(40_000) } }]
  const path = transcriptOf([
    prompt(PROMPT),
    response(50_000, 'toolu_1'),
    toolResult(PROMPT, 'toolu_1'),
    response(140_000, 'toolu_2'),
    toolResult(PROMPT, 'toolu_2', pdf),
  ])
  assert.match(await blockReason(inputFor(path), {}), /added 1000\d{2} tokens/)
})

test('measures a resumed turn from its first real response, not the synthetic reply', async () => {
  // On resume the interrupted tool call's result carries the new prompt's id
  // and comes before the prompt, followed by a reply with no usage.
  const path = transcriptOf([
    toolResult(PROMPT, 'toolu_0', '[Tool call interrupted]'),
    syntheticResponse,
    prompt(PROMPT),
    response(110_000, 'toolu_1'),
    toolResult(PROMPT, 'toolu_1'),
    response(150_000),
  ])
  assert.equal(await blockReason(inputFor(path), {}), null)
  assert.match(await blockReason(inputFor(path), { COMPACT_GUARD_TURN_TOKENS: '40000' }), /added 40050 tokens/)
})
