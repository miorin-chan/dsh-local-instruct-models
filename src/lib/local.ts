import type { Context } from '@deepseek-ai/cordis'
import { realpath } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { models, type LocalEntry } from './catalog.js'
import type { EditRequest } from './edit.js'
import { Inference, nativeBinding } from './inference.js'
import { ModelStore } from './model-store.js'

export class LocalInstructModels {
  readonly entries: LocalEntry[] = models.map(({ id, name, bytes }) => ({
    id, name, bytes, phase: 'checking', received: 0, removable: false, warm: false,
  }))
  private closed = false
  private running?: string
  private transfer?: { id: string; cancel: AbortController; done: Promise<void> }
  private readonly engine = new Inference()
  private warmId?: string

  constructor(private store: ModelStore | undefined) {}

  async list() {
    const store = this.store
    if (!store) return { supported: false, models: [] }
    const entries = await Promise.all(this.entries.map(async item => {
      if (item.phase !== 'downloading' && item.phase !== 'removing') {
        const previous = item.phase
        const phase = await store.inspect(item.id)
        if (item.phase === previous && !(phase === 'missing' && previous === 'failed')) item.phase = phase
      }
      return { ...item, removable: item.phase === 'ready' && this.running !== item.id,
        warm: item.phase === 'ready' && this.warmId === item.id && this.engine.loaded }
    }))
    return { supported: true, models: entries }
  }

  async manage(input: { action?: unknown; id?: unknown; confirmBytes?: unknown }, signal: AbortSignal) {
    const item = this.entries.find(entry => entry.id === input?.id)
    const store = this.store
    if (!item || !store || this.closed) throw new Error('Unknown local model')
    const { id, bytes } = item
    if (input.action === 'warm') {
      await this.run(id, null, AbortSignal.any([signal, AbortSignal.timeout(28000)]))
    } else if (input.action === 'cancel' && this.transfer?.id === id) {
      this.transfer.cancel.abort()
      await this.transfer.done
    } else if (input.action === 'download' && !this.transfer && (item.phase === 'missing' || item.phase === 'failed')) {
      const cancel = new AbortController()
      item.phase = 'downloading'
      item.received = 0
      const done = store.download(id, cancel.signal, n => { item.received = n }).then(() => {
        item.phase = 'ready'
      }, () => { item.phase = cancel.signal.aborted ? 'missing' : 'failed' }).finally(() => {
        this.transfer = undefined
      })
      this.transfer = { id, cancel, done }
    } else if (input.action === 'remove' && input.confirmBytes === bytes && item.phase === 'ready' && this.running !== id) {
      item.phase = 'removing'
      try {
        if (this.warmId === id && !this.running) await this.engine.stop()
        await store.remove(id, bytes)
      } finally {
        item.phase = await store.inspect(id)
      }
    } else throw new Error('Local model operation unavailable')
    return this.list()
  }

  async run(id: string, options: EditRequest | null, signal: AbortSignal) {
    const entry = this.entries.find(item => item.id === id)
    if (this.closed || !this.store || this.running || !entry || entry.phase === 'removing' || entry.phase === 'downloading') {
      throw new Error('Local model unavailable')
    }
    this.running = id
    try {
      const path = await this.store.path(id)
      if (this.closed) throw new Error('Plugin disabled')
      const answer = await this.engine.run(path, options, signal)
      this.warmId = id
      return answer
    } finally { this.running = undefined }
  }

  async close() {
    this.closed = true
    this.transfer?.cancel.abort()
    await Promise.all([this.transfer?.done, this.engine.stop()])
  }
}

export async function openLocal(ctx: Context) {
  const home = process.env.DSH_HOME
  const root = home && isAbsolute(home) && nativeBinding() && await realpath(home).catch(() => undefined)
  const local = new LocalInstructModels(root ? new ModelStore(join(root, 'local-instruct-models', 'models'), models) : undefined)
  ctx.effect(() => () => local.close())
  return local
}
