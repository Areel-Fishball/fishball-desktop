import { useEffect, useState } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { ROUTE, type Action, type Status } from '../contract.ts'
import type { LocaleKey } from './locales.ts'

const POLL_MS = { busy: 400, idle: 3_000 }
const address = (path: string) => new URL(path.slice(1), document.baseURI)

async function ask(action?: Action, body: object = {}): Promise<(Status & { ok?: boolean, url?: string }) | null> {
  try {
    const response = await fetch(address(action ? `${ROUTE}/${action}` : ROUTE), {
      cache: 'no-store', credentials: 'same-origin',
      ...action && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
    })
    return response.ok ? await response.json() : null
  } catch { return null }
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
  const buttons = state === undefined || isBusy ? (state === 'working' ? [act('stop', 'remove.no')] : [])
    : state === 'absent' ? [act('install', 'install', true)]
      : state === 'running' ? [act('open', 'open', needsModel), act('restart', 'restart'), act('stop', 'stop')]
        : state === 'stopped' ? [act('start', 'start', true)]
          : [act('start', 'retry', true), ...status?.problem === 'port' ? [act('move', 'move')] : [], ...status?.isUp ? [act('open', 'open'), act('stop', 'stop')] : []]
  const line = status === null ? t('state.unread') : status === undefined ? '' : status.step ? t(`step.${status.step}`) : t(`state.${status.state as Exclude<Status['state'], 'working'>}`)
  const canRemove = state !== undefined && state !== 'absent' && !isBusy
  const small = { margin: 0, fontSize: 13, lineHeight: '20px', color: 'var(--dsw-alias-label-secondary)' }
  return (
    <section data-local-dsh-state={state ?? ''} style={{ display: 'grid', gap: 14, maxWidth: 560, color: 'var(--dsw-alias-label-primary)' }}>
      <h2 style={{ margin: 0, fontSize: 20, lineHeight: '28px', fontWeight: 600 }}>{t('title')}</h2>
      <p style={small}>{t('lead')}</p>
      <p style={small}>{t('models')}</p>
      <div role="status" style={{ fontSize: 14, lineHeight: '22px', fontWeight: 600 }}>{line}</div>
      {status?.problem && <p role="alert" style={{ ...small, color: 'var(--dsw-alias-state-error-primary)' }}>{t(`problem.${status.problem}`)}</p>}
      {needsModel && <p role="alert" style={small}>{t(`model.${status.model as 'none' | 'login'}`)}</p>}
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
