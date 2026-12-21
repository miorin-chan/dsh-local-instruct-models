import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import { contextSize, edit, type EditRequest } from './edit.js'

// The platform packages ship the same Node-API interface. Use the model's
// embedded chat template and no external server, Python environment or CLI.
const [binding, model] = process.argv.slice(2)
const { LlamaContext } = createRequire(import.meta.url)(binding)
const context = new LlamaContext({
  model, n_ctx: contextSize, n_threads: Math.min(6, availableParallelism()), n_gpu_layers: 0, ctx_shift: false,
}, () => {})
process.on('disconnect', () => process.exit())
process.on('message', async ({ request }: { request: EditRequest | null }) => {
  if (!request) return process.send?.({ text: '', prefixCount: 0 })
  try {
    const result = await edit(context, request)
    process.send?.(result)
  } catch { process.send?.({ failed: true }) }
})
