/** Agent filter, search, and the paged list with subagents under their parent. */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import {
  IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconCloseFillRegular, IconSearchOutlineRegular, Input, Pill, relativeTime,
  StateDot, Tag,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { AGENT_KINDS, type AgentKind, type SessionSummary } from '@fishball-desktop/contract'
import { toTree, type SessionList, type SessionListState, type SessionNode } from './session-list.ts'
import { StateMessage } from './StateMessage.tsx'
import { dateOf } from './text.ts'
import { AGENT_NAMES, type Translate } from './view-context.ts'

const SEARCH_DELAY_MS = 200

const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path

interface RowProps {
  t: Translate
  selected: string | undefined
  onSelect: (session: SessionSummary) => void
  /** The one row that Tab reaches; arrow keys move between rows. */
  tabStop: string | undefined
  expanded: ReadonlySet<string>
  onExpand: (key: string) => void
  /** A search shows every match, also inside closed parents. */
  expandAll: boolean
}

function SessionRow({ node: { session, children }, nested = false, ...props }: RowProps & { node: SessionNode; nested?: boolean }) {
  const { t, selected, onSelect, tabStop, expanded, onExpand, expandAll } = props
  const { unit, n } = relativeTime(session.updatedAt, Date.now())
  const open = expandAll || expanded.has(session.key)
  return (
    <li>
      <button type="button" className="fla-row" data-row={session.key} tabIndex={tabStop === session.key ? 0 : -1}
        aria-current={selected === session.key || undefined} onClick={() => onSelect(session)}>
        <span className="fla-rowTitle">
          <span dir="auto">{session.title || t('session.untitled')}</span>
          {session.status === 'live' && <span className="fla-live"><StateDot state="done" size={8} />{t('session.live')}</span>}
        </span>
        <span className="fla-rowMeta">
          <span>{AGENT_NAMES[session.agent]}</span>
          {session.cwd && <span className="fla-folder" title={session.cwd}>{folderName(session.cwd)}</span>}
          {!nested && session.parentKey && <Tag>{t('session.subagent')}</Tag>}
          <time dateTime={dateOf(session.updatedAt)?.toISOString()}>{t(`time.${unit}`, { n })}</time>
        </span>
      </button>
      {children.length > 0 && (
        <>
          <button type="button" className="fla-expand" data-row={`${session.key}/children`} tabIndex={-1} aria-expanded={open}
            disabled={expandAll} onClick={() => onExpand(session.key)}>
            {open ? <IconChevronDownOutlineRegular size={12} /> : <IconChevronRightOutlineRegular size={12} />}
            {t('session.subagents', { n: children.length })}
          </button>
          {open && <ul className="fla-nested">{children.map((child) => <SessionRow key={child.session.key} {...props} node={child} nested />)}</ul>}
        </>
      )}
    </li>
  )
}

/** Up, Down, Home and End move through the visible rows. */
function moveFocus(event: KeyboardEvent<HTMLElement>): void {
  const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[data-row]:not(:disabled)')]
  const at = rows.indexOf(document.activeElement as HTMLButtonElement)
  const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: rows.length - 1 }[event.key]
  if (at < 0 || next === undefined) return
  event.preventDefault()
  rows[next]?.focus()
}

/** Loads the next page when it comes into view. */
function LoadMore({ t, state, load }: { t: Translate; state: SessionListState['more']; load: () => void }) {
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (state !== 'idle') return
    const observer = new IntersectionObserver((entries) => { if (entries.some((entry) => entry.isIntersecting)) load() })
    observer.observe(button.current!)
    return () => observer.disconnect()
  }, [state, load])
  const label = ({ idle: 'list.more', loading: 'list.moreLoading', error: 'list.moreError', none: 'list.more' } as const)[state]
  return <button ref={button} type="button" className="fla-more" aria-disabled={state === 'loading'} onClick={load}>{t(label)}</button>
}

function EmptyList({ t, state: { query, settled } }: { t: Translate; state: SessionListState }) {
  if (!settled) return <StateMessage busy title={t('list.scanning')} />
  if (query.q) return <StateMessage title={t('list.noMatch')} hint={t('list.noMatch.hint')} />
  if (!query.agent) return <StateMessage title={t('list.empty')} hint={t('list.empty.hint')} />
  const agent = AGENT_NAMES[query.agent]
  return <StateMessage title={t('list.noAgent', { agent })} hint={t('list.noAgent.hint', { agent })} />
}

export function SessionListPane({ t, list, state, selected, onSelect }: {
  t: Translate
  list: SessionList
  state: SessionListState
  selected: string | undefined
  onSelect: (session: SessionSummary) => void
}) {
  const [agent, setAgent] = useState<AgentKind>()
  const [text, setText] = useState('')
  const [q, setQ] = useState('')
  const search = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const timer = setTimeout(() => setQ(text.trim()), SEARCH_DELAY_MS)
    return () => clearTimeout(timer)
  }, [text])
  useEffect(() => {
    void list.search({ agent, q })
    return list.stop
  }, [list, agent, q])

  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const onExpand = (key: string) => setExpanded((current) => {
    const next = new Set(current)
    if (!next.delete(key)) next.add(key)
    return next
  })
  const tree = useMemo(() => toTree(state.sessions), [state.sessions])
  const [focused, setFocused] = useState<string>()
  // A row inside a closed parent is not on the page, so only top-level rows can be the fallback.
  const tabStop = [focused, selected].find((key) => tree.some((node) => node.session.key === key)) ?? tree[0]?.session.key

  return (
    <div className="fla-list">
      <div className="fla-search" role="search">
        <Input ref={search} icon={<IconSearchOutlineRegular size={14} />} placeholder={t('search.placeholder')} aria-label={t('search.placeholder')} value={text}
          onChange={(event) => setText(event.currentTarget.value)} />
        {text && (
          <button type="button" aria-label={t('search.clear')} onClick={() => {
            setText('')
            search.current?.focus()
          }}><IconCloseFillRegular size={14} /></button>
        )}
      </div>
      <div className="fla-filter" role="group" aria-label={t('filter.label')}>
        {([undefined, ...AGENT_KINDS] as const).map((kind) => (
          <Pill key={kind ?? 'all'} active={agent === kind} aria-pressed={agent === kind} onClick={() => setAgent(kind)}>
            {kind ? AGENT_NAMES[kind] : t('filter.all')}
          </Pill>
        ))}
      </div>
      <nav className="fla-rows" aria-label={t('list.label')} aria-busy={state.busy} onKeyDown={moveFocus}
        onFocus={(event) => setFocused(event.target.dataset['row'])}>
        {state.phase === 'loading' && <StateMessage busy title={t('list.loading')} />}
        {state.phase === 'error' && <StateMessage alert title={t('list.error')} action={t('retry')} onAction={() => void list.search({ agent, q })} />}
        {state.phase === 'ready' && tree.length === 0 && <EmptyList t={t} state={state} />}
        {tree.length > 0 && (
          <ul>
            {tree.map((node) => (
              <SessionRow key={node.session.key} node={node} t={t} selected={selected} onSelect={onSelect} tabStop={tabStop}
                expanded={expanded} onExpand={onExpand} expandAll={Boolean(state.query.q)} />
            ))}
          </ul>
        )}
        {state.more !== 'none' && <LoadMore t={t} state={state.more} load={list.loadMore} />}
      </nav>
    </div>
  )
}
