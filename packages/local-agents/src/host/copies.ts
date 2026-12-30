/**
 * Finds rows that a transcript holds twice. When Claude Code resumes a session it can append copies of old rows, with
 * the same id and time. Read from the end, a copy looks like a new message, so it must be known before paging starts.
 */
import { parseRow, type Line, type Source } from './files.ts'

const KEY = Buffer.from('"uuid":"')
const ID_LENGTH = 36
/** Files whose ids are kept in memory: a few MB for the largest. */
const MAX_FILES = 8

/** What is known of one file, up to `end`. */
interface Seen {
  end: number
  /** The bytes before `end`, to notice a rewritten file. */
  hash: string
  /** Where each id was first seen. Offsets, so that two scans at once do not take each other's rows for copies. */
  first: Map<string, number>
  copies: Set<number>
}

export class Copies {
  private readonly files = new Map<string, Seen>()

  /** Offsets of the rows that repeat an earlier one. Reads the whole file once, then only what was appended. */
  async in(source: Source): Promise<ReadonlySet<number>> {
    const file = source.signature.split(':', 1)[0]!
    let seen = this.files.get(file)
    if (!seen || seen.end > source.size || await source.fingerprint(seen.end) !== seen.hash) {
      seen = { end: 0, hash: await source.fingerprint(0), first: new Map(), copies: new Set() }
    }
    this.files.delete(file)
    this.files.set(file, seen)
    if (this.files.size > MAX_FILES) this.files.delete(this.files.keys().next().value!)

    let { end } = seen
    for await (const line of source.lines(end)) {
      this.add(seen, line)
      end = line.end
    }
    if (end > seen.end) {
      const hash = await source.fingerprint(end)
      if (end > seen.end) Object.assign(seen, { end, hash })
    }
    return seen.copies
  }

  private add({ first, copies }: Seen, { bytes, offset }: Line): void {
    const at = bytes.indexOf(KEY)
    if (at === -1) return
    let id: unknown = bytes.toString('latin1', at + KEY.length, at + KEY.length + ID_LENGTH)
    // Every row that is shown has an id of its own. A second one stands inside a tool's data; only then is parsing needed.
    if (bytes.indexOf(KEY, at + KEY.length) !== -1) id = parseRow(bytes)?.uuid
    if (typeof id !== 'string') return
    const earlier = first.get(id)
    if (earlier === undefined) first.set(id, offset)
    else if (earlier < offset) copies.add(offset)
  }
}
