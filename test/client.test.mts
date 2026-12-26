import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { assertEightLocaleParity, createTestContext, loadClientBundle } from '@miorin/dsh-plugin-test-kit'

const name = '@miorin/dsh-local-instruct-models'
const namespace = 'dsh-local-instruct-models'
const slot = 'plugins.bundle.config'
const bundleUrl = new URL('../client.js', import.meta.url)
const read = (file: string) => readFile(new URL('../' + file, import.meta.url), 'utf8')
const code = await read('client.js')

function mount(available: boolean) {
  const bundle = loadClientBundle(bundleUrl, {
    expectedId: name,
    ...(available
      ? { primitives: {} }
      : {
        modules: {
          get '@deepseek-ai/dsh-client-ui-primitives'() {
            throw new Error('Missing UI primitives')
          },
        },
      }),
  })
  const ctx = createTestContext()
  bundle.plugin.apply(ctx)
  const entry = ctx.slots.require(slot)
  assert.equal(entry.options.name, slot)
  assert.equal(entry.options.key, name)
  assert.equal(entry.options.locale, namespace)
  return {
    labels: ctx.locale.getNamespace(namespace)!,
    view: entry.component,
    dispose() {
      ctx.disposeSync()
      ctx.assertClean()
    },
  }
}

test('the model manager is scoped to its own detail page and unloads cleanly', () => {
  const { labels, view, dispose } = mount(true)
  const t = (key: string) => labels.en[key]
  assert.equal(view({ view: 'list', t }), null)
  assert.equal(typeof view({ view: 'page', t })?.type, 'function')
  assert.match(code, /api\/local-instruct-models\/catalog/)
  assert.doesNotMatch(code, /api\/dictation-refine|api\/speech-to-text/)
  dispose()
})

test('an unavailable shell control module gives a localized message', () => {
  const { labels, view, dispose } = mount(false)
  const page = view({ view: 'page', t: key => labels.zh[key] })!
  assert.equal(page.props.role, 'alert')
  assert.equal(page.props.children, labels.zh.incompatible)
  dispose()
})

test('all locales identify the model and file size before deletion, and the detail pages link the guide', async () => {
  const { labels, dispose } = mount(true)
  assertEightLocaleParity(labels)
  for (const [language, messages] of Object.entries(labels)) {
    assert.match(messages.localQuestion, /\{name\}/)
    assert.match(messages.localQuestion, /\{size\}/)
    const { meta } = JSON.parse(await read(`locale/${language}.json`))
    assert.equal(meta.title, messages.local)
    const detail = language === 'en' ? 'docs/DETAIL.md' : language === 'zh' ? 'docs/DETAIL.zh.md' : undefined
    assert.equal(meta.detail, detail, language)
    if (detail !== undefined) {
      assert.ok((await read(detail)).includes(`https://github.com/miorin-chan/${namespace}/blob/main/README`), language)
    }
    assert.match(meta.description, /Hugging Face/, language)
    assert.doesNotMatch(`${meta.description} ${messages.local}`, /Qwen · Local|DSH text tasks|DSH 文本任务/)
    if (language === 'zh') assert.equal(messages.local, '本地指令模型')
    if (language === 'en') assert.equal(messages.local, 'Local Instruct Models')
  }
  dispose()
})
