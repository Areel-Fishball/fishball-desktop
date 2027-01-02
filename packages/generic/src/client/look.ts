/**
 * The shared classes of this repository's own rows and pages inside DSH. Letters and colours are DSH's variables; the distances, which DSH
 * names nowhere, are named here. Each plugin that uses a class puts the sheet into the page, and a second copy changes nothing.
 */
export const LOOK = {
  /** A page of the settings, its heading, the line that says how things stand, and a paragraph. */
  page: 'fbd-page', heading: 'fbd-heading', state: 'fbd-state', text: 'fbd-text',
  /** What went wrong, beside `text`. */
  error: 'fbd-error',
  /** Things in one line, which wraps where it is narrow. */
  line: 'fbd-line',
  /** A group of its own with less room between its parts. */
  group: 'fbd-group',
  /** A row as DSH draws its own in the settings: a name with words under it, and its controls at the end. */
  row: 'fbd-row', rowText: 'fbd-row-text', rowName: 'fbd-row-name', rowDetail: 'fbd-row-detail',
  /** The sign beside the name in the sidebar, past the end of the logo, which fishball-core draws wider than its box. */
  badge: 'fbd-badge',
} as const

export const LOOK_CSS = `
:root { --fbd-space-4: 4px; --fbd-space-8: 8px; --fbd-space-12: 12px; --fbd-space-16: 16px }
.${LOOK.page} { display: grid; gap: var(--fbd-space-12); max-width: 560px; color: var(--dsw-alias-label-primary) }
.${LOOK.heading} { margin: 0; font: var(--dsw-font-l-20) }
.${LOOK.state} { font: var(--dsw-font-s-strong-14) }
.${LOOK.text} { margin: 0; color: var(--dsw-alias-label-secondary); font: var(--dsw-font-xs-13) }
.${LOOK.text}.${LOOK.error} { color: var(--dsw-alias-state-error-primary) }
.${LOOK.line} { display: flex; flex-wrap: wrap; align-items: center; gap: var(--fbd-space-8); font: var(--dsw-font-xs-13) }
.${LOOK.group} { display: grid; gap: var(--fbd-space-8) }
.${LOOK.row} { display: flex; align-items: center; gap: var(--fbd-space-8); padding: var(--fbd-space-16) 0; border-bottom: .5px solid var(--dsw-alias-border-l2) }
.${LOOK.rowText} { display: flex; flex: 1; flex-direction: column; gap: var(--fbd-space-4); min-width: 0; padding-right: var(--fbd-space-16) }
.${LOOK.rowName} { color: var(--dsw-alias-label-primary); font: var(--dsw-font-s-14) }
.${LOOK.rowDetail} { color: var(--dsw-alias-label-tertiary); font: var(--dsw-font-xxs-12); overflow-wrap: anywhere }
.${LOOK.badge} { margin-left: var(--fbd-space-16) }
`

/** Puts the sheet into the page. @returns what takes it out again */
export function addLook(document: Document): () => void {
  const style = document.createElement('style')
  style.textContent = LOOK_CSS
  document.head.append(style)
  return () => style.remove()
}
