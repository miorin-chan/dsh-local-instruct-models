import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import { jsonResponse, readJsonObjectBody, registerFetchRoute } from '@miorin/dsh-http-bridge/host'
import { validEnvelope, validInput, type Answer, type EditEnvelope } from '../lib/edit.js'
import { openLocal, type LocalConfig } from '../lib/local.js'

export const name = 'local-instruct-models'
export const inject = ['connection']

declare module '@deepseek-ai/cordis' {
  interface Events {
    'miorin/dictation-refine/local-instruct-models'(): Promise<{ id: string; name: string }[]>
    'miorin/dictation-refine/local-edit'(id: string, text: string, instructions: string,
      prefixes: readonly string[], signal: AbortSignal, envelope?: EditEnvelope): Promise<Answer>
  }
}

export function apply(ctx: Context, config: LocalConfig = {}) {
  const local = openLocal(ctx, config)
  ctx.on('miorin/dictation-refine/local-instruct-models', async () => {
    const { models } = await local.list()
    return models.filter(m => m.phase === 'ready').map(({ id, name }) => ({ id, name }))
  })
  ctx.on('miorin/dictation-refine/local-edit', async (id, text, instructions, prefixes, signal, envelope) => {
    signal.throwIfAborted()
    if (typeof text !== 'string' || typeof instructions !== 'string' || !text.trim() || !instructions.trim()
      || !validInput(text, instructions) || !Array.isArray(prefixes) || prefixes.length > 64) throw new Error('Invalid input')
    if (envelope !== undefined && !validEnvelope(envelope, instructions)) throw new Error('Invalid input')
    const candidates = [...prefixes]
    if (candidates.some(p => typeof p !== 'string' || !p || Buffer.byteLength(p) > 512)) throw new Error('Invalid prefix')
    const cleanEnvelope: EditEnvelope | undefined = envelope
      ? {
          framedText: envelope.framedText,
          ...(envelope.example ? { example: { prompt: envelope.example.prompt, response: envelope.example.response } } : {}),
        }
      : undefined
    return local.run(id, { text, instructions, prefixes: candidates, ...(cleanEnvelope && { envelope: cleanEnvelope }) }, signal)
  })
  const actions = new Set(['warm', 'cancel', 'download', 'remove'])
  registerFetchRoute(ctx, {
    path: '/api/local-instruct-models/catalog',
    methods: ['GET', 'POST'],
    requestBody: 'buffered',
    async handle(request, { signal }) {
      const headers = { 'Cache-Control': 'no-store' }
      if (request.method === 'GET') return jsonResponse(await local.list())
      const body = await readJsonObjectBody(request, {
        formatError: failure => new Response(null, { status: failure.status, headers }),
      })
      if (!body.ok) return body.response
      const input = body.value
      if (typeof input.id !== 'string' || typeof input.action !== 'string' || !actions.has(input.action)) {
        return new Response(null, { status: 400, headers })
      }
      try { return jsonResponse(await local.manage(input, signal)) }
      catch { return new Response(null, { status: 409, headers }) }
    },
  })
}
