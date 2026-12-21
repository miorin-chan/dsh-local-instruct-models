export interface EditRequest { text: string; instructions: string; prefixes: readonly string[] }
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

async function tokenCount(context: NativeContext, messages: Messages) {
  try {
    // Match completion's Jinja defaults, which differ from getFormattedChat's in llama.node 1.8.
    const { prompt } = context.getFormattedChat(messages, '', { enable_thinking: true, tool_choice: 'none' })
    if (typeof prompt !== 'string' || !prompt) return
    const { tokens, has_media } = await context.tokenize(prompt)
    if (has_media === false && tokens instanceof Int32Array && tokens.length) return tokens.length
  } catch { /* An unavailable tokenizer disables optional prefixes only. */ }
}

async function select(context: NativeContext, { text, instructions, prefixes }: EditRequest) {
  const messages = (content: string) => [{ role: 'system', content: instructions }, { role: 'user', content }]
  const original = { messages: messages(text), prefixCount: 0 }
  if (!prefixes.length) return original
  const base = await tokenCount(context, original.messages)
  if (base === undefined) return original
  if (base >= contextSize) throw new Error('Local input too long')
  // Token counts need not increase monotonically when adjacent text is merged.
  for (let i = prefixes.length; i > 0; i--) {
    const content = prefixes[i - 1] + text
    if (!validInput(content, instructions)) continue
    const candidate = messages(content)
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
