import { useEffect, useState } from 'react'
import { Button, IconChevronDownOutlineRegular, Menu, type MenuEntry } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { MODELS_ROUTE, ROUTE, type Action, type Choice, type Models, type Status } from '../contract.ts'
import type { LocaleKey } from './locales.ts'

const POLL_MS = { busy: 400, idle: 3_000 }
const address = (path: string) => new URL(path.slice(1), document.baseURI)

/** With a `body` it is a POST. */
async function request<Answer>(path: string, body?: object): Promise<Answer | null> {
  try {
    const response = await fetch(address(path), {
      cache: 'no-store', credentials: 'same-origin',
      ...body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
    })
    return response.ok ? await response.json() : null
  } catch { return null }
}

const ask = (action?: Action, body: object = {}) =>
  request<Status & { ok?: boolean, url?: string }>(action ? `${ROUTE}/${action}` : ROUTE, action && body)

const keyOf = ({ provider, model }: Choice) => `${provider}/${model}`

/** The model that its sessions begin with. An external agent can be it, too. */
function DefaultModel({ t, models, choose }: { t: (key: LocaleKey) => string, models: Models, choose: (choice: Choice) => void }) {
  const [isOpen, setOpen] = useState(false)
  const chosen = models.chosen && keyOf(models.chosen)
  const items = models.options.flatMap((one, index): MenuEntry[] => [
    ...one.provider === models.options[index - 1]?.provider ? [] : [{ type: 'label' as const, id: `provider:${one.provider}`, text: one.group ?? t('model.agents') }],
    { id: keyOf(one), label: one.name },
  ])
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, lineHeight: '20px' }}>
      <span>{t('model.default')}</span>
      <Menu
        open={isOpen} onClose={() => setOpen(false)} items={items} portal autoFocus minWidthFromAnchor {...chosen && { selectedId: chosen }}
        onSelect={(id) => { setOpen(false); const one = models.options.find((option) => keyOf(option) === id); if (one && id !== chosen) choose({ provider: one.provider, model: one.model }) }}
        anchor={(
          <Button variant="outline" size="sm" data-local-dsh-model={chosen ?? ''} aria-label={t('model.default')} aria-haspopup="menu" aria-expanded={isOpen} onClick={() => setOpen(!isOpen)}>
            {models.options.find((option) => keyOf(option) === chosen)?.name ?? t('model.choose')}<IconChevronDownOutlineRegular />
          </Button>
        )}
      />
    </div>
  )
}

export function LocalDshPage({ t }: { t: (key: LocaleKey) => string }) {
  const [status, setStatus] = useState<Status | null>()
  const [isAsking, setAsking] = useState(false)
  const isBusy = status?.state === 'working' || status?.state === 'stopping'
  useEffect(() => {
    let isOpen = true
    const read = async () => { const next = await ask(); if (isOpen) setStatus(next) }
    void read()
    const timer = setInterval(read, isBusy ? POLL_MS.busy : POLL_MS.idle)
    return () => { isOpen = false; clearInterval(timer) }
  }, [isBusy])

  const [models, setModels] = useState<Models | null>(null)
  const [isRefused, setRefused] = useState(false)
  const isRunning = status?.state === 'running'
  useEffect(() => {
    if (!isRunning) return setModels(null)
    let isOpen = true
    const read = async () => { const next = await request<Models>(MODELS_ROUTE); if (isOpen && next) setModels(next) }
    void read()
    // They come back from its page, where they may have added a provider or an agent.
    window.addEventListener('focus', read)
    return () => { isOpen = false; window.removeEventListener('focus', read) }
  }, [isRunning, status?.model, status?.copying])
  const choose = async (choice: Choice) => {
    const next = await request<Models & { ok: boolean }>(MODELS_ROUTE, choice)
    setRefused(!next?.ok)
    if (next?.ok) setModels(next)
    setStatus(await ask())
  }

  const press = async (action: Action, body?: object) => {
    const answer = await ask(action, body)
    if (action === 'open') { if (answer?.url) window.open(answer.url, '_blank', 'noopener'); return }
    setAsking(false)
    setStatus(await ask() ?? null)
  }
  const act = (action: Action, label: LocaleKey, primary = false) => (
    <Button key={action} variant={primary ? 'primary' : 'outline'} size="sm" data-local-dsh-action={action} onClick={() => void press(action)}>{t(label)}</Button>
  )
  const state = status?.state
  const needsModel = state === 'running' && status?.model !== undefined && status.model !== 'ok'
  const canChoose = isRunning && models !== null && models.options.length > 0
  const buttons = state === undefined || isBusy ? (state === 'working' ? [act('stop', 'remove.no')] : [])
    : state === 'absent' ? [act('install', 'install', true)]
      : state === 'running' ? [act('open', 'open', needsModel), act('restart', 'restart'), act('stop', 'stop')]
        : state === 'stopped' ? [act('start', 'start', true)]
          : [act('start', 'retry', true), ...status?.problem === 'port' ? [act('move', 'move')] : [], ...status?.isUp ? [act('open', 'open'), act('stop', 'stop')] : []]
  const line = status === null ? t('state.unread') : status === undefined ? '' : status.step ? t(`step.${status.step}`) : status.copying ? t('copying') : t(`state.${status.state as Exclude<Status['state'], 'working'>}`)
  const canRemove = state !== undefined && state !== 'absent' && !isBusy
  const small = { margin: 0, fontSize: 13, lineHeight: '20px', color: 'var(--dsw-alias-label-secondary)' }
  return (
    <section data-local-dsh-state={state ?? ''} style={{ display: 'grid', gap: 14, maxWidth: 560, color: 'var(--dsw-alias-label-primary)' }}>
      <h2 style={{ margin: 0, fontSize: 20, lineHeight: '28px', fontWeight: 600 }}>{t('title')}</h2>
      <p style={small}>{t('lead')}</p>
      <p style={small}>{t('copy')}</p>
      <div role="status" style={{ fontSize: 14, lineHeight: '22px', fontWeight: 600 }}>{line}</div>
      {status?.problem && <p role="alert" style={{ ...small, color: 'var(--dsw-alias-state-error-primary)' }}>{t(`problem.${status.problem}`)}</p>}
      {status?.missing && <p role="alert" style={small}>{t('missing')} {status.missing.join(', ')}</p>}
      {needsModel && !(canChoose && status.model === 'none') && <p role="alert" style={small}>{t(`model.${status.model as 'none' | 'login'}`)}</p>}
      {canChoose && <DefaultModel t={t} models={models} choose={(choice) => void choose(choice)} />}
      {canChoose && isRefused && <p role="alert" style={{ ...small, color: 'var(--dsw-alias-state-error-primary)' }}>{t('model.failed')}</p>}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {buttons}
        {canRemove && !isAsking && <Button variant="ghost" size="sm" data-local-dsh-action="ask-remove" onClick={() => setAsking(true)}>{t('remove')}</Button>}
      </div>
      {canRemove && isAsking && (
        <div style={{ display: 'grid', gap: 8 }}>
          <p style={small}>{t('remove.ask')}</p>
          <div style={{ display: 'flex', gap: 8 }}>
            <Button variant="outline" size="sm" data-local-dsh-action="remove" onClick={() => void press('remove', { confirmed: true })}>{t('remove.yes')}</Button>
            <Button variant="ghost" size="sm" onClick={() => setAsking(false)}>{t('remove.no')}</Button>
          </div>
        </div>
      )}
    </section>
  )
}
