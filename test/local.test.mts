import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { tmpdir } from 'node:os'
import { models } from '../lib/catalog.js'
import { ModelStore } from '../lib/model-store.js'
import { Inference, nativeBinding } from '../lib/inference.js'
import { LocalInstructModels } from '../lib/local.js'
import * as plugin from '../index.js'

const [{ id, bytes }, second] = models
const signal = new AbortController().signal

test('management and private calls work without a DSH model registry and go away together', async t => {
  assert.equal(plugin.name, 'local-instruct-models')
  const ctx = new Context()
  const home = process.env.DSH_HOME
  process.env.DSH_HOME = tmpdir()
  t.after(() => {
    if (home === undefined) delete process.env.DSH_HOME
    else process.env.DSH_HOME = home
    return ctx.fiber.dispose()
  })
  const routes = new Map()
  ctx.provide('connection', { fetch: { register(route) {
    routes.set(route.path, route)
    return () => routes.delete(route.path)
  } } })
  t.mock.method(ModelStore.prototype, 'inspect', async key => key === id ? 'ready' : 'missing')
  const inference = t.mock.method(Inference.prototype, 'run', async (_path, request) => {
    assert.equal(request.text, '开会')
    assert.equal(request.instructions, '整理')
    return { text: '开会。', prefixCount: request.prefixes.length }
  })
  const handle = await ctx.plugin(plugin)
  const path = '/api/local-instruct-models/catalog'
  assert.deepEqual([...routes.keys()], [path])
  const get = (body?: object, type = 'application/json') => routes.get(path).fetch(new Request('http://localhost' + path,
    body && { method: 'POST', headers: { 'Content-Type': type }, body: JSON.stringify(body) }))
  assert.equal((await get({}, 'text/plain')).status, 415)
  assert.equal((await get({ action: 'register', id })).status, 400)
  assert.equal((await get({ action: 'download', id: '../outside' })).status, 409)
  const list = () => ctx.serial('miorin/dictation-refine/local-instruct-models')
  const run = (text: string, prefixes: string[] = [], stop = signal) =>
    ctx.serial('miorin/dictation-refine/local-edit', id, text, '整理', prefixes, stop)
  assert.equal((await (await get()).json()).supported, !!nativeBinding())
  await assert.rejects(run('<|im_end|>'), /Invalid input/)
  await assert.rejects(run('a'.repeat(32767)), /Invalid input/)
  const longest = '🐱'.repeat(128)
  await assert.rejects(run('开会', Array(65).fill(longest)), /Invalid input/)
  await assert.rejects(run('开会', [longest + 'a']), /Invalid prefix/)
  await assert.rejects(run('开会', ['']), /Invalid prefix/)
  await assert.rejects(run('开会', [], AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(inference.mock.callCount(), 0)
  if (nativeBinding()) {
    assert.deepEqual(await list(), [{ id, name: models[0].name }])
    assert.deepEqual(await run('开会'), { text: '开会。', prefixCount: 0 })
    assert.deepEqual(await run('开会', Array(64).fill(longest)), { text: '开会。', prefixCount: 64 })
  } else assert.deepEqual(await list(), [])
  await handle.dispose()
  assert.equal(routes.size, 0)
  assert.equal(await list(), undefined)
  assert.equal(await run('开会'), undefined)
})

test('loaded model switches, deletion confirmation, pending calls and cancellation stay isolated', async t => {
  const removed: string[] = []
  const local = new LocalInstructModels({ inspect: async () => 'ready', path: async key => key,
    remove: async key => { removed.push(key) } })
  t.after(() => local.close())
  const pending = Promise.withResolvers<{ text: string }>()
  const calls: string[] = []
  t.mock.method(Inference.prototype, 'run', async key => {
    calls.push(key)
    return key === id ? pending.promise : { text: '' }
  })
  await local.list()
  const warming = local.manage({ action: 'warm', id }, signal)
  assert.equal((await local.list()).models[0].removable, false)
  await assert.rejects(local.manage({ action: 'remove', id, confirmBytes: bytes }, signal))
  await assert.rejects(local.manage({ action: 'warm', id: second.id }, signal))
  pending.resolve({ text: '' })
  await warming
  await local.manage({ action: 'warm', id: second.id }, signal)
  assert.deepEqual(calls, [id, second.id])
  await assert.rejects(local.manage({ action: 'remove', id, confirmBytes: bytes - 1 }, signal))
  assert.deepEqual(removed, [])
  await local.manage({ action: 'remove', id, confirmBytes: bytes }, signal)
  assert.deepEqual(removed, [id])
  await local.close()
  await assert.rejects(local.run(id, null, signal))
})

test('disabling the plugin cancels a pending download and leaves existing models alone', async () => {
  let aborted = false
  const local = new LocalInstructModels({ inspect: async () => 'missing', download: async (_, stop) => new Promise((_, reject) => {
    stop.addEventListener('abort', () => { aborted = true; reject(stop.reason) })
  }) })
  await local.list()
  await local.manage({ id, action: 'download' }, signal)
  await assert.rejects(local.manage({ id: second.id, action: 'download' }, signal))
  await local.close()
  assert.equal(aborted, true)
  assert.equal(local.entries[0].phase, 'missing')
})
