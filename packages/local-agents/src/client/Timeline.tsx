/** The open session. Mount it with the session key as its React key: one instance never shows two sessions. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type FocusEvent } from 'react'
import { Virtualizer, type VirtualizerHandle } from 'virtua'
import { Button, IconChevronDownOutlineRegular, type MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionSummary } from '@fishball-desktop/contract'
import { MessageView } from './MessageView.tsx'
import { SafeContent } from './SafeMarkdown.tsx'
import { StateMessage } from './StateMessage.tsx'
import { Transcript } from './transcript.ts'
import { ViewContext, type Translate, type ViewContextValue } from './view-context.ts'

/** Height of the row above the messages. It is fixed so that its text can change without moving them. */
const TOP_PX = 40
const LOAD_OLDER_PX = 800
const AT_BOTTOM_PX = 40

export function Timeline({ session, t, labels }: { session: SessionSummary; t: Translate; labels: MarkdownLabels }) {
  const [transcript] = useState(() => new Transcript(session.key))
  const { phase, messages: all, prepended, older, connection } = useSyncExternalStore(transcript.subscribe, transcript.getSnapshot)
  const messages = useMemo(() => all.filter((message) => message.blocks.length > 0), [all])
  useEffect(() => {
    transcript.start()
    return transcript.stop
  }, [transcript])

  const scroller = useRef<HTMLDivElement>(null)
  const list = useRef<VirtualizerHandle>(null)
  /** Stay at the newest message. Only the user's own scrolling turns this off. */
  const [following, setFollowing] = useState(true)
  const follow = useRef(true)
  const lastTop = useRef(0)

  const setFollow = useCallback((value: boolean) => {
    follow.current = value
    setFollowing(value)
  }, [])
  const atBottom = () => {
    const element = scroller.current
    return !element || element.scrollHeight - element.scrollTop - element.clientHeight < AT_BOTTOM_PX
  }
  const pin = useCallback(() => {
    const element = scroller.current
    if (element && follow.current) element.scrollTop = element.scrollHeight
  }, [])
  const maybeLoadOlder = useCallback(() => {
    // After a failure the user decides when to try again.
    if (transcript.getSnapshot().older === 'idle' && (scroller.current?.scrollTop ?? Infinity) < LOAD_OLDER_PX) void transcript.loadOlder()
  }, [transcript])

  const onScroll = useCallback(() => {
    const top = scroller.current?.scrollTop ?? 0
    if (atBottom()) setFollow(true)
    else if (top < lastTop.current) setFollow(false)
    lastTop.current = top
    maybeLoadOlder()
  }, [maybeLoadOlder, setFollow])

  // A reload starts at the newest message again.
  useLayoutEffect(() => { if (phase === 'loading') setFollow(true) }, [phase, setFollow])
  useLayoutEffect(() => {
    pin()
    // A first page shorter than the window cannot be scrolled, so look for more here too.
    const frame = requestAnimationFrame(maybeLoadOlder)
    return () => cancelAnimationFrame(frame)
  }, [messages, pin, maybeLoadOlder])

  const [opened] = useState(() => new Map<string, boolean>())
  const onToggle = useCallback(() => {
    // Opening the last card must not scroll its title away.
    follow.current = false
    setTimeout(() => setFollow(atBottom()), 100)
  }, [setFollow])
  const live = session.status === 'live'
  const view = useMemo<ViewContextValue>(() => ({ t, labels, agent: session.agent, live, opened, onToggle }), [t, labels, session.agent, live, opened, onToggle])
  const time = useMemo(() => new Intl.DateTimeFormat(t('dateLocale'), { dateStyle: 'medium', timeStyle: 'short' }), [t])

  /** The row with keyboard focus stays on the page, or scrolling would lose the user's place. */
  const [focused, setFocused] = useState<string>()
  const keep = useMemo(() => {
    const index = focused === undefined ? -1 : messages.findIndex((message) => message.id === focused)
    return index < 0 ? [] : [index]
  }, [focused, messages])
  const onFocus = (event: FocusEvent) => setFocused(event.target.closest<HTMLElement>('[data-message]')?.dataset['message'])

  if (phase === 'loading') return <StateMessage busy title={t('timeline.loading')} />
  if (phase === 'missing') return <StateMessage alert title={t('timeline.missing')} />
  if (phase === 'error') return <StateMessage alert title={t('timeline.error')} action={t('retry')} onAction={transcript.start} />

  return (
    <div className="fla-timeline">
      <div ref={scroller} className="fla-scroll" data-fla-scroll tabIndex={0} role="feed" aria-label={t('timeline.label')}
        aria-busy={older === 'loading'} onFocus={onFocus}>
        <div className="fla-top" style={{ height: TOP_PX }}>
          {older === 'loading' && t('timeline.olderLoading')}
          {older === 'error' && <button type="button" className="fla-link" onClick={() => void transcript.loadOlder()}>{t('timeline.olderError')}</button>}
          {older === 'none' && messages.length > 0 && t('timeline.start')}
        </div>
        {messages.length === 0 && older === 'none' && <StateMessage title={t('timeline.empty')} />}
        <ViewContext.Provider value={view}>
          <SafeContent>
            <Virtualizer ref={list} scrollRef={scroller} startMargin={TOP_PX} shift={prepended} data={messages} keepMounted={keep}
              bufferSize={600} onScroll={onScroll} onResize={pin}>
              {(message, index) => (
                <MessageView key={message.id} message={message} heading={messages[index - 1]?.role !== message.role} time={time} />
              )}
            </Virtualizer>
          </SafeContent>
        </ViewContext.Provider>
      </div>
      <div className="fla-float">
        {connection === 'failed' && (
          <span className="fla-toast" role="alert">
            {t('timeline.updatesFailed')} <button type="button" className="fla-link" onClick={transcript.resume}>{t('retry')}</button>
          </span>
        )}
        {connection === 'retrying' && <span className="fla-toast" role="status">{t('timeline.reconnecting')}</span>}
        {!following && (
          <Button variant="outline" size="sm" className="fla-latest" icon={<IconChevronDownOutlineRegular />} onClick={() => {
            setFollow(true)
            pin()
            scroller.current?.focus({ preventScroll: true })
          }}>
            {t('timeline.latest')}
          </Button>
        )}
      </div>
    </div>
  )
}
