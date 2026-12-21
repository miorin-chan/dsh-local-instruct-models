import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import type { Completion } from './inference.js'

interface Result {
  text: string
  stopped_eos: boolean
  stopped_limited: boolean
  context_full: boolean
  interrupted: boolean
  truncated: boolean
}

// The platform packages ship the same Node-API interface. Use the model's
// embedded chat template and no external server, Python environment or CLI.
const [binding, model] = process.argv.slice(2)
const { LlamaContext } = createRequire(import.meta.url)(binding)
const context = new LlamaContext({
  model, n_ctx: 4096, n_threads: Math.min(6, availableParallelism()), n_gpu_layers: 0, ctx_shift: false,
}, () => {})
process.on('disconnect', () => process.exit())
process.on('message', async ({ request }: { request: Completion | null }) => {
  if (!request) return process.send?.({ text: '' })
  try {
    const result: Result = await context.completion(request, () => {})
    context.clearCache(true)
    if (result.stopped_limited || result.truncated || result.context_full || result.interrupted
      || !result.stopped_eos || !result.text.trim()) throw new Error()
    process.send?.({ text: result.text })
  } catch { process.send?.({ failed: true }) }
})
