import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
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
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/local-instruct-models/catalog', methods: ['GET', 'POST'], requestBody: 'buffered',
    async fetch(request) {
      const headers = { 'Cache-Control': 'no-store' }
      if (request.method === 'GET') return Response.json(await local.list(), { headers })
      if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
        return new Response(null, { status: 415, headers })
      }
      const input = await request.json().catch(() => null)
      if (typeof input?.id !== 'string' || !['warm', 'cancel', 'download', 'remove'].includes(input.action)) {
        return new Response(null, { status: 400, headers })
      }
      try { return Response.json(await local.manage(input, request.signal), { headers }) }
      catch { return new Response(null, { status: 409, headers }) }
    },
  }))
}
