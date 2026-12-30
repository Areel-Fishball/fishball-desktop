/** Reads Antigravity transcripts, `~/.gemini/antigravity{,-cli}/brain/<id>/.system_generated/logs/transcript_full.jsonl`. */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { UnknownSessionError, type Adapter, type Message, type SessionSummary } from '@fishball-desktop/contract'
import { buildMessages, isTurnOpen, parseTranscript, promptOf } from './antigravity-transcript.ts'
import {
  asString, folders, mapBounded, nextTick, readRange, sameStamp, stampOf, statusOf, titleFrom, UNTITLED, withFile, type FileStamp,
} from './dsh-shared.ts'
import type { AdapterOptions } from './registry.ts'

const FILE = '.system_generated/logs/transcript_full.jsonl'
const PREFIX = 'antigravity:'
/** The first prompt opens the file; the second size is for one that follows long system messages. */
const HEAD_BYTES = [64 * 1024, 1024 * 1024]
const TAIL_BYTES = 64 * 1024
/** Messages sent again when the followed file was rewritten. */
const RESET_LIMIT = 100

interface Overview {
  stamp: FileStamp
  title: string
  model?: string
  createdAt?: number
  turnOpen: boolean
}

async function readOverview(path: string, stamp: FileStamp): Promise<Overview> {
  return withFile(path, async (file) => {
    const overview: Overview = { stamp, title: UNTITLED, turnOpen: false }
    for (const size of HEAD_BYTES) {
      const rows = parseTranscript((await readRange(file, 0, Math.min(size, stamp.size))).toString('utf8'))
      const prompt = rows.find((row) => row.type === 'USER_INPUT')
      const createdAt = Date.parse(asString(rows[0]?.created_at) ?? '')
      overview.title = (prompt && titleFrom(promptOf(prompt))) ?? UNTITLED
      overview.model = rows.map((row) => asString(row.model)).findLast(Boolean)
      if (Number.isFinite(createdAt)) overview.createdAt = createdAt
      if (prompt || size >= stamp.size) break
    }
    // The cut first line does not parse and is dropped.
    const tail = parseTranscript((await readRange(file, Math.max(0, stamp.size - TAIL_BYTES), stamp.size)).toString('utf8'))
    overview.model = tail.map((row) => asString(row.model)).findLast(Boolean) ?? overview.model
    overview.turnOpen = isTurnOpen(tail)
    return overview
  })
}

const digest = (data: Buffer | string): string => createHash('sha256').update(data).digest('hex').slice(0, 16)

/** Up to the last complete line. The files are a few megabytes, and any row can change, so they are read whole. */
async function load(path: string): Promise<Buffer> {
  const data = await readFile(path)
  return data.subarray(0, data.lastIndexOf(0x0a) + 1)
}

const messagesIn = (data: Buffer): Message[] => buildMessages(parseTranscript(data.toString('utf8')))

export function createAntigravityAdapter({ home }: AdapterOptions): Adapter {
  const roots = { app: join(home, '.gemini/antigravity/brain'), cli: join(home, '.gemini/antigravity-cli/brain') }
  const overviews = new Map<string, Overview>()

  async function discover(): Promise<Map<string, { id: string; path: string }>> {
    const found = new Map<string, { id: string; path: string }>()
    for (const [variant, root] of Object.entries(roots)) {
      for (const id of await folders(root)) found.set(`${PREFIX}${variant}.${id}`, { id, path: join(root, id, FILE) })
    }
    return found
  }

  /** Keys are looked up among the folders that exist, never turned into a path. */
  async function locate(key: string): Promise<string> {
    const path = (await discover()).get(key)?.path
    if (path === undefined || !(await stampOf(path))) throw new UnknownSessionError()
    return path
  }

  async function summary(key: string, id: string, path: string): Promise<SessionSummary | undefined> {
    const stamp = await stampOf(path)
    if (!stamp) return undefined
    let overview = overviews.get(key)
    if (!overview || !sameStamp(overview.stamp, stamp)) {
      overview = await readOverview(path, stamp)
      overviews.set(key, overview)
    }
    const { title, model, createdAt, turnOpen } = overview
    return {
      key,
      agent: 'antigravity',
      nativeId: id,
      title,
      ...(model !== undefined && { model }),
      ...(createdAt !== undefined && { createdAt }),
      updatedAt: stamp.mtimeMs,
      status: statusOf(turnOpen, stamp.mtimeMs),
    }
  }

  return {
    kind: 'antigravity',
    roots: () => Object.values(roots),

    async *list() {
      const all = await discover()
      for (const key of overviews.keys()) if (!all.has(key)) overviews.delete(key)
      yield* mapBounded([...all], ([key, { id, path }]) => summary(key, id, path))
    },

    async read(key, { before, limit }) {
      const data = await load(await locate(key))
      const boundary = before === undefined ? Infinity : Number(before)
      const older = messagesIn(data).filter((message) => message.seq < boundary)
      const messages = limit > 0 ? older.slice(-limit) : []
      return {
        messages,
        ...(messages[0] && older.length > messages.length && { before: String(messages[0].seq) }),
        tail: `${data.length}.${digest(data)}`,
      }
    },

    async *follow(key, tail, signal) {
      const path = await locate(key)
      /** Message id to a digest of what the reader already has. */
      let sent: Map<string, string> | undefined
      let stamp: FileStamp | undefined

      while (!signal.aborted) {
        const now = await stampOf(path)
        if (now && !(stamp && sameStamp(stamp, now))) {
          const data = await load(path).catch(() => undefined)
          if (data) {
            // Taken before the read, so a write during it is seen on the next tick.
            stamp = now
            let messages = messagesIn(data)
            if (!sent) {
              const [length, expected] = tail.split('.')
              const known = data.subarray(0, Number(length) || 0)
              if (digest(known) === expected) {
                sent = new Map(messagesIn(known).map((message) => [message.id, digest(JSON.stringify(message))]))
              } else {
                // Rewritten since the read: what the reader has is unknown, so send the latest messages again.
                sent = new Map(messages.slice(0, -RESET_LIMIT).map((message) => [message.id, digest(JSON.stringify(message))]))
              }
            }
            const current = new Set(messages.map((message) => message.id))
            // Steps dropped by a rewind: the contract has no removal, so they are emptied.
            const removed = [...sent.keys()].filter((id) => !current.has(id))
            messages = [...removed.map((id): Message => ({ id, seq: Number(id), role: 'system', blocks: [] })), ...messages]
            for (const message of messages) {
              const mark = digest(JSON.stringify(message))
              if (sent.get(message.id) === mark) continue
              if (signal.aborted) return
              yield message
              if (message.blocks.length) sent.set(message.id, mark)
              else sent.delete(message.id)
            }
          }
        }
        if (!(await nextTick(signal))) return
      }
    },
  }
}
