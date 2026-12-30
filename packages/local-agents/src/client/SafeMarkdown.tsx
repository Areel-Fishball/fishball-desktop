/**
 * DSH's Markdown renderer, made safe for transcripts.
 *
 * DSH already shows raw HTML as text and drops script links. It does load remote images, though, and
 * has no switch for that. The image's trigger props are spread onto the `<img>` after its own, so we use
 * them to take `src` away before the element exists. This depends on DSH's code: the browser test
 * `hostile content` fails if an upgrade changes it.
 */
import { useMemo, type HTMLAttributes, type ImgHTMLAttributes, type MouseEvent, type ReactNode } from 'react'
import { MarkdownDelegateProvider, MarkdownText, type MarkdownDelegate } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { isSafeLink } from './text.ts'
import { useView } from './view-context.ts'

const NO_IMAGE: ImgHTMLAttributes<HTMLImageElement> = { src: undefined, srcSet: undefined, className: 'fla-image' }

function stopUnsafeLink(event: MouseEvent<HTMLElement>): void {
  const link = (event.target as Element).closest('a')
  if (link && !isSafeLink(link.href)) event.preventDefault()
}

/** Put this once around everything that shows transcript content. */
export function SafeContent({ children }: { children: ReactNode }) {
  const { t } = useView()
  const triggerProps = useMemo<MarkdownDelegate['getTriggerProps']>(() => (target) =>
    target.kind === 'image' ? ({ ...NO_IMAGE, title: t('imageBlocked', { url: target.url }) } as HTMLAttributes<HTMLElement>) : {}, [t])
  return (
    <div className="fla-safe" onClickCapture={stopUnsafeLink} onAuxClickCapture={stopUnsafeLink}>
      <MarkdownDelegateProvider getTriggerProps={triggerProps}>{children}</MarkdownDelegateProvider>
    </div>
  )
}

export function SafeMarkdown({ text }: { text: string }) {
  const { labels } = useView()
  return <MarkdownText text={text} labels={labels} />
}
