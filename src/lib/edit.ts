export interface EditEnvelope {
  readonly framedText: string
  readonly example?: { readonly prompt: string; readonly response: string }
}
export interface EditRequest {
  text: string
  instructions: string
  prefixes: readonly string[]
  envelope?: EditEnvelope
}
export interface Answer { text: string; prefixCount: number }

export const contextSize = 4096
const outputSize = 2048

interface Result {
  text: string
  stopped_eos: boolean
  stopped_limited: boolean
  context_full: boolean
  interrupted: boolean
  truncated: boolean
}

type Messages = { role: string; content: string }[]
interface NativeContext {
  getFormattedChat(messages: Messages, template: string,
    options: { enable_thinking: boolean; tool_choice: string }): { prompt: string }
  tokenize(prompt: string): Promise<{ tokens: Int32Array; has_media: boolean }>
  completion(options: { messages: Messages; n_predict: number; temperature: number }, onToken: () => void): Promise<Result>
  clearCache(clearData: boolean): void
}

export function validInput(text: string, instructions: string) {
  return text.length + instructions.length <= 32768 && !/<\|(?:im_start|im_end|endoftext)\|>/.test(text + instructions)
}

export function validEnvelope(envelope: unknown, instructions: string): envelope is EditEnvelope {
  if (!envelope || typeof envelope !== 'object') return false
  const { framedText, example } = envelope as { framedText?: unknown; example?: unknown }
  if (typeof framedText !== 'string' || !framedText.trim() || !validInput(framedText, instructions)) return false
  if (example === undefined) return true
  if (!example || typeof example !== 'object') return false
  const { prompt, response } = example as { prompt?: unknown; response?: unknown }
  return typeof prompt === 'string' && !!prompt.trim()
    && typeof response === 'string' && !!response.trim()
    && validInput(framedText + prompt + response, instructions)
}

async function tokenCount(context: NativeContext, messages: Messages) {
  try {
    // Match completion's Jinja defaults, which differ from getFormattedChat's in llama.node 1.8.
    const { prompt } = context.getFormattedChat(messages, '', { enable_thinking: true, tool_choice: 'none' })
    if (typeof prompt !== 'string' || !prompt) return
    const { tokens, has_media } = await context.tokenize(prompt)
    if (has_media === false && tokens instanceof Int32Array && tokens.length) return tokens.length
  } catch { /* An unavailable tokenizer disables optional prefixes only. */ }
}

async function select(context: NativeContext, { text, instructions, prefixes, envelope }: EditRequest) {
  const baseText = envelope?.framedText ?? text
  const example = envelope?.example
  const exampleText = example ? example.prompt + example.response : ''
  const buildMessages = (content: string, withExample: boolean): Messages => withExample && example
    ? [
        { role: 'system', content: instructions },
        { role: 'user', content: example.prompt },
        { role: 'assistant', content: example.response },
        { role: 'user', content },
      ]
    : [{ role: 'system', content: instructions }, { role: 'user', content }]

  let useExample = false
  let base: number | undefined
  if (example) {
    if (validInput(baseText + exampleText, instructions)) {
      const count = await tokenCount(context, buildMessages(baseText, true))
      if (count !== undefined && count + outputSize <= contextSize) {
        useExample = true
        base = count
      }
    }
    if (!useExample && !prefixes.length) return { messages: buildMessages(baseText, false), prefixCount: 0 }
  }
  const original = { messages: buildMessages(baseText, useExample), prefixCount: 0 }
  if (!prefixes.length) return original
  if (!useExample) base = await tokenCount(context, original.messages)
  if (base === undefined) return original
  if (base >= contextSize) throw new Error('Local input too long')
  // Token counts need not increase monotonically when adjacent text is merged.
  for (let i = prefixes.length; i > 0; i--) {
    const content = prefixes[i - 1] + baseText
    if (!validInput(useExample ? content + exampleText : content, instructions)) continue
    const candidate = buildMessages(content, useExample)
    const count = await tokenCount(context, candidate)
    if (count === undefined) return original
    if (count + outputSize <= contextSize) return { messages: candidate, prefixCount: i }
  }
  return original
}

export async function edit(context: NativeContext, request: EditRequest): Promise<Answer> {
  const { messages, prefixCount } = await select(context, request)
  let result: Result
  try {
    result = await context.completion({ messages, n_predict: outputSize, temperature: 0 }, () => {})
  } finally {
    context.clearCache(true)
  }
  if (result.stopped_limited || result.truncated || result.context_full || result.interrupted
    || !result.stopped_eos || !result.text.trim()) throw new Error('Incomplete local edit')
  return { text: result.text, prefixCount }
}
