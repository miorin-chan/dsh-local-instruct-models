import { createElement } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-locale/client'
import type {} from '@deepseek-ai/dsh-client-ui-plugin-manager/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import { createLocalInstructModels, type UI } from './local.js'
import { LABELS } from './labels.js'

const NS = 'dsh-local-instruct-models'
const name = 'plugins.bundle.config'
export const inject = ['locale', 'slots']

export function apply(ctx: Context) {
  let ui: UI | undefined
  try { ui = require('@deepseek-ai/dsh-client-ui-primitives') } catch { /* Older shells can still use downloaded models. */ }
  const Models = ui && createLocalInstructModels(ui)
  ctx.effect(() => ctx.locale.register(NS, LABELS))
  ctx.slots.inject(name, () => ctx.slots.register({ name, key: '@miorin/dsh-local-instruct-models', locale: NS }, props => {
    if (props.view !== 'page') return null
    return Models ? createElement(Models, { t: props.t }) : createElement('p', { role: 'alert' }, props.t('incompatible'))
  }))
}
