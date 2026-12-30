/** Builds a unified diff from two texts. Used by the DSH and Antigravity adapters, whose sources store old and new text. */

const CONTEXT = 3
/** Above this many table cells, the changed middle is shown as one full replacement. */
const MAX_CELLS = 1_000_000

export interface UnifiedDiff {
  unified: string
  added: number
  removed: number
}

type Op = [kind: ' ' | '-' | '+', line: string]

function linesOf(text: string): string[] {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}

/** Longest-common-subsequence edit script; `before` and `after` share no first or last line. */
function editScript(before: string[], after: string[]): Op[] {
  const [rows, columns] = [before.length, after.length]
  const replaced = (): Op[] => [...before.map((line): Op => ['-', line]), ...after.map((line): Op => ['+', line])]
  if (rows === 0 || columns === 0 || (rows + 1) * (columns + 1) > MAX_CELLS) return replaced()
  const width = columns + 1
  const common = new Uint32Array((rows + 1) * width)
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = columns - 1; j >= 0; j--) {
      common[i * width + j] = before[i] === after[j]
        ? common[(i + 1) * width + j + 1]! + 1
        : Math.max(common[(i + 1) * width + j]!, common[i * width + j + 1]!)
    }
  }
  const ops: Op[] = []
  let i = 0
  let j = 0
  while (i < rows || j < columns) {
    if (i < rows && j < columns && before[i] === after[j]) {
      ops.push([' ', before[i]!])
      i++
      j++
    } else if (j >= columns || (i < rows && common[(i + 1) * width + j]! >= common[i * width + j + 1]!)) {
      ops.push(['-', before[i++]!])
    } else {
      ops.push(['+', after[j++]!])
    }
  }
  return ops
}

/**
 * `startLine` is where both texts begin in the file, when the source says so. `before: null` is text with no
 * old counterpart; `created` marks a new file. Undefined when nothing changed.
 */
export function unifiedDiff(
  path: string,
  before: string | null,
  after: string,
  { startLine = 1, created = false }: { startLine?: number; created?: boolean } = {},
): UnifiedDiff | undefined {
  const a = before === null ? [] : linesOf(before)
  const b = linesOf(after)
  const shortest = Math.min(a.length, b.length)
  let head = 0
  while (head < shortest && a[head] === b[head]) head++
  let tail = 0
  while (tail < shortest - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++
  const ops: Op[] = [
    ...a.slice(0, head).map((line): Op => [' ', line]),
    ...editScript(a.slice(head, a.length - tail), b.slice(head, b.length - tail)),
    ...a.slice(a.length - tail).map((line): Op => [' ', line]),
  ]
  const changes = ops.flatMap(([kind], index) => (kind === ' ' ? [] : [index]))
  if (changes.length === 0) return undefined

  const label = path.replace(/^\/+/, '')
  const out = [created ? '--- /dev/null' : `--- a/${label}`, `+++ b/${label}`]
  let oldLine = startLine
  let newLine = startLine
  let done = 0
  const skipTo = (index: number) => {
    // Only unchanged lines lie between hunks, so both sides move together.
    oldLine += index - done
    newLine += index - done
    done = index
  }
  for (let at = 0; at < changes.length; ) {
    let last = at
    while (last + 1 < changes.length && changes[last + 1]! - changes[last]! <= CONTEXT * 2 + 1) last++
    const from = Math.max(0, changes[at]! - CONTEXT)
    const to = Math.min(ops.length, changes[last]! + CONTEXT + 1)
    skipTo(from)
    const hunk = ops.slice(from, to)
    const oldCount = hunk.filter(([kind]) => kind !== '+').length
    const newCount = hunk.filter(([kind]) => kind !== '-').length
    // By convention an empty side names the line before it.
    out.push(`@@ -${oldCount ? oldLine : oldLine - 1},${oldCount} +${newCount ? newLine : newLine - 1},${newCount} @@`)
    for (const [kind, line] of hunk) out.push(kind + line)
    oldLine += oldCount
    newLine += newCount
    done = to
    at = last + 1
  }
  const added = ops.filter(([kind]) => kind === '+').length
  return { unified: `${out.join('\n')}\n`, added, removed: changes.length - added }
}
