/** What every message needs from the panel around it. */
import { createContext, useCallback, useContext, useState } from 'react'
import type { MarkdownLabels } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { AgentKind } from '@fishball-desktop/contract'
import type { LocaleKey } from './locales.ts'

export type Translate = (key: LocaleKey, params?: Record<string, unknown>) => string

/** Product names, the same in every language. */
export const AGENT_NAMES: Record<AgentKind, string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  dsh: 'DSH',
  antigravity: 'Antigravity',
}

export interface ViewContextValue {
  t: Translate
  /** Stable per language: a new object makes every Markdown block parse again. */
  labels: MarkdownLabels
  agent: AgentKind
  live: boolean
  /** What the user opened. Rows leave the page when scrolled away, so they cannot remember it themselves. */
  opened: Map<string, boolean>
  /** Called before a row changes height at the user's request. */
  onToggle: () => void
}

export const ViewContext = createContext<ViewContextValue | undefined>(undefined)

export function useView(): ViewContextValue {
  const view = useContext(ViewContext)
  if (!view) throw new Error('ViewContext is missing')
  return view
}

/** An open/closed switch, closed at first, that survives scrolling away. */
export function useOpened(id: string): [boolean, () => void] {
  const { opened, onToggle } = useView()
  const [open, setOpen] = useState(() => opened.get(id) ?? false)
  const toggle = useCallback(() => {
    onToggle()
    opened.set(id, !open)
    setOpen(!open)
  }, [id, open, opened, onToggle])
  return [open, toggle]
}
