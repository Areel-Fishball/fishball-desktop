/** The Local Agents main panel: sessions on the left, the open one on the right; one at a time when narrow. */
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Button, IconAgentsOutlineRegular, IconChevronLeftOutlineRegular, Tag, type MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionSummary } from '@fishball-desktop/contract'
import { SessionList } from './session-list.ts'
import { SessionListPane } from './SessionListPane.tsx'
import { StateMessage } from './StateMessage.tsx'
import { STYLES } from './styles.ts'
import { Timeline } from './Timeline.tsx'
import { AGENT_NAMES, type Translate } from './view-context.ts'

export function LocalAgentsIcon({ size }: { size?: number }) {
  return <IconAgentsOutlineRegular size={size} />
}

function SessionHeader({ t, session, onBack }: { t: Translate; session: SessionSummary; onBack: () => void }) {
  const back = useRef<HTMLButtonElement>(null)
  // In a narrow window the list has just disappeared, and the focused row with it.
  useEffect(() => { if (back.current?.offsetParent) back.current.focus() }, [session.key])
  return (
    <header className="fla-header">
      <Button ref={back} size="sm" className="fla-back" icon={<IconChevronLeftOutlineRegular />} aria-label={t('session.back')} onClick={onBack} />
      <div className="fla-heading">
        <h2 dir="auto">{session.title || t('session.untitled')}</h2>
        <p>{[AGENT_NAMES[session.agent], session.model, session.cwd].filter(Boolean).join(' · ')}</p>
      </div>
      {session.status !== 'unknown' && <Tag tone={session.status === 'live' ? 'success' : 'neutral'}>{t(`session.${session.status}`)}</Tag>}
    </header>
  )
}

export function LocalAgentsPanel({ t }: { t: Translate }) {
  const [list] = useState(() => new SessionList())
  const state = useSyncExternalStore(list.subscribe, list.getSnapshot)
  const [picked, setPicked] = useState<SessionSummary>()
  // Prefer the list's copy, whose title and live state are kept fresh.
  const session = picked && (state.sessions.find((candidate) => candidate.key === picked.key) ?? picked)
  const root = useRef<HTMLElement>(null)
  const labels = useMemo<MarkdownLabels>(() => ({
    code: {
      copyLabel: t('copy'),
      copiedLabel: t('copied'),
      toolbarLabels: { codeLabel: t('code.label'), wrapLabel: t('code.wrap'), unwrapLabel: t('code.unwrap') },
    },
    footnotes: t('footnotes'),
  }), [t])

  const back = () => {
    const key = picked?.key
    setPicked(undefined)
    requestAnimationFrame(() => {
      const rows = [...(root.current?.querySelectorAll<HTMLElement>('[data-row]') ?? [])]
      ;(rows.find((row) => row.dataset['row'] === key) ?? rows[0])?.focus()
    })
  }

  return (
    <section ref={root} className="fla-root" data-fishball-local-agents data-open={session ? '' : undefined} aria-label={t('panel')}>
      <style href="fishball-local-agents" precedence="default">{STYLES}</style>
      <div className="fla-side">
        <header className="fla-title"><h1>{t('panel')}</h1><Tag>{t('readOnly')}</Tag></header>
        <SessionListPane t={t} list={list} state={state} selected={session?.key} onSelect={setPicked} />
      </div>
      <div className="fla-main">
        {session ? (
          <>
            <SessionHeader t={t} session={session} onBack={back} />
            <Timeline key={session.key} session={session} t={t} labels={labels} />
          </>
        ) : <StateMessage title={t('timeline.none')} />}
      </div>
    </section>
  )
}
