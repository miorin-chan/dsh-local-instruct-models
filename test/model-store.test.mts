import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync,
  renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { ModelStore } from '../lib/model-store.js'

const data = Buffer.from('GGUF fixture')
const model = {
  id: 'small-0.5b', name: 'Small', bytes: data.length, url: 'https://models.invalid/pinned.gguf',
  sha256: createHash('sha256').update(data).digest('hex'),
}
const { id, bytes } = model
const signal = new AbortController().signal
const ignore = () => {}

function setup(t: TestContext, response?: () => Response) {
  const tmp = realpathSync(tmpdir())
  const home = mkdtempSync(join(tmp, 'refine-store-'))
  t.after(() => {
    assert.equal(dirname(realpathSync(home)), tmp)
    assert.match(basename(home), /^refine-store-\w+$/)
    rmSync(home, { recursive: true })
  })
  const root = join(home, 'plugin', 'models')
  const calls = t.mock.method(globalThis, 'fetch', async () => {
    assert.ok(response, 'unexpected request')
    return response()
  })
  return { home, root, path: join(root, `${id}.gguf`), store: new ModelStore(root, [model]), calls }
}

test('only known models can be fetched, verified, reused and removed with the matching confirmation', async t => {
  let redirect = true
  const { root, path, store, calls } = setup(t, () => {
    if (!redirect) return new Response(data)
    redirect = false
    return Response.redirect('https://cdn.invalid/signed', 302)
  })
  assert.equal(await store.inspect(id), 'missing')
  await assert.rejects(store.path(id), /not ready/)
  await assert.rejects(store.download('../escape', signal, ignore), /Unknown model/)
  await assert.rejects(store.remove('other', bytes), /Unknown model/)
  assert.equal(existsSync(root), false)
  assert.throws(() => new ModelStore('relative', [model]), /absolute/)
  for (const change of [{ id: '../bad' }, { id: 'con' }, { bytes: 0 }, { sha256: '' }, { url: 'http://models.invalid/' }]) {
    assert.throws(() => new ModelStore(root, [{ ...model, ...change }]), /catalog|URL/)
  }
  const counts: number[] = []
  await store.download(id, signal, n => counts.push(n))
  assert.deepEqual(counts, [0, bytes])
  assert.deepEqual(calls.mock.calls.map(c => String(c.arguments[0])), [model.url, 'https://cdn.invalid/signed'])
  assert.deepEqual(await Promise.all([store.inspect(id), store.inspect(id), store.path(id)]), ['ready', 'ready', path])
  assert.deepEqual(readFileSync(path), data)
  await store.download(id, signal, ignore)
  assert.equal(calls.mock.callCount(), 2)
  await assert.rejects(store.remove(id, bytes + 1), /confirmation/)
  const unrelated = join(root, 'other.gguf')
  writeFileSync(unrelated, 'keep me')
  await store.remove(id, bytes)
  assert.equal(await store.inspect(id), 'missing')
  assert.deepEqual(readdirSync(root), ['other.gguf'])
  assert.equal(readFileSync(unrelated, 'utf8'), 'keep me')
})

test('downgrades, HTTP failures, truncated, oversized or corrupt responses leave no partial files', async t => {
  const responses = [Response.redirect('http://cdn.invalid/insecure'), new Response('failed', { status: 503 }),
    new Response(data.subarray(1)), new Response(Buffer.alloc(bytes + 1)), new Response(Buffer.alloc(bytes))]
  const { root, store, calls } = setup(t, () => responses.shift()!)
  for (const expected of [/Unsafe model URL/, /response/, /Incomplete/, /exceeds/, /Invalid model file/]) {
    await assert.rejects(store.download(id, signal, ignore), expected)
    assert.deepEqual(readdirSync(root), [])
  }
  assert.equal(calls.mock.callCount(), 5)
})

test('aborting before download or during a stalled transfer leaves no model behind', { timeout: 5000 }, async t => {
  const { root, store, calls } = setup(t, () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(data.subarray(0, 2)) },
  })))
  await assert.rejects(store.download(id, AbortSignal.abort(), ignore), { name: 'AbortError' })
  assert.equal(calls.mock.callCount(), 0)
  const cancel = new AbortController()
  await assert.rejects(store.download(id, cancel.signal, n => {
    if (n > 0) setImmediate(() => cancel.abort())
  }), { name: 'AbortError' })
  assert.deepEqual(readdirSync(root), [])
})

test('a replacement invalidates cached verification and is never overwritten or deleted', async t => {
  const { root, path, store, calls } = setup(t)
  mkdirSync(root, { recursive: true })
  writeFileSync(path, data)
  assert.equal(await store.inspect(id), 'ready')
  renameSync(path, join(root, 'saved.gguf'))
  const corrupt = Buffer.alloc(bytes)
  writeFileSync(path, corrupt)
  assert.equal(await store.inspect(id), 'invalid')
  await assert.rejects(store.path(id), /not ready/)
  await assert.rejects(store.remove(id, bytes), /Refusing/)
  await assert.rejects(store.download(id, signal, ignore), /overwrite/)
  assert.deepEqual(readFileSync(path), corrupt)
  assert.equal(calls.mock.callCount(), 0)
})

test('publishing cannot clobber a concurrent writer, even at the end of a download', async t => {
  const { root, path, store } = setup(t, () => new Response(data))
  await assert.rejects(store.download(id, signal, n => {
    if (n === bytes) writeFileSync(path, 'preserve')
  }), { code: 'EEXIST' })
  assert.deepEqual(readdirSync(root), [basename(path)])
  assert.equal(readFileSync(path, 'utf8'), 'preserve')
})

test('a replacement at the temporary name is neither published nor removed during cleanup', async t => {
  const { root, path, store } = setup(t, () => new Response(data))
  let partial = ''
  await assert.rejects(store.download(id, signal, n => {
    if (n !== bytes) return
    partial = join(root, readdirSync(root).find(name => name.endsWith('.part'))!)
    renameSync(partial, join(root, 'moved'))
    writeFileSync(partial, data)
  }), /Invalid model file/)
  assert.equal(existsSync(path), false)
  assert.deepEqual(readFileSync(partial), data)
})

test('linked ancestors, linked files and hard-linked aliases are not managed', async t => {
  const { home, root, path, store, calls } = setup(t)
  const other = join(home, 'other')
  mkdirSync(other)
  const original = join(other, basename(path))
  writeFileSync(original, data)
  async function reject() {
    assert.equal(await store.inspect(id), 'invalid')
    await assert.rejects(store.path(id), /not ready/)
    await assert.rejects(store.download(id, signal, ignore), /overwrite/)
    await assert.rejects(store.remove(id, bytes), /Unsafe|Refusing/)
    assert.deepEqual(readFileSync(original), data)
  }
  symlinkSync(other, dirname(root), 'junction')
  await reject()
  assert.deepEqual(readdirSync(other), [basename(path)])
  renameSync(dirname(root), join(home, 'ancestor'))
  mkdirSync(dirname(root))
  symlinkSync(other, root, 'junction')
  await reject()
  renameSync(root, join(home, 'alias'))
  mkdirSync(root)
  if (process.platform !== 'win32') {
    symlinkSync(original, path)
    await reject()
    renameSync(path, join(root, 'symlink'))
  }
  linkSync(original, path)
  await reject()
  assert.equal(calls.mock.callCount(), 0)
})
