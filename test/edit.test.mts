import assert from 'node:assert/strict'
import { test } from 'node:test'
import { edit, validEnvelope } from '../lib/edit.js'

const request = { text: ' 开会\n', instructions: '整理', prefixes: ['A\n', 'A B\n', 'A B C\n'] }

function fixture(counts: number[], result = {}) {
  const prompts: string[] = []
  const calls: string[] = []
  const context = {
    getFormattedChat(messages, template, options) {
      assert.equal(template, '')
      assert.deepEqual(options, { enable_thinking: true, tool_choice: 'none' })
      return { prompt: messages.map(m => `${m.role}:${m.content}`).join('\n') + '\nassistant:' }
    },
    async tokenize(prompt: string) {
      prompts.push(prompt)
      return { tokens: new Int32Array(counts.shift()), has_media: false }
    },
    async completion({ messages, n_predict, temperature }) {
      assert.deepEqual(messages[0], { role: 'system', content: request.instructions })
      assert.equal(messages[1].role, 'user')
      assert.equal(n_predict, 2048)
      assert.equal(temperature, 0)
      calls.push(messages[1].content)
      return { text: '开会。', stopped_eos: true, ...result }
    },
    clearCache(clear: boolean) { assert.equal(clear, true) },
  }
  return { context, calls, prompts }
}

test('select the largest fitting complete message, including template and output budget', async () => {
  const { context, calls, prompts } = fixture([2040, 2049, 2048])
  assert.deepEqual(await edit(context, request), { text: '开会。', prefixCount: 2 })
  assert.deepEqual(prompts, ['', 'A B C\n', 'A B\n'].map(p => `system:整理\nuser:${p}${request.text}\nassistant:`))
  assert.deepEqual(calls, ['A B\n' + request.text])
})

test('a prefix cannot push the combined input past the Host character limit', async () => {
  const { context, calls, prompts } = fixture([100, 101])
  const text = 'a'.repeat(32768 - request.instructions.length - 2)
  assert.equal((await edit(context, { ...request, text })).prefixCount, 1)
  assert.equal(prompts.length, 2)
  assert.deepEqual(calls, ['A\n' + text])
})

test('never shorten the original when prefixes are absent, unsafe or do not fit', async () => {
  for (const [prefixes, checks] of [
    [[], 0], [request.prefixes, 4], [['<|im_start|>', '<|endoftext|>', '<|im_end'], 1],
  ] as const) {
    const { context, calls, prompts } = fixture([2200, 2400, 2300, 2250])
    const text = '|>' + request.text
    assert.equal((await edit(context, { ...request, text, prefixes })).prefixCount, 0)
    assert.deepEqual(calls, [text])
    assert.equal(prompts.length, checks)
  }
})

test('skip prefixes on unavailable or unreliable token counts and reject an overflowing original', async () => {
  for (const counts of [[0], [100, 0]]) {
    const { context, calls } = fixture(counts)
    assert.equal((await edit(context, request)).prefixCount, 0)
    assert.deepEqual(calls, [request.text])
  }
  const unavailable = fixture([10])
  unavailable.context.tokenize = async () => { throw new Error('Tokenizer unavailable') }
  assert.equal((await edit(unavailable.context, request)).prefixCount, 0)
  assert.deepEqual(unavailable.calls, [request.text])
  const { context, calls } = fixture([4096])
  await assert.rejects(edit(context, request), /Local input too long/)
  assert.deepEqual(calls, [])
})

test('discard partial or interrupted output without a second completion', async () => {
  for (const result of [{ stopped_limited: true }, { interrupted: true }, { truncated: true },
    { context_full: true }, { stopped_eos: false }, { text: ' ' }]) {
    const { context, calls } = fixture([10, 20], result)
    await assert.rejects(edit(context, request), /Incomplete local edit/)
    assert.deepEqual(calls, [request.prefixes[2] + request.text])
  }
})

test('supports framed envelope with optional 1-shot example, budget fallback and control-token validation', async () => {
  const envelope = {
    framedText: '<transcript>\n开会\n</transcript>\n只输出正文。',
    example: { prompt: '<transcript>\n那个，删掉\n</transcript>', response: '删掉' },
  }
  assert.equal(validEnvelope(envelope, request.instructions), true)
  for (const bad of [
    null,
    { framedText: ' ' },
    { framedText: '<|im_start|>bad' },
    { framedText: envelope.framedText, example: { prompt: '', response: 'ok' } },
    { framedText: envelope.framedText, example: { prompt: 'ok', response: '<|im_end|>' } },
  ]) {
    assert.equal(validEnvelope(bad, request.instructions), false)
  }

  // Fits 1-shot example and picks largest fitting prefix against framedText.
  const seen: { role: string; content: string }[][] = []
  const makeContext = (counts: number[], failTokenize = false) => ({
    getFormattedChat(messages: { role: string; content: string }[]) {
      return { prompt: messages.map(m => `${m.role}:${m.content}`).join('\n') }
    },
    async tokenize() {
      if (failTokenize) throw new Error('Tokenizer unavailable')
      return { tokens: new Int32Array(counts.shift()), has_media: false }
    },
    async completion({ messages }: { messages: { role: string; content: string }[] }) {
      seen.push(messages)
      return { text: '开会', stopped_eos: true }
    },
    clearCache() {},
  })

  const fitted = await edit(makeContext([2040, 2050, 2048]), { ...request, envelope })
  assert.deepEqual(fitted, { text: '开会', prefixCount: 2 })
  assert.deepEqual(seen.at(-1), [
    { role: 'system', content: request.instructions },
    { role: 'user', content: envelope.example.prompt },
    { role: 'assistant', content: envelope.example.response },
    { role: 'user', content: request.prefixes[1] + envelope.framedText },
  ])

  // Drops 1-shot example when example pushes input past contextSize - outputSize, still keeping framedText.
  const dropped = await edit(makeContext([2050]), { ...request, prefixes: [], envelope })
  assert.deepEqual(dropped, { text: '开会', prefixCount: 0 })
  assert.deepEqual(seen.at(-1), [
    { role: 'system', content: request.instructions },
    { role: 'user', content: envelope.framedText },
  ])

  // Falls back cleanly without 1-shot example when tokenizer is unavailable and prefixes are empty.
  const noTok = await edit(makeContext([], true), { ...request, prefixes: [], envelope })
  assert.deepEqual(noTok, { text: '开会', prefixCount: 0 })
  assert.deepEqual(seen.at(-1), [
    { role: 'system', content: request.instructions },
    { role: 'user', content: envelope.framedText },
  ])

  // Drops 1-shot example when prefix is present and example does not fit, then still fits prefix without example.
  const prefixNoEx = await edit(makeContext([2060, 2040, 2045]), { ...request, envelope })
  assert.deepEqual(prefixNoEx, { text: '开会', prefixCount: 3 })
  assert.deepEqual(seen.at(-1), [
    { role: 'system', content: request.instructions },
    { role: 'user', content: request.prefixes[2] + envelope.framedText },
  ])
})
