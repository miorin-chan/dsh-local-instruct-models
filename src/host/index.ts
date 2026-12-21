import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-connection'
import { openLocal } from '../lib/local.js'

export const name = 'local-instruct-models'
export const inject = ['connection']

declare module '@deepseek-ai/cordis' {
  interface Events {
    'miorin/dictation-refine/local-instruct-models'(): Promise<{ id: string; name: string }[]>
    'miorin/dictation-refine/local-polish'(id: string, text: string, instructions: string, signal: AbortSignal): Promise<string>
  }
}

export async function apply(ctx: Context) {
  const local = await openLocal(ctx)
  ctx.on('miorin/dictation-refine/local-instruct-models', async () => {
    const { models } = await local.list()
    return models.filter(m => m.phase === 'ready').map(({ id, name }) => ({ id, name }))
  })
  ctx.on('miorin/dictation-refine/local-polish', async (id, text, instructions, signal) => {
    signal.throwIfAborted()
    if (!text.trim() || !instructions.trim() || text.length + instructions.length > 32768
      || /<\|(?:im_start|im_end|endoftext)\|>/.test(text + instructions)) throw new Error('Invalid input')
    const result = await local.run(id, {
      messages: [{ role: 'system', content: instructions }, { role: 'user', content: text }],
      n_predict: 2048, temperature: 0,
    }, signal)
    return result.text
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
