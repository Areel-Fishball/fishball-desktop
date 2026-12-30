/** Unified diffs from what the transcripts store. */
export interface FileDiff {
  path: string
  unified: string
}

const withHeader = (path: string, from: string, to: string, body: string): FileDiff => ({
  path,
  unified: `--- ${from}\n+++ ${to}\n${body.endsWith('\n') ? body : `${body}\n`}`,
})

/** `a/work/x` for both `work/x` and `/work/x`. */
const side = (letter: 'a' | 'b', path: string): string => `${letter}/${path.replace(/^\/+/, '')}`

export const changed = (path: string, hunks: string, movedTo?: string): FileDiff => withHeader(path, side('a', path), side('b', movedTo ?? path), hunks)

function whole(content: string, sign: '+' | '-'): string {
  if (content === '') return ''
  const lines = content.replace(/\n$/, '').split('\n')
  const range = lines.length === 1 ? '1' : `1,${lines.length}`
  return `${sign === '+' ? `@@ -0,0 +${range} @@` : `@@ -${range} +0,0 @@`}\n${lines.map((line) => sign + line).join('\n')}${content.endsWith('\n') ? '' : '\n\\ No newline at end of file'}\n`
}

export const added = (path: string, content: string): FileDiff => withHeader(path, '/dev/null', side('b', path), whole(content, '+'))
export const deleted = (path: string, content: string): FileDiff => withHeader(path, side('a', path), '/dev/null', whole(content, '-'))
