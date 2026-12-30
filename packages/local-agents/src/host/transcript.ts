/**
 * Paging and live tail over one line-based transcript, for any agent that can turn a row into {@link Op}s.
 *
 * Transcripts only grow, so a byte offset is a stable position: a message's `seq` is the offset of its
 * first row, and tokens hold an offset plus a hash of the bytes before it, to notice a rewritten file.
 */
import { setTimeout as sleep } from 'node:timers/promises'
import type { Block, Message, MessagePage } from '@fishball-desktop/contract'
import { RollingPrefix, type Line, type Source } from './files.ts'
import { BadRequestError } from './responses.ts'

type ToolBlock = Extract<Block, { type: 'tool' }>

export type Op =
  /** Rows with the same `id` are parts of one message. A `part` seen before is ignored. */
  | { kind: 'message'; id: string; part: string; role: Message['role']; at?: number; blocks: Block[] }
  | ({ kind: 'result'; callId: string } & Pick<ToolBlock, 'output' | 'state' | 'diffs'>)

export interface Format {
  /**
   * Which of a transcript's encodings to show, as one lower-case letter. Tokens carry it, so pages and live
   * updates in one view never mix two encodings.
   */
  variant(source: Source): Promise<string>
  /** Must not throw. Rows it does not know give no ops. */
  parse(line: Line, variant: string): Op[]
  /** Offsets of rows to leave out because they repeat an earlier one. For plain files only. */
  copies?(source: Source): Promise<ReadonlySet<number>>
}

type Parse = (line: Line) => Op[]

async function parserOf(source: Source, format: Format, variant: string): Promise<Parse> {
  const copies = await format.copies?.(source)
  return (line) => (copies?.has(line.offset) ? [] : format.parse(line, variant))
}

/** Opens the session's current file; undefined while there is none. It may be a different file each time. */
export type Open = <T>(use: (source: Source) => Promise<T>) => Promise<T | undefined>

const PAGE_BYTES = 8 * 1024 * 1024
/** Rows of one message can have a few other messages between them, so reads go this many messages further. */
const MARGIN = 8
const LOOKAHEAD_BYTES = 4 * 1024 * 1024
const FOLLOW_WINDOW = 100
const BATCH_BYTES = 1024 * 1024
export const POLL_MS = 400

interface Token {
  offset: number
  hash: string
  variant: string
}

const encode = ({ offset, hash, variant }: Token): string => `${offset.toString(36)}.${hash}.${variant}`

function decode(value: string): Token {
  const match = /^([0-9a-z]{1,10})\.([0-9a-f]{12})\.([a-z])$/.exec(value)
  if (!match) throw new BadRequestError()
  return { offset: Number.parseInt(match[1]!, 36), hash: match[2]!, variant: match[3]! }
}

interface Entry {
  message: Message
  bytes: number
  parts: Set<string>
  /** Hash of the content before the message, when it had to be taken while streaming. */
  hash?: string
}

/** Assembles ops into messages and keeps only the newest ones. */
class Window {
  readonly entries = new Map<string, Entry>()
  /** Older messages exist but are not held. */
  cut = false
  private bytes = 0
  private readonly calls = new Map<string, string>()

  /** Returns the id of the message that changed. With `join`, never starts a new message. */
  apply(op: Op, line: Line, { hash, join = false }: { hash?: string; join?: boolean } = {}): string | undefined {
    if (op.kind === 'result') {
      const id = this.calls.get(op.callId)
      const entry = id === undefined ? undefined : this.entries.get(id)
      if (!entry) return undefined
      const { kind: _kind, callId, ...result } = op
      this.grow(entry, line)
      entry.message = { ...entry.message, blocks: entry.message.blocks.map((block) => (block.type === 'tool' && block.callId === callId ? { ...block, ...result } : block)) }
      return id
    }
    let entry = this.entries.get(op.id)
    if (entry?.parts.has(op.part)) return undefined
    if (!entry) {
      if (join) return undefined
      entry = { message: { id: op.id, seq: line.offset, role: op.role, ...(op.at !== undefined && { at: op.at }), blocks: [] }, bytes: 0, parts: new Set(), ...(hash && { hash }) }
      this.entries.set(op.id, entry)
    }
    this.grow(entry, line)
    entry.parts.add(op.part)
    entry.message = { ...entry.message, blocks: [...entry.message.blocks, ...op.blocks] }
    for (const block of op.blocks) if (block.type === 'tool') this.calls.set(block.callId, op.id)
    return op.id
  }

  private grow(entry: Entry, line: Line): void {
    entry.bytes += line.bytes.length
    this.bytes += line.bytes.length
  }

  trim(limit: number, bytes = Infinity): void {
    for (const [id, entry] of this.entries) {
      if (this.entries.size <= limit && (this.bytes <= bytes || this.entries.size <= 2)) return
      this.entries.delete(id)
      for (const block of entry.message.blocks) if (block.type === 'tool') this.calls.delete(block.callId)
      this.bytes -= entry.bytes
      this.cut = true
    }
  }

  hasRunning(): boolean {
    return [...this.entries.values()].some(({ message }) => message.blocks.some((block) => block.type === 'tool' && block.state === 'running'))
  }
}

interface Loaded {
  window: Window
  end: Token
  /** Compressed files only: ready to take the lines after `end`. */
  prefix?: RollingPrefix
}

/** The messages before `to` (default: the end). Undefined if `to` no longer fits the file. */
async function load(source: Source, parse: Parse, variant: string, limit: number, to?: Token, lookAhead = false): Promise<Loaded | undefined> {
  const window = new Window()
  let end: Token
  let prefix: RollingPrefix | undefined

  let following: AsyncIterable<Line>
  if (source.compressed) {
    prefix = new RollingPrefix()
    const lines = source.lines()
    let offset = 0
    let next = await lines.next()
    for (; !next.done && (!to || next.value.offset < to.offset); next = await lines.next()) {
      const line = next.value
      const ops = parse(line)
      const hash = ops.some((op) => op.kind === 'message' && !window.entries.has(op.id)) ? prefix.fingerprint() : undefined
      for (const op of ops) window.apply(op, line, { hash })
      window.trim(limit + MARGIN, PAGE_BYTES)
      prefix.push(line.bytes)
      offset = line.end
    }
    end = { offset, hash: prefix.fingerprint(), variant }
    const first = next
    following = (async function* () {
      try {
        if (!first.done) yield first.value
        yield* lines
      } finally {
        await lines.return(undefined)
      }
    })()
  } else {
    const offset = to?.offset ?? await source.completeEnd()
    if (offset > source.size) return undefined
    end = { offset, hash: await source.fingerprint(offset), variant }
    if (to && end.hash !== to.hash) return undefined
    const found: { op: Op; line: Line }[] = []
    const ids = new Set<string>()
    let bytes = 0
    for await (const line of source.linesBackward(offset)) {
      if (ids.size >= limit + MARGIN || (bytes >= PAGE_BYTES && ids.size >= 2)) {
        window.cut = true
        break
      }
      const ops = parse(line)
      if (ops.length > 0) bytes += line.bytes.length
      for (const op of ops.reverse()) {
        found.push({ op, line })
        if (op.kind === 'message') ids.add(op.id)
      }
    }
    for (const { op, line } of found.reverse()) window.apply(op, line)
    following = source.lines(offset)
  }
  const fits = !to || (end.offset === to.offset && end.hash === to.hash)
  if (!fits || !lookAhead) {
    // Closes a stream that may still be decoding.
    if (source.compressed) for await (const _line of following) break
    return fits ? { window, end, prefix } : undefined
  }

  // The last messages may go on after `to`: more rows of the same message, or results of its tools.
  if (to) {
    const others = new Set<string>()
    for await (const line of following) {
      if (line.end - end.offset > LOOKAHEAD_BYTES || (others.size >= MARGIN && !window.hasRunning())) break
      for (const op of parse(line)) {
        if (window.apply(op, line, { join: true }) === undefined && op.kind === 'message') others.add(op.id)
      }
    }
  }
  return { window, end, prefix }
}

/** Where a compressed file ends, by its signature, so following an unchanged one need not decode it again. */
const compressedEnds = new Map<string, number>()

function rememberEnd(source: Source, offset: number): void {
  if (!source.compressed) return
  if (compressedEnds.size >= 100) compressedEnds.delete(compressedEnds.keys().next().value!)
  compressedEnds.set(source.signature, offset)
}

export async function readPage(source: Source, format: Format, { before, limit }: { before?: string; limit: number }): Promise<MessagePage> {
  const to = before === undefined ? undefined : decode(before)
  const variant = to?.variant ?? await format.variant(source)
  const loaded = await load(source, await parserOf(source, format, variant), variant, limit, to, true)
  if (!loaded) throw new BadRequestError()
  const { window, end } = loaded
  if (!to) rememberEnd(source, end.offset)

  const all = [...window.entries.values()]
  // If older rows were not read, the oldest messages held may lack their first rows: leave them to the next page.
  const spare = window.cut ? Math.min(MARGIN, Math.floor(all.length / 2)) : 0
  const page = all.slice(Math.max(spare, all.length - limit))
  const first = page[0]
  const older = first !== undefined && (window.cut || page.length < all.length)
  return {
    messages: page.map((entry) => entry.message),
    ...(older && { before: encode({ offset: first.message.seq, hash: first.hash ?? await source.fingerprint(first.message.seq), variant }) }),
    tail: encode(end),
  }
}

/** Resolves early, without throwing, when `signal` aborts. */
const pause = (signal: AbortSignal): Promise<unknown> => sleep(POLL_MS, undefined, { signal }).catch(() => undefined)

/**
 * Yields each message that is new or changed since `tail`, always whole. After a rewrite or truncation it
 * starts over with the newest page; ids are stable, so that replaces rather than repeats.
 */
export async function* followFile(open: Open, format: Format, tail: string, signal: AbortSignal): AsyncGenerator<Message> {
  let token = decode(tail)
  let window: Window | undefined
  let seen: string | undefined

  /** One bounded step. Returns what changed, and whether there may be more to read. */
  const step = async (source: Source): Promise<{ messages: Message[]; more: boolean }> => {
    const idle = { messages: [], more: false }
    if (source.signature === seen) return idle
    if (source.compressed && compressedEnds.get(source.signature) === token.offset) {
      seen = source.signature
      return idle
    }
    let prefix: RollingPrefix | undefined
    if (source.compressed) window = undefined
    else if (window) {
      if (token.offset > source.size || await source.fingerprint(token.offset) !== token.hash) window = undefined
    }
    const parse = await parserOf(source, format, token.variant)
    if (!window) {
      const loaded = await load(source, parse, token.variant, FOLLOW_WINDOW, token)
      if (!loaded) {
        const page = await readPage(source, format, { limit: FOLLOW_WINDOW })
        token = decode(page.tail)
        window = (await load(source, parse, token.variant, FOLLOW_WINDOW, token))?.window
        return { messages: page.messages, more: true }
      }
      ;({ window, prefix } = loaded)
    }
    const changed = new Set<string>()
    const from = token.offset
    let offset = from
    let more = false
    for await (const line of source.lines(from)) {
      for (const op of parse(line)) {
        const id = window.apply(op, line)
        if (id !== undefined) changed.add(id)
      }
      prefix?.push(line.bytes)
      offset = line.end
      // A compressed file is read in one go, because each step would decode it from the start.
      if (!source.compressed && offset - from >= BATCH_BYTES) {
        more = true
        break
      }
      if (signal.aborted) return idle
    }
    if (offset > from) {
      token = { ...token, offset, hash: prefix ? prefix.fingerprint() : await source.fingerprint(offset) }
    }
    if (!more) {
      seen = source.signature
      rememberEnd(source, offset)
    }
    const messages = [...changed].flatMap((id) => window!.entries.get(id)?.message ?? [])
    window.trim(FOLLOW_WINDOW + MARGIN, PAGE_BYTES)
    return { messages, more }
  }

  while (!signal.aborted) {
    // The file can be missing for a moment while it is replaced.
    const result = await open(step)
    for (const message of result?.messages ?? []) {
      if (signal.aborted) return
      yield message
    }
    if (!result?.more) await pause(signal)
  }
}
