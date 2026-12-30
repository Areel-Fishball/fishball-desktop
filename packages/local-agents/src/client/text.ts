/** Pure text helpers for untrusted transcript content. */

/** Drawn at first; the rest waits for "Show all". */
const CLIP_CHARS = 20_000
const CLIP_LINES = 400
/** Beyond this, highlighting or parsing would freeze the page, so the text is shown as it is. */
export const PLAIN_CHARS = 200_000

const ANSI = /\u001B(?:\][^\u0007\u001B]*(?:\u0007|\u001B\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g

export const stripAnsi = (text: string): string => text.replace(ANSI, '')

/** @returns the start of a long text, or the text itself when it is short. */
export function clip(text: string): string {
  let end = Math.min(text.length, CLIP_CHARS)
  for (let line = 0, at = -1; line < CLIP_LINES; line++) {
    at = text.indexOf('\n', at + 1)
    if (at < 0 || at >= end) return text.slice(0, end)
    if (line === CLIP_LINES - 1) end = at
  }
  return text.slice(0, end)
}

export function sizeLabel(chars: number): string {
  return chars < 1_000_000 ? `${Math.max(1, Math.round(chars / 1_000))} KB` : `${(chars / 1_000_000).toFixed(1)} MB`
}

const field = (input: unknown, name: string): string | undefined => {
  const value = typeof input === 'object' && input !== null ? (input as Record<string, unknown>)[name] : undefined
  if (typeof value === 'string') return value
  return Array.isArray(value) && value.every((part) => typeof part === 'string') ? value.join(' ') : undefined
}

/** The command of a shell-like tool, under the names the four agents use. */
export const commandOf = (input: unknown): string | undefined =>
  field(input, 'command') ?? field(input, 'cmd') ?? field(input, 'CommandLine')

/** One line that tells calls of the same tool apart. */
export function summaryOf(input: unknown): string {
  const text = typeof input === 'string'
    ? input
    : commandOf(input) ?? ['description', 'file_path', 'path', 'Path', 'AbsolutePath', 'TargetFile', 'pattern', 'query', 'url', 'prompt'].map((name) => field(input, name)).find(Boolean) ?? ''
  return text.slice(0, 300).replace(/\s+/g, ' ').trim()
}

export function inputText(input: unknown): { code: string; lang: string | undefined } | undefined {
  if (input === undefined || input === null || input === '') return undefined
  if (typeof input === 'string') return { code: input, lang: undefined }
  const command = commandOf(input)
  // Show a lone command as itself; with other arguments, show them all.
  if (command !== undefined && Object.keys(input as object).length === 1) return { code: command, lang: 'bash' }
  return { code: JSON.stringify(input, null, 2), lang: 'json' }
}

/** DSH's hunks count lines from the start of the hunk, not of the file, so those numbers would mislead. */
export const hideHunkNumbers = (unified: string): string => unified.replace(/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/gm, '@@ ⋯ @@')

/** @returns undefined for a time that no date can hold, which would make the formatters throw. */
export const dateOf = (at: number | undefined): Date | undefined => {
  const date = new Date(at ?? NaN)
  return Number.isNaN(date.getTime()) ? undefined : date
}

/** Only web and mail links may open. Others, such as `file:` or an app's own scheme, could start programs. */
export function isSafeLink(href: string): boolean {
  try {
    return ['http:', 'https:', 'mailto:'].includes(new URL(href).protocol)
  } catch {
    return false
  }
}
