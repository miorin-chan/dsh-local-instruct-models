import { createHash, randomUUID } from 'node:crypto'
import { constants, linkSync, lstatSync, mkdirSync, unlinkSync, type BigIntStats } from 'node:fs'
import { open } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import type { ReadableStream as NodeStream } from 'node:stream/web'
import type { LocalInstructModel } from './catalog.js'

const metadata = (path: string) => lstatSync(path, { bigint: true, throwIfNoEntry: false })
const sameFile = (a: BigIntStats, b?: BigIntStats) => !!b && a.dev === b.dev && a.ino === b.ino
const unchanged = (a: BigIntStats, b?: BigIntStats) => !!b && sameFile(a, b) && a.size === b.size
  && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.nlink === b.nlink

// The Host supplies a canonical home. Walk from the filesystem root so a linked
// ancestor cannot redirect a probe, mkdir, publication or cleanup.
function directory(path: string, create = false): BigIntStats | undefined {
  const parent = dirname(path)
  if (parent !== path && !directory(parent, create)) return
  let info = metadata(path)
  if (!info && create) {
    try { mkdirSync(path, { mode: 0o700 }) } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    info = metadata(path)
  }
  if (info && !info.isDirectory()) throw new Error('Unsafe model directory')
  return info
}

async function verified(path: string, model: LocalInstructModel, info: BigIntStats, signal?: AbortSignal) {
  if (!info.isFile() || info.nlink !== 1n || info.size !== BigInt(model.bytes)) return false
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
  try {
    if (!unchanged(info, await file.stat({ bigint: true }))) return false
    const hash = createHash('sha256')
    for await (const chunk of file.createReadStream({ autoClose: false, signal })) hash.update(chunk)
    return hash.digest('hex') === model.sha256 && unchanged(info, await file.stat({ bigint: true }))
  } finally { await file.close() }
}

function https(url: URL) {
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Unsafe model URL')
  return url
}

async function source(model: LocalInstructModel, signal: AbortSignal) {
  let url = https(new URL(model.url))
  for (let redirects = 0; redirects <= 5; redirects++) {
    signal.throwIfAborted()
    const response = await fetch(url, { signal, redirect: 'manual', credentials: 'omit' })
    const length = response.headers.get('content-length')
    if (response.status === 200 && response.body && (length === null || Number(length) === model.bytes)) {
      return Readable.fromWeb(response.body as NodeStream<Uint8Array>, { signal })
    }
    await response.body?.cancel()
    const location = response.headers.get('location')
    if (!location || ![301, 302, 303, 307, 308].includes(response.status)) throw new Error('Unexpected model response')
    url = https(new URL(location, url))
  }
  throw new Error('Too many model redirects')
}

export class ModelStore {
  readonly #root: string
  readonly #models = new Map<string, LocalInstructModel>()
  readonly #checks = new Map<string, { info: BigIntStats; result: Promise<boolean> }>()

  constructor(root: string, catalog: readonly LocalInstructModel[]) {
    if (!isAbsolute(root)) throw new Error('Model directory must be absolute')
    this.#root = resolve(root)
    for (const model of catalog) {
      if (!/^[a-z0-9][a-z0-9._-]*$/i.test(model.id) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(model.id)
        || this.#models.has(model.id) || !Number.isSafeInteger(model.bytes) || model.bytes <= 0
        || !/^[0-9a-f]{64}$/i.test(model.sha256)) throw new Error('Invalid model catalog')
      this.#models.set(model.id, { ...model, url: https(new URL(model.url)).href, sha256: model.sha256.toLowerCase() })
    }
  }

  #entry(id: string) {
    const model = this.#models.get(id)
    if (!model) throw new Error('Unknown model')
    return { model, path: join(this.#root, `${model.id}.gguf`) }
  }

  async inspect(id: string): Promise<'missing' | 'ready' | 'invalid'> {
    const { model, path } = this.#entry(id)
    try {
      const parent = directory(this.#root)
      const info = parent && metadata(path)
      if (!parent || !info) return 'missing'
      let check = this.#checks.get(id)
      if (!check || !unchanged(check.info, info)) {
        check = { info, result: verified(path, model, info) }
        this.#checks.set(id, check)
      }
      return await check.result && sameFile(parent, directory(this.#root)) && unchanged(info, metadata(path))
        ? 'ready' : 'invalid'
    } catch {
      this.#checks.delete(id)
      return 'invalid'
    }
  }

  async path(id: string): Promise<string> {
    if (await this.inspect(id) !== 'ready') throw new Error('Model is not ready')
    return this.#entry(id).path
  }

  async download(id: string, signal: AbortSignal, progress: (bytes: number) => void): Promise<void> {
    const { model, path } = this.#entry(id)
    signal.throwIfAborted()
    const state = await this.inspect(id)
    signal.throwIfAborted()
    if (state === 'ready') { progress(model.bytes); return }
    if (state === 'invalid') throw new Error('Refusing to overwrite an unexpected model file')
    const parent = directory(this.#root, true)!
    const partial = `${path}.${randomUUID()}.part`
    const file = await open(partial, 'wx', 0o600)
    let owner: BigIntStats | undefined
    try {
      owner = await file.stat({ bigint: true })
      progress(0)
      const body = await source(model, signal)
      let bytes = 0, reported = 0
      for await (const chunk of body) {
        signal.throwIfAborted()
        bytes += chunk.byteLength
        if (bytes > model.bytes) throw new Error('Model exceeds expected size')
        await file.writeFile(chunk)
        if (bytes === model.bytes || Date.now() - reported >= 200) {
          reported = Date.now()
          progress(bytes)
          signal.throwIfAborted()
        }
      }
      await file.close()
      signal.throwIfAborted()
      if (bytes !== model.bytes) throw new Error('Incomplete model')
      // Hash the bytes actually stored. Never replace a target that appeared during the transfer.
      const info = sameFile(parent, directory(this.#root)) && metadata(partial)
      if (!info || !sameFile(owner, info) || !await verified(partial, model, info, signal)) throw new Error('Invalid model file')
      signal.throwIfAborted()
      if (!sameFile(parent, directory(this.#root)) || !unchanged(info, metadata(partial))) throw new Error('Model file changed')
      linkSync(partial, path)
    } finally {
      if (file.fd !== -1) await file.close()
      if (owner && sameFile(parent, directory(this.#root)) && sameFile(owner, metadata(partial))) unlinkSync(partial)
    }
  }

  async remove(id: string, confirmBytes: number): Promise<void> {
    const { model, path } = this.#entry(id)
    if (confirmBytes !== model.bytes) throw new Error('Model size confirmation mismatch')
    const parent = directory(this.#root)
    const info = parent && metadata(path)
    // Always verify afresh for deletion. Keep the final checks and unlink in one Host turn.
    if (!parent || !info || !await verified(path, model, info)
      || !sameFile(parent, directory(this.#root)) || !unchanged(info, metadata(path))) {
      throw new Error('Refusing to remove an unexpected model file')
    }
    unlinkSync(path)
    this.#checks.delete(id)
  }
}
