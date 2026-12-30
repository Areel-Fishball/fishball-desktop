/**
 * Reads the user's own DSH sessions, `~/.dsh/sessions/<cwd-slug>/<id>/session.v4.jsonl.zstd`. Never touches their locks.
 *
 * When DSH opens a session of an older format for writing, it puts the v4 file beside the old one and leaves that behind.
 * So the newest format in a folder is the session, as it is for DSH, and an old one counts only while it is alone.
 */
import { join } from 'node:path'
import type { FileHandle } from 'node:fs/promises'
import { UnknownSessionError, type Adapter, type Message, type MessagePage, type SessionSummary } from '@fishball-desktop/contract'
import { decompress, frameAt, FrameIndexes, scanFrames, scanTail, type Frame, type FrameIndex } from './dsh-frames.ts'
import { BadRequestError } from '../responses.ts'
import {
  asNumber, asObject, asString, folders, mapBounded, nextTick, readRange, sameStamp, stampOf, statusOf, titleFrom, UNTITLED, withFile,
  type FileStamp, type Json,
} from './dsh-shared.ts'
import { contentText, DshTranscript, messageOf, rowsOf, TRANSCRIPT_ROWS } from './dsh-transcript.ts'
import type { AdapterOptions } from './registry.ts'

/** Newest first. v0 has no number in its name. */
const FORMATS = [4, 3, 2, 1, 0].map((version) => ({ version, file: `session${version ? `.v${version}` : ''}.jsonl.zstd` }))
const PREFIX = 'dsh:'
/** Titles are written early, so the head nearly always has one; the tail adds late renames and the turn state. */
const HEAD_BYTES = 64 * 1024
const TAIL_BYTES = 32 * 1024
/** Second try when a long first prompt fills the head. */
const LARGE_HEAD_BYTES = 1024 * 1024
/** Messages sent again when the followed file was replaced. */
const RESET_LIMIT = 100

const EMPTY = Buffer.alloc(0)

/** The file that holds a session at the moment. */
interface Current {
  path: string
  version: number
  stamp: FileStamp
}

async function currentFile(folder: string): Promise<Current | undefined> {
  for (const { version, file } of FORMATS) {
    const path = join(folder, file)
    const stamp = await stampOf(path)
    if (stamp) return { path, version, stamp }
  }
  return undefined
}

/**
 * DSH numbers the rows again when it converts a session, so a number means another message in each format. Ids say which
 * format they belong to, and so do tokens: one from another format is refused, and the viewer then loads the session anew.
 */
const prefixOf = (version: number): string => (version === 4 ? '' : `v${version}.`)

function tokenFor(version: number, token: string): string {
  const prefix = prefixOf(version)
  const rest = token.slice(prefix.length)
  if (!token.startsWith(prefix) || rest.startsWith('v')) throw new BadRequestError()
  return rest
}

/** What the listing remembers about one file. */
interface Overview {
  stamp: FileStamp
  cwd?: string
  parent?: string
  createdAt?: number
  /** `final` unless it is DSH's stand-in from before a model or the user named the session. */
  title?: { seq: number; text: string; final: boolean }
  prompt?: string
  /** First notice, for sessions that a plugin started without a prompt. */
  notice?: string
  model?: string
  /** Undefined until a turn row was seen. */
  turnOpen?: boolean
}

/** Collects the facts of one frame. Costly rows are skipped once they have nothing to add. */
function scan(data: Buffer, { start, end }: Frame, overview: Overview, wantsPrompt: boolean): void {
  const wants = (type: string): boolean => {
    switch (type) {
      case 'session':
      case 'session/title':
      case 'turn/start':
      case 'turn/end':
        return true
      case 'user/message':
        return wantsPrompt && overview.prompt === undefined
      case 'assistant/message':
        return overview.model === undefined
      default:
        return false
    }
  }
  for (const row of rowsOf(decompress(data.subarray(start, end)) ?? EMPTY, wants)) {
    const body = asObject(row.data)
    switch (row.type) {
      case 'session/title': {
        const text = titleFrom(asString(body.title) ?? '')
        const seq = asNumber(row.seq) ?? 0
        if (text && seq >= (overview.title?.seq ?? 0)) overview.title = { seq, text, final: asObject(body.source).kind !== 'fallback' }
        break
      }
      case 'user/message': {
        const message = messageOf(row)
        const text = titleFrom(contentText(body.content))
        if (message?.role === 'user') overview.prompt = text
        else if (message) overview.notice ??= text
        break
      }
      case 'assistant/message':
        overview.model = asString(asObject(asObject(body.message).source).model)
        break
      case 'turn/start':
        overview.turnOpen = true
        break
      case 'turn/end':
        overview.turnOpen = false
        break
    }
  }
}

function readHeader(data: Buffer, frame: Frame | undefined): Json | undefined {
  const rows = frame && decompress(data.subarray(frame.start, frame.end))
  return rows && [...rowsOf(rows, (type) => type === 'session')][0]
}

async function readOverview(path: string, stamp: FileStamp, known: Overview | undefined): Promise<Overview | undefined> {
  return withFile(path, async (file) => {
    const overview: Overview = { stamp }
    // Rows are only ever appended, so an older title still stands unless a newer one is found.
    if (known?.stamp.ino === stamp.ino && known.stamp.size <= stamp.size) overview.title = known.title
    let turnOpen: boolean | undefined
    if (stamp.size > HEAD_BYTES) {
      // From the end, so that the latest model and turn state are found first.
      const tail = await readRange(file, stamp.size - TAIL_BYTES, stamp.size)
      for (const frame of scanTail(tail).reverse()) {
        const found: Overview = { ...overview, turnOpen: undefined }
        scan(tail, frame, found, false)
        turnOpen ??= found.turnOpen
        overview.title = found.title
        overview.model = found.model
      }
      // The open turn may have started before the tail.
      turnOpen ??= true
    }
    for (const size of [HEAD_BYTES, LARGE_HEAD_BYTES]) {
      const head = await readRange(file, 0, Math.min(size, stamp.size))
      const { frames } = scanFrames(head)
      const header = readHeader(head, frames[0])
      if (!header) return undefined
      overview.cwd = asString(header.cwd)
      overview.parent = asString(header.parentSession)
      overview.createdAt = asNumber(header.createdAt)
      for (const frame of frames) {
        scan(head, frame, overview, true)
        // Decompressing is most of the cost of a listing. A short file has no tail, so its turn state is needed too.
        if (overview.title?.final && overview.model !== undefined && turnOpen !== undefined) break
      }
      if (overview.title || overview.prompt || size >= stamp.size) break
    }
    overview.turnOpen = turnOpen ?? overview.turnOpen
    return overview
  })
}

const readRows = async (file: FileHandle, { start, end }: Frame): Promise<Json[]> =>
  [...rowsOf(decompress(await readRange(file, start, end)) ?? EMPTY, (type) => TRANSCRIPT_ROWS.has(type))]

const tailOf = ({ stamp, frames }: FrameIndex): string => `${stamp.ino}.${frames.at(-1)?.end ?? 0}`

/** Two integers joined by a dot, as both kinds of token are. */
function numbersIn(token: string): [number, number] | undefined {
  const match = /^(\d{1,20})\.(\d{1,15})$/.exec(token)
  return match ? [Number(match[1]), Number(match[2])] : undefined
}

/** `before` is `<seq>.<offset of its frame>` of the oldest message already sent. */
async function readPage(path: string, index: FrameIndex, before: string | undefined, limit: number): Promise<MessagePage> {
  const { frames } = index
  const tail = tailOf(index)
  let boundary = Infinity
  let split = frames.length
  if (before !== undefined) {
    const [seq, offset] = numbersIn(before) ?? [0, -1]
    split = frameAt(frames, offset)
    // The file was replaced since the token was made: there is no older page to continue with.
    if (split === -1) return { messages: [], tail }
    boundary = seq
  }
  const isOlder = (row: Json) => (asNumber(row.seq) ?? 0) < boundary

  return withFile(path, async (file) => {
    const collected: Json[][] = []
    const frameOfSeq = new Map<number, number>()
    // Backwards until there is one message more than asked for, which proves that an older page exists.
    for (let at = Math.min(split, frames.length - 1); at >= 0 && frameOfSeq.size <= limit; at--) {
      const rows = await readRows(file, frames[at]!)
      for (const row of rows) {
        const message = isOlder(row) ? messageOf(row) : undefined
        if (message) frameOfSeq.set(message.seq, frames[at]!.start)
      }
      collected.unshift(rows)
    }

    const transcript = new DshTranscript()
    const messages = new Map<string, Message>()
    // Tool results of the newest message may lie past the boundary, but never past the next answer or turn end.
    const push = (rows: Json[]): boolean => rows.every((row) => {
      for (const message of transcript.push(row)) if (message.seq < boundary) messages.set(message.id, message)
      return isOlder(row) || (row.type !== 'assistant/message' && row.type !== 'turn/end')
    })
    let open = collected.every(push)
    for (let at = split + 1; open && at < frames.length; at++) open = push(await readRows(file, frames[at]!))

    const page = [...messages.values()].sort((a, b) => a.seq - b.seq)
    const kept = limit > 0 ? page.slice(-limit) : []
    const oldest = kept[0]
    return {
      messages: kept,
      ...(oldest && page.length > kept.length && { before: `${oldest.seq}.${frameOfSeq.get(oldest.seq)}` }),
      tail,
    }
  })
}

export function createDshAdapter({ home }: AdapterOptions): Adapter {
  const root = join(home, '.dsh/sessions')
  const indexes = new FrameIndexes()
  const overviews = new Map<string, Overview>()
  let paths = new Map<string, string>()

  /** Session id to folder. Ids come from folder names, so a key can only ever name a folder found here. */
  async function discover(): Promise<Map<string, string>> {
    const found = new Map<string, string>()
    for (const slug of await folders(root)) {
      for (const id of await folders(join(root, slug))) found.set(id, join(root, slug, id))
    }
    return (paths = found)
  }

  async function locate(key: string): Promise<{ folder: string; path: string; version: number; index: FrameIndex }> {
    const id = key.startsWith(PREFIX) ? key.slice(PREFIX.length) : ''
    for (const known of [paths, undefined]) {
      const folder = (known ?? (await discover())).get(id)
      const file = folder === undefined ? undefined : await currentFile(folder)
      const index = file && await indexes.get(file.path)
      if (folder !== undefined && index) return { folder, path: file.path, version: file.version, index }
    }
    throw new UnknownSessionError()
  }

  async function summary(id: string, folder: string, all: ReadonlyMap<string, string>): Promise<SessionSummary | undefined> {
    const file = await currentFile(folder)
    if (!file) return undefined
    const { path, stamp } = file
    let overview = overviews.get(folder)
    if (!overview || !sameStamp(overview.stamp, stamp)) {
      overview = await readOverview(path, stamp, overview)
      if (!overview) return undefined
      overviews.set(folder, overview)
    }
    const { cwd, model, createdAt, parent } = overview
    return {
      key: PREFIX + id,
      agent: 'dsh',
      nativeId: id,
      title: overview.title?.text ?? overview.prompt ?? overview.notice ?? UNTITLED,
      ...(cwd !== undefined && { cwd }),
      ...(model !== undefined && { model }),
      ...(createdAt !== undefined && { createdAt }),
      updatedAt: stamp.mtimeMs,
      status: statusOf(overview.turnOpen ?? false, stamp.mtimeMs),
      // A deleted parent would leave the child pointing at nothing.
      ...(parent !== undefined && all.has(parent) && { parentKey: PREFIX + parent }),
    }
  }

  return {
    kind: 'dsh',
    roots: () => [root],

    async *list() {
      const all = await discover()
      const current = new Set(all.values())
      for (const folder of overviews.keys()) if (!current.has(folder)) overviews.delete(folder)
      yield* mapBounded([...all], ([id, folder]) => summary(id, folder, all))
    },

    async read(key, { before, limit }) {
      const { path, version, index } = await locate(key)
      const prefix = prefixOf(version)
      const page = await readPage(path, index, before === undefined ? undefined : tokenFor(version, before), limit)
      return {
        messages: page.messages.map((message) => ({ ...message, id: prefix + message.id })),
        ...(page.before !== undefined && { before: prefix + page.before }),
        tail: prefix + page.tail,
      }
    },

    async *follow(key, tail, signal) {
      const { folder, path, version, index: first } = await locate(key)
      const [inode, start] = numbersIn(tokenFor(version, tail)) ?? [-1, -1]
      const named = (message: Message): Message => ({ ...message, id: prefixOf(version) + message.id })
      let position = inode === first.stamp.ino ? start : -1
      let inodeNow = first.stamp.ino
      let transcript: DshTranscript | undefined

      for (let index: FrameIndex | undefined = first; !signal.aborted; index = await indexes.get(path).catch(() => undefined)) {
        // Converted to a newer format: end here. The viewer connects again with its old token, which is then refused.
        const now = await currentFile(folder)
        if (now && now.version !== version) return
        if (index) {
          const { frames } = index
          let next = index.stamp.ino === inodeNow ? frameAt(frames, position) : -1
          if (next === -1) {
            // Replaced or shortened: send the latest messages again and go on from there.
            const page = await readPage(path, index, undefined, RESET_LIMIT)
            for (const message of page.messages) {
              if (signal.aborted) return
              yield named(message)
            }
            transcript = undefined
            next = frames.length
          }
          transcript ??= await resume(path, frames, next)
          for (; next < frames.length; next++) {
            const rows = await withFile(path, (file) => readRows(file, frames[next]!))
            const changed = new Set(rows.flatMap((row) => transcript!.push(row)))
            // Copies, because a later tool result changes the same message again.
            for (const message of structuredClone([...changed])) {
              if (signal.aborted) return
              yield named(message)
            }
          }
          position = frames.at(-1)?.end ?? 0
          inodeNow = index.stamp.ino
        }
        if (!(await nextTick(signal))) return
      }
    },
  }
}

/** The state before frame `next`: only the latest answer can still change. */
async function resume(path: string, frames: readonly Frame[], next: number): Promise<DshTranscript> {
  const transcript = new DshTranscript()
  const collected: Json[][] = []
  await withFile(path, async (file) => {
    for (let at = next - 1; at >= 0; at--) {
      const rows = await readRows(file, frames[at]!)
      collected.unshift(rows)
      if (rows.some((row) => row.type === 'assistant/message')) break
    }
  })
  for (const row of collected.flat()) transcript.push(row)
  return transcript
}
