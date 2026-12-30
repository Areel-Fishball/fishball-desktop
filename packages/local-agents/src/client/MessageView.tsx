/** One message of the timeline. All of its content is untrusted. */
import { memo, type ReactNode } from 'react'
import {
  CodeBlock, DisclosureRow, IconTerminalOutlineRegular, IconThinkOutlineRegular, Tag, UserMessageBubble, type TagTone,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { Block, Message } from '@fishball-desktop/contract'
import { SafeMarkdown } from './SafeMarkdown.tsx'
import { clip, dateOf, hideHunkNumbers, inputText, PLAIN_CHARS, sizeLabel, stripAnsi, summaryOf } from './text.ts'
import { AGENT_NAMES, useOpened, useView } from './view-context.ts'

type ToolBlock = Extract<Block, { type: 'tool' }>

const TOOL_TONE: Record<ToolBlock['state'], TagTone> = { running: 'info', ok: 'success', error: 'danger' }

/** Draw a long text in part until the user asks for all of it. */
function Clipped({ id, text, children }: { id: string; text: string; children: (text: string) => ReactNode }) {
  const { t } = useView()
  const [all, showAll] = useOpened(`${id}/all`)
  const start = clip(text)
  if (all && text.length > PLAIN_CHARS) return <pre className="fla-plain" tabIndex={0}>{text}</pre>
  return (
    <>
      {children(all ? text : start)}
      {!all && start.length < text.length && (
        <button type="button" className="fla-link" onClick={showAll}>{t('showAll', { size: sizeLabel(text.length) })}</button>
      )}
    </>
  )
}

function Code({ id, code, lang }: { id: string; code: string; lang?: string | undefined }) {
  const { labels: { code: labels } } = useView()
  return (
    <Clipped id={id} text={code}>
      {(text) => (
        <CodeBlock code={text} lang={lang} copyLabel={labels.copyLabel} copiedLabel={labels.copiedLabel}
          toolbarLabels={labels.toolbarLabels} className="fla-code" />
      )}
    </Clipped>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="fla-section" aria-label={title}>
      <h4>{title}</h4>
      {children}
    </section>
  )
}

function ToolCard({ id, block }: { id: string; block: ToolBlock }) {
  const { t, live, agent } = useView()
  const [open, toggle] = useOpened(id)
  const input = open ? inputText(block.input) : undefined
  const output = open ? stripAnsi(block.output ?? '') : ''
  return (
    <DisclosureRow
      className="fla-card"
      icon={<IconTerminalOutlineRegular />}
      title={block.name}
      open={open}
      expandable
      expandOnRowClick
      keepContentWhenOpen
      // An old session can end in the middle of a call; do not animate that forever.
      running={live && block.state === 'running'}
      onToggle={toggle}
      contentClassName="fla-cardText"
      contentLayoutClassName="fla-cardLine"
      titleClassName="fla-cardTitle"
      collapsedContent={(
        <>
          <span className="fla-summary">{summaryOf(block.input)}</span>
          <Tag tone={TOOL_TONE[block.state]}>{t(`tool.${block.state}`)}</Tag>
        </>
      )}
    >
      <div className="fla-cardBody">
        {input && <Section title={t('tool.input')}><Code id={`${id}/in`} {...input} /></Section>}
        {block.diffs && block.diffs.length > 0 && (
          <Section title={t('tool.changes')}>
            {block.diffs.map((diff, index) => (
              <div key={index}>
                <div className="fla-path">{diff.path}</div>
                <Code id={`${id}/diff${index}`} code={agent === 'dsh' ? hideHunkNumbers(diff.unified) : diff.unified} lang="diff" />
              </div>
            ))}
          </Section>
        )}
        {(output || block.state !== 'running') && (
          <Section title={t('tool.output')}>
            {output ? <Code id={`${id}/out`} code={output} /> : <p className="fla-muted">{t('tool.noOutput')}</p>}
          </Section>
        )}
      </div>
    </DisclosureRow>
  )
}

function Thinking({ id, text }: { id: string; text: string }) {
  const { t } = useView()
  const [open, toggle] = useOpened(id)
  return (
    <DisclosureRow icon={<IconThinkOutlineRegular />} title={t('thinking')} open={open} expandable expandOnRowClick onToggle={toggle}>
      <div className="fla-thinking"><Clipped id={id} text={text}>{(part) => <SafeMarkdown text={part} />}</Clipped></div>
    </DisclosureRow>
  )
}

function BlockView({ id, block, role }: { id: string; block: Block; role: Message['role'] }) {
  switch (block.type) {
    case 'text':
      if (role !== 'user') return <Clipped id={id} text={block.text}>{(text) => <SafeMarkdown text={text} />}</Clipped>
      // Prompts keep their exact text, as in DSH's own chat.
      return <UserMessageBubble className="fla-bubble"><Clipped id={id} text={block.text}>{(text) => text}</Clipped></UserMessageBubble>
    case 'thinking':
      return <Thinking id={id} text={block.text} />
    case 'tool':
      return <ToolCard id={id} block={block} />
    case 'notice':
      return <div className="fla-notice" role="note"><Clipped id={id} text={block.text}>{(text) => text}</Clipped></div>
    default:
      // A newer adapter may send a block this viewer does not know.
      return null
  }
}

export const MessageView = memo(function MessageView({ message, heading, time }: {
  message: Message
  /** Name the sender: it differs from the previous message's. */
  heading: boolean
  time: Intl.DateTimeFormat
}) {
  const { t, agent } = useView()
  const sender = message.role === 'assistant' ? AGENT_NAMES[agent] : t(`role.${message.role}`)
  const date = dateOf(message.at)
  return (
    <article className="fla-message" data-role={message.role} data-message={message.id} aria-label={sender}>
      {heading && message.blocks.some((block) => block.type !== 'notice') && (
        <header>
          <span>{sender}</span>
          {date && <time dateTime={date.toISOString()}>{time.format(date)}</time>}
        </header>
      )}
      {message.blocks.map((block, index) => {
        const id = `${message.id}/${block.type === 'tool' ? block.callId : index}`
        return <BlockView key={id} id={id} block={block} role={message.role} />
      })}
    </article>
  )
})
