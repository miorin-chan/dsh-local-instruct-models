import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const require = createRequire(import.meta.url)
const name = '@miorin/dsh-local-instruct-models'
const namespace = 'dsh-local-instruct-models'
const slot = 'plugins.bundle.config'
const read = (file: string) => readFile(new URL('../' + file, import.meta.url), 'utf8')
const code = await read('client.js')

type Messages = Record<string, Record<string, string>>
type View = (props: { view: string; t: (key: string) => string }) => { type: unknown; props: Record<string, unknown> } | null
function mount(available: boolean) {
  const entries: { id: string; factory(load: (id: string) => unknown): { apply(ctx: unknown): void } }[] = []
  runInNewContext(code, { window: { __ModuleLoader__: { load: (entry: typeof entries[number]) => entries.push(entry) } } })
  assert.deepEqual(entries.map(item => item.id), [name])
  const plugin = entries[0].factory(id => {
    if (id === '@deepseek-ai/dsh-client-ui-primitives') {
      if (!available) throw new Error('Missing UI primitives')
      return {}
    }
    return require(id)
  })
  const effects: (() => void)[] = []
  const texts = new Map<string, Messages>()
  const views = new Map<string, View>()
  const install = (effect: () => () => void) => effects.push(effect())
  plugin.apply({
    effect: install,
    locale: { register(key: string, messages: Messages) {
      texts.set(key, messages)
      return () => texts.delete(key)
    } },
    slots: {
      inject(key: string, effect: () => () => void) { assert.equal(key, slot); install(effect) },
      register(entry: { key: string; name: string; locale: string }, render: View) {
        assert.equal(entry.name, slot)
        assert.equal(entry.locale, namespace)
        views.set(entry.key, render)
        return () => views.delete(entry.key)
      },
    },
  })
  return { labels: texts.get(namespace)!, view: views.get(name)!, dispose() {
    while (effects.length) effects.pop()!()
    assert.equal(views.size + texts.size, 0)
  } }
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
  assert.equal(Object.keys(labels).length, 8)
  for (const [language, messages] of Object.entries(labels)) {
    assert.deepEqual(Object.keys(messages).sort(), Object.keys(labels.en).sort())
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
