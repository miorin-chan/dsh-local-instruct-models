import type { Context } from '@deepseek-ai/cordis'
import { createModelCache, huggingFace, type ModelCache } from '@miorin/local-model-cache'
import { lstat, realpath } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { models, type LocalEntry, type LocalInstructModel } from './catalog.js'
import type { EditRequest } from './edit.js'
import { Inference, nativeBinding } from './inference.js'

export interface LocalConfig {
  dataRoot?: string
}

async function resolveRoot(raw: string): Promise<string | undefined> {
  if (!isAbsolute(raw)) return undefined
  const tail: string[] = []
  let current = resolve(raw)
  while (true) {
    const info = await lstat(current).catch(() => undefined)
    if (info) {
      if (info.isSymbolicLink()) return resolve(raw)
      return join(await realpath(current), ...tail)
    }
    const parent = dirname(current)
    if (parent === current) return undefined
    tail.unshift(basename(current))
    current = parent
  }
}

export class LocalInstructModels {
  readonly entries: LocalEntry[]
  private readonly specs: readonly LocalInstructModel[]
  private closed = false
  private running?: string
  private transfer?: { id: string; cancel: AbortController; done: Promise<void> }
  private readonly engine = new Inference()
  private warmId?: string

  constructor(private cache: ModelCache | undefined, catalog: readonly LocalInstructModel[] = models) {
    this.specs = catalog
    this.entries = catalog.map(({ id, name, bytes }) => ({
      id, name, bytes, phase: 'checking', received: 0, removable: false, warm: false,
    }))
  }

  private async inspectPhase(spec: LocalInstructModel) {
    try {
      const { state, storedBytes } = await this.cache!.inspect(spec.model)
      return {
        phase: state === 'ready' ? 'ready' as const : state === 'invalid' ? 'invalid' as const : 'missing' as const,
        received: state === 'partial' ? storedBytes : 0,
      }
    } catch {
      return { phase: 'invalid' as const, received: 0 }
    }
  }

  async list() {
    if (!this.cache) return { supported: false, models: [] }
    const entries = await Promise.all(this.entries.map(async (item, index) => {
      if (item.phase !== 'downloading' && item.phase !== 'removing') {
        const previous = item.phase
        const { phase, received } = await this.inspectPhase(this.specs[index])
        if (item.phase === previous) {
          if (!(phase === 'missing' && previous === 'failed')) item.phase = phase
          item.received = received
        }
      }
      return { ...item, removable: item.phase === 'ready' && this.running !== item.id,
        warm: item.phase === 'ready' && this.warmId === item.id && this.engine.loaded }
    }))
    return { supported: true, models: entries }
  }

  async manage(input: { action?: unknown; id?: unknown; confirmBytes?: unknown }, signal: AbortSignal) {
    const index = this.entries.findIndex(entry => entry.id === input?.id)
    const cache = this.cache
    if (index === -1 || !cache || this.closed) throw new Error('Unknown local model')
    const item = this.entries[index]
    const spec = this.specs[index]
    const { id, bytes } = item
    if (input.action === 'warm') {
      await this.run(id, null, AbortSignal.any([signal, AbortSignal.timeout(28000)]))
    } else if (input.action === 'cancel' && this.transfer?.id === id) {
      this.transfer.cancel.abort()
      await this.transfer.done
    } else if (input.action === 'download' && !this.transfer && (item.phase === 'missing' || item.phase === 'failed')) {
      const cancel = new AbortController()
      item.phase = 'downloading'
      const done = cache.download(spec.model, {
        signal: cancel.signal,
        onProgress: ({ completedBytes }) => { item.received = completedBytes },
      }).then(() => {
        item.phase = 'ready'
        item.received = bytes
      }, () => { item.phase = cancel.signal.aborted ? 'missing' : 'failed' }).finally(() => {
        this.transfer = undefined
      })
      this.transfer = { id, cancel, done }
    } else if (input.action === 'remove' && input.confirmBytes === bytes && item.phase === 'ready' && this.running !== id) {
      item.phase = 'removing'
      try {
        if (this.warmId === id && !this.running) await this.engine.stop()
        await cache.remove(spec.model, { expectedBytes: bytes, canRemove: () => !this.closed && this.running !== id })
      } finally {
        const next = await this.inspectPhase(spec)
        item.phase = next.phase
        item.received = next.received
      }
    } else throw new Error('Local model operation unavailable')
    return this.list()
  }

  async run(id: string, options: EditRequest | null, signal: AbortSignal) {
    const index = this.entries.findIndex(item => item.id === id)
    const entry = this.entries[index]
    if (this.closed || !this.cache || this.running || !entry || entry.phase === 'removing' || entry.phase === 'downloading') {
      throw new Error('Local model unavailable')
    }
    this.running = id
    try {
      const directory = await this.cache.resolve(this.specs[index].model, { signal })
      if (this.closed) throw new Error('Plugin disabled')
      const answer = await this.engine.run(join(directory, this.specs[index].file), options, signal)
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

export async function openLocal(ctx: Context, config: LocalConfig = {}) {
  const configured = config.dataRoot !== undefined
    ? (typeof config.dataRoot === 'string' ? config.dataRoot : undefined)
    : (process.env.DSH_HOME && isAbsolute(process.env.DSH_HOME)
      ? join(process.env.DSH_HOME, 'local-instruct-models') : undefined)
  const root = configured && nativeBinding() ? await resolveRoot(configured) : undefined
  const cache = root ? createModelCache({
    root, namespace: 'models',
    sources: { huggingface: huggingFace('https://huggingface.co') },
  }) : undefined
  const local = new LocalInstructModels(cache)
  ctx.effect(() => () => local.close())
  return local
}
