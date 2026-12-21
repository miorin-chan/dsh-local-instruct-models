import { useEffect, useRef, useState } from 'react'
import type { TranslateNS } from '@deepseek-ai/dsh-client-ui-slots/client'
import { KnobRow, KnobsPanel, KNOBS_DANGER_CLASS } from '@miorin/dsh-plugin-knobs-ui'
import type { LocalEntry } from '../lib/catalog.js'
export type UI = typeof import('@deepseek-ai/dsh-client-ui-primitives')

type Catalog = { supported: boolean; models: LocalEntry[] }
type Command = { action: 'download' | 'cancel' | 'warm'; id: string } | { action: 'remove'; id: string; confirmBytes: number }
type Props = {
  t: TranslateNS<'dsh-local-instruct-models'>
}

const states = {
  missing: 'localMissing', checking: 'localChecking', downloading: 'localDownloading', ready: 'localReady',
  failed: 'localFailed', invalid: 'localInvalid', removing: 'localRemoving',
} as const satisfies Record<LocalEntry['phase'], string>

function isCatalog(data: unknown): data is Catalog {
  const catalog = data as Partial<Catalog> | null
  return typeof catalog?.supported === 'boolean' && Array.isArray(catalog.models) && catalog.models.every(entry =>
    typeof entry?.id === 'string' && !!entry.id && typeof entry.name === 'string' && !!entry.name
    && Number.isSafeInteger(entry.bytes) && entry.bytes > 0 && Number.isSafeInteger(entry.received) && entry.received >= 0
    && typeof entry.warm === 'boolean' && typeof entry.removable === 'boolean' && typeof entry.phase === 'string' && Object.hasOwn(states, entry.phase))
}

function running({ phase }: LocalEntry) {
  return phase === 'checking' || phase === 'downloading' || phase === 'removing'
}

function size(bytes: number) {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`
  return `${+(bytes / 1e6).toFixed(1)} MB`
}

function useLocalInstructModels() {
  const [catalog, setCatalog] = useState<Catalog>()
  const [pending, setPending] = useState<Command>()
  const [failed, setFailed] = useState(false)
  const current = useRef<{ controller: AbortController; writing: boolean } | undefined>(undefined)
  async function refresh(command?: Command) {
    // A progress read can be superseded by a click. Never resubmit or interrupt a write.
    if (current.current?.writing) return
    current.current?.controller.abort()
    const controller = new AbortController()
    current.current = { controller, writing: !!command }
    setPending(command)
    try {
      const response = await fetch(new URL('api/local-instruct-models/catalog', document.baseURI), {
        cache: 'no-store', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]),
        ...(command && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command) }),
      })
      if (!response.ok) throw response
      const data: unknown = await response.json()
      if (!isCatalog(data)) throw new Error('Invalid local model catalog')
      if (!controller.signal.aborted) { setCatalog(data); setFailed(false) }
    } catch {
      if (!controller.signal.aborted) setFailed(true)
    } finally {
      if (!controller.signal.aborted) { current.current = undefined; setPending(undefined) }
    }
  }
  useEffect(() => {
    void refresh()
    const onFocus = () => { if (!current.current) void refresh() }
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
      current.current?.controller.abort()
    }
  }, [])
  useEffect(() => {
    if (!catalog || pending || failed) return
    const transferring = catalog.models.some(running)
    // The host can evict a warm model or finish a request while this page is open.
    if (!transferring && !catalog.models.some(m => m.warm || (m.phase === 'ready' && !m.removable))) return
    const timer = setTimeout(() => void refresh(), transferring ? 600 : 10000)
    return () => clearTimeout(timer)
  }, [catalog, pending, failed])
  return { catalog, pending, failed, refresh }
}

const styles = `
.lim-models .knobs-control { flex-wrap: wrap }
.lim-models .knobs-title { overflow-wrap: anywhere }
.lim-models .lim-remove { width: 28px; padding: 0 }
.lim-models progress { display: block; width: min(240px, 100%); height: 6px; margin-top: 4px; accent-color: var(--dsw-alias-brand-primary) }
.lim-remove-modal[role=dialog] { max-height: 100% }
.lim-remove-modal .lim-remove-content { min-height: 0; overflow: auto; overflow-wrap: anywhere }
.lim-remove-modal .lim-remove-confirm {
  --dsw-alias-button-primary-fill: var(--dsw-alias-state-error-primary);
  --dsw-alias-button-primary-hover: color-mix(in srgb, var(--dsw-alias-state-error-primary) 90%, var(--dsw-alias-label-primary));
}
`

export function createLocalInstructModels({ Button, IconDownloadOutlineRegular, IconTrashOutlineRegular, Modal, StateDot, Tag, Tooltip }: UI) {
  return function LocalInstructModels({ t }: Props) {
    return <KnobsPanel scope="dsh-local-instruct-models" className="lim-models" styles={styles} heading={t('local')}>
      <Rows t={t} />
    </KnobsPanel>
  }

  function Rows({ t }: Props) {
    const { catalog, pending, failed, refresh } = useLocalInstructModels()
    const [confirm, setConfirm] = useState<LocalEntry>()
    const close = () => setConfirm(undefined)
    if (failed) return <KnobRow title={t('local')} feedback={{ tone: 'alert', text: t('localError') }}
      control={<Button size="sm" variant="outline" onClick={() => void refresh()}>{t('retry')}</Button>} />
    if (!catalog) return <progress aria-label={t('modelsLoading')} />
    if (!catalog.supported || !catalog.models.length) return <KnobRow title={t('local')}
      feedback={{ tone: 'alert', text: t(catalog.supported ? 'modelsFailed' : 'localUnsupported') }} />

    const busy = !!pending || catalog.models.some(running)
    const removable = (entry: LocalEntry) => entry.phase === 'ready' && entry.removable
    const canRemove = confirm && catalog.models.some(m => m.id === confirm.id && m.bytes === confirm.bytes && removable(m))
    return <>
      {catalog.models.map(entry => {
        const { id, name, phase, bytes, received } = entry
        const action = pending?.id === id ? pending.action : undefined
        const loading = action === 'warm'
        const waiting = running(entry) || !!action
        const progress = phase === 'downloading' ? Math.min(1, received / bytes) : undefined
        const status = loading ? t('localLoading') : action === 'remove' ? t('localRemoving') : action === 'download' ? t('localDownloading')
          : progress !== undefined ? `${Math.floor(100 * progress)}% · ${size(received)} / ${size(bytes)}` : t(states[phase])
        const description = [progress === undefined && size(bytes), status].filter(Boolean).join(' · ')
        const button = phase === 'downloading' ? <Button size="sm" variant="outline" disabled={!!pending}
          onClick={() => void refresh({ action: 'cancel', id })}>{t('localCancel')}</Button>
          : waiting || phase === 'invalid' ? null : phase !== 'ready' ? <Button size="sm" variant="outline" disabled={busy}
            icon={<IconDownloadOutlineRegular size={16} aria-hidden />} onClick={() => void refresh({ action: 'download', id })}>
            {t('localDownload')}</Button>
          : !entry.warm ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void refresh({ action: 'warm', id })}>{t('warm')}</Button> : null
        const remove = !waiting && removable(entry) && <Tooltip label={t('localRemove')} side="top" portal>
          <Button size="sm" variant="outline" className={`lim-remove ${KNOBS_DANGER_CLASS}`} disabled={busy}
            aria-label={`${t('localRemove')} ${name}`} aria-haspopup="dialog" icon={<IconTrashOutlineRegular size={16} aria-hidden />}
            onClick={() => setConfirm(entry)} />
        </Tooltip>
        return <KnobRow key={id} role="group" aria-label={name} data-lim-model={id} wrap="wide" title={name}
          indicator={<><StateDot state={waiting ? 'ongoing' : phase === 'ready' ? 'done' : phase === 'missing' ? 'idle' : 'error'} />
            {entry.warm && <Tag tone="success">{t('warmed')}</Tag>}</>}
          description={description} extraCopy={waiting && <progress aria-label={`${name} · ${status}`} max={1} value={progress} />}
          control={button || remove ? <>{remove}{button}</> : undefined} />
      })}
      {confirm && <Modal open tone="warning" onClose={close} title={t('localRemove')} closeLabel={t('cancel')}
        className="lim-remove-modal" contentClassName="lim-remove-content"
        description={canRemove ? t('localQuestion', { name: confirm.name, size: size(confirm.bytes) }) : t('localError')}
        footer={<>
          <Button variant="outline" data-modal-autofocus onClick={close}>{t('cancel')}</Button>
          <Button variant="primary" className="lim-remove-confirm" disabled={!canRemove || busy}
            onClick={() => { close(); void refresh({ action: 'remove', id: confirm.id, confirmBytes: confirm.bytes }) }}>{t('localRemove')}</Button>
        </>} />}
    </>
  }
}
