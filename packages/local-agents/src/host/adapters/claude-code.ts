/** Claude Code: `~/.claude/projects/<folder>/<session>.jsonl`, with subagents in `<session>/subagents`. */
import { createHash } from 'node:crypto'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { UnknownSessionError, type Adapter, type Block, type SessionSummary } from '@fishball-desktop/contract'
import { Copies } from '../copies.ts'
import { added, changed, type FileDiff } from '../diff.ts'
import { mapSome, parseRow, Source, statInside, walk, type Line } from '../files.ts'
import { FactCache, stringOf, timeOf, titleFrom } from '../summary.ts'
import { followFile, readPage, type Format, type Op, type Open } from '../transcript.ts'
import type { AdapterOptions } from './registry.ts'

const HEAD_BYTES = 128 * 1024
const TAIL_BYTES = 64 * 1024
const RECENT_MS = 2 * 60_000
const TRANSCRIPT = /^[^/]+\/(?:[^/]+|[^/]+\/subagents\/(?:.+\/)?agent-[^/]+)\.jsonl$/
/** Only these rows are ever shown; the rest is bookkeeping, and much of it is large. */
const SHOWN = new Set(['user', 'assistant', 'system', 'attachment'])

type Row = Record<string, any>

const text = (value: string): Block => ({ type: 'text', text: value })
const notice = (value: string): Block => ({ type: 'notice', text: value })
const tagged = (value: string, tag: string): string | undefined => new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(value)?.[1]?.trim()

/** Text of a user row. Some of it is written by Claude Code itself, inside tags. */
function promptBlocks(value: string): { role: 'user' | 'system'; block: Block } | undefined {
  const tag = /^\s*<([\w-]+)/.exec(value)?.[1]
  const system = (body: string | undefined) => (body ? { role: 'system' as const, block: notice(body) } : undefined)
  switch (tag) {
    case 'system-reminder':
    case 'local-command-caveat':
      return undefined
    case 'command-name':
    case 'command-message':
      return { role: 'user', block: text([tagged(value, 'command-name'), tagged(value, 'command-args')].filter(Boolean).join(' ')) }
    case 'bash-input':
      return { role: 'user', block: text(`! ${tagged(value, 'bash-input') ?? ''}`) }
    case 'local-command-stdout':
    case 'bash-stdout':
      return system([tagged(value, tag), tagged(value, 'bash-stderr')].filter(Boolean).join('\n').replace(/\u001b\[[0-9;]*m/g, ''))
    case 'task-notification':
      return system(tagged(value, 'summary') ?? 'Background task update')
    default:
      return value.trim() ? { role: 'user', block: text(value) } : undefined
  }
}

function outputOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((part: Row) => (part.type === 'text' ? part.text : part.type === 'tool_reference' ? part.tool_name : `[${part.type}]`)).join('\n')
}

function diffsOf(result: unknown): FileDiff[] | undefined {
  if (typeof result !== 'object' || result === null) return undefined
  const { filePath, structuredPatch, type, content } = result as Row
  if (typeof filePath !== 'string' || !Array.isArray(structuredPatch)) return undefined
  if (structuredPatch.length > 0) {
    const hunks = structuredPatch.map((hunk: Row) => `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@\n${hunk.lines.join('\n')}\n`)
    return [changed(filePath, hunks.join(''))]
  }
  return type === 'create' && typeof content === 'string' ? [added(filePath, content)] : undefined
}

function userOps(row: Row, id: string, at: number | undefined): Op[] {
  // Injected context, except what another agent or session sent.
  if (row.isCompactSummary || row.isVisibleInTranscriptOnly) return []
  if (row.isMeta && !['peer', 'coordinator'].includes(row.origin?.kind)) return []
  const content = row.message?.content
  const parts: Row[] = typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []
  const ops: Op[] = []
  const blocks: Block[] = []
  let role: 'user' | 'system' = 'user'
  for (const part of parts) {
    if (part.type === 'tool_result') {
      const diffs = diffsOf(row.toolUseResult)
      ops.push({ kind: 'result', callId: part.tool_use_id, output: outputOf(part.content), state: part.is_error ? 'error' : 'ok', ...(diffs && { diffs }) })
    } else if (part.type === 'text') {
      const prompt = promptBlocks(part.text)
      if (!prompt) continue
      role = prompt.role
      blocks.push(prompt.block)
    } else if (typeof part.type === 'string') blocks.push(text(`[${part.type}]`))
  }
  if (blocks.length > 0) ops.push({ kind: 'message', id, part: id, role, at, blocks })
  return ops
}

function assistantOps(row: Row, id: string, at: number | undefined): Op[] {
  const blocks: Block[] = []
  for (const part of Array.isArray(row.message?.content) ? (row.message.content as Row[]) : []) {
    if (part.type === 'text' && part.text) blocks.push(text(part.text))
    else if (part.type === 'thinking' && part.thinking) blocks.push({ type: 'thinking', text: part.thinking })
    else if (part.type === 'tool_use') blocks.push({ type: 'tool', callId: part.id, name: part.name, input: part.input, state: 'running' })
  }
  return blocks.length > 0 ? [{ kind: 'message', id: row.message.id ?? id, part: id, role: 'assistant', at, blocks }] : []
}

function systemText(row: Row): string | undefined {
  switch (row.subtype) {
    case 'compact_boundary': return 'Conversation compacted.'
    case 'api_error': return 'API error; Claude Code retried the request.'
    case 'informational': return stringOf(row.content)
    default: return undefined
  }
}

function opsOf(row: Row, offset: number): Op[] {
  const id = stringOf(row.uuid) ?? `@${offset}`
  const at = timeOf(row.timestamp)
  if (row.type === 'user') return userOps(row, id, at)
  if (row.type === 'assistant') return assistantOps(row, id, at)
  if (row.type === 'system') {
    const body = systemText(row)
    return body ? [{ kind: 'message', id, part: id, role: 'system', at, blocks: [notice(body)] }] : []
  }
  // A prompt sent while Claude was working is stored only here.
  if (row.type === 'attachment' && row.attachment?.type === 'queued_command') {
    const { prompt, origin } = row.attachment
    return userOps({ message: { content: prompt }, origin }, id, at)
  }
  return []
}

const copies = new Copies()

const format: Format = {
  variant: async () => 'c',
  copies: (source) => copies.in(source),
  parse({ bytes, offset }: Line) {
    // Bookkeeping rows start with their type, so most need no parsing.
    const type = /^\{"type":"([\w-]+)"/.exec(bytes.toString('latin1', 0, 64))?.[1]
    if (type !== undefined && !SHOWN.has(type)) return []
    const row = parseRow(bytes)
    if (!row) return []
    try {
      return opsOf(row, offset)
    } catch {
      return []
    }
  },
}

interface Facts {
  title?: string
  cwd?: string
  model?: string
  createdAt?: number
  updatedAt: number
}

function promptOf(row: Row): string | undefined {
  if (row.type !== 'user' || row.isMeta) return undefined
  const content = row.message?.content
  const parts: Row[] = typeof content === 'string' ? [{ text: content }] : Array.isArray(content) ? content : []
  return parts.map((part) => titleFrom(part.text)).find(Boolean)
}

async function readFacts(source: Source): Promise<Facts> {
  const head = (await source.head(HEAD_BYTES)).map(parseRow).filter((row) => row !== undefined)
  const tail = source.size > HEAD_BYTES ? (await source.tail(TAIL_BYTES)).map(parseRow).filter((row) => row !== undefined) : head
  const last = <T>(pick: (row: Row) => T | undefined): T | undefined => {
    for (const rows of tail === head ? [tail] : [tail, head]) {
      for (let index = rows.length - 1; index >= 0; index--) {
        const value = pick(rows[index]!)
        if (value !== undefined) return value
      }
    }
    return undefined
  }
  const first = <T>(pick: (row: Row) => T | undefined): T | undefined => {
    for (const row of head) {
      const value = pick(row)
      if (value !== undefined) return value
    }
    return undefined
  }
  return {
    title: last((row) => (row.type === 'custom-title' ? titleFrom(row.customTitle) : undefined))
      ?? last((row) => (row.type === 'ai-title' ? titleFrom(row.aiTitle) : undefined))
      ?? first(promptOf),
    cwd: first((row) => stringOf(row.cwd)) ?? last((row) => stringOf(row.cwd)),
    model: last((row) => (row.type === 'assistant' && row.message?.model !== '<synthetic>' ? stringOf(row.message?.model) : undefined)),
    createdAt: first((row) => timeOf(row.timestamp)),
    updatedAt: last((row) => (SHOWN.has(row.type) ? timeOf(row.timestamp) : undefined)) ?? source.mtime,
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** Session ids that a running Claude Code process has open, and whether it is working. */
async function runningSessions(root: string): Promise<Map<string, 'live' | 'idle'>> {
  const running = new Map<string, 'live' | 'idle'>()
  const names = await readdir(root).catch(() => [])
  // The same folder holds key files. They are never opened.
  const files = names.filter((name) => /^\d+\.json$/.test(name) && isAlive(Number.parseInt(name, 10)))
  for await (const row of mapSome(files, (file) => Source.use(root, file, readSmall))) {
    if (typeof row.sessionId === 'string') running.set(row.sessionId, row.status === 'idle' ? 'idle' : 'live')
  }
  return running
}

const readSmall = async (source: Source): Promise<Row | undefined> => (source.size > 64 * 1024 ? undefined : parseRow(await source.all()))

/** Not derived from anything a client may choose, and says nothing about where the file is. */
const keyOf = (path: string): string => `claude-code:${createHash('sha256').update(path).digest('hex').slice(0, 24)}`

export function createClaudeCodeAdapter({ home }: AdapterOptions): Adapter {
  const projects = join(home, '.claude/projects')
  const processes = join(home, '.claude/sessions')
  const cache = new FactCache<Facts>()
  const descriptions = new FactCache<{ title?: string }>()
  let paths = new Map<string, string>()

  async function scan(): Promise<void> {
    const found = new Map<string, string>()
    for await (const path of walk(projects)) if (TRANSCRIPT.test(path)) found.set(keyOf(path), path)
    paths = found
  }

  async function opener(key: string): Promise<Open> {
    if (!paths.has(key)) await scan()
    const path = paths.get(key)
    if (path === undefined || !await statInside(projects, path)) throw new UnknownSessionError()
    return (use) => Source.use(projects, path, use)
  }

  /** What the parent asked for, from the small file beside a subagent's transcript. */
  async function description(path: string): Promise<string | undefined> {
    const meta = path.replace(/\.jsonl$/, '.meta.json')
    const stat = await statInside(projects, meta)
    if (!stat) return undefined
    return (await descriptions.get(meta, stat, async () => Source.use(projects, meta, async (source) => {
      const row = await readSmall(source)
      return { title: titleFrom(row?.description) }
    })))?.title
  }

  async function summary(key: string, path: string, running: Map<string, 'live' | 'idle'>): Promise<SessionSummary | undefined> {
    const stat = await statInside(projects, path)
    if (!stat) return undefined
    const facts = await cache.get(path, stat, () => Source.use(projects, path, readFacts))
    if (!facts) return undefined
    const nativeId = path.slice(path.lastIndexOf('/') + 1, -'.jsonl'.length)
    const [folder, session] = path.split('/') as [string, string]
    const isSubagent = path.includes('/subagents/')
    const { title, ...rest } = facts
    let status: SessionSummary['status'] = running.get(nativeId) ?? 'idle'
    if (isSubagent) status = running.has(session) && Date.now() - Number(stat.mtimeMs) < RECENT_MS ? 'live' : 'idle'
    const parentKey = isSubagent ? keyOf(`${folder}/${session}.jsonl`) : undefined
    return {
      key,
      agent: 'claude-code',
      nativeId,
      title: (isSubagent ? await description(path) : undefined) ?? title ?? 'Untitled session',
      ...rest,
      status,
      ...(parentKey && paths.has(parentKey) && { parentKey }),
    }
  }

  return {
    kind: 'claude-code',
    roots: () => [projects, processes],
    async *list() {
      const [running] = await Promise.all([runningSessions(processes), scan()])
      const known = new Set(paths.values())
      cache.keep(known)
      descriptions.keep(new Set([...known].map((path) => path.replace(/\.jsonl$/, '.meta.json'))))
      yield* mapSome([...paths], ([key, path]) => summary(key, path, running))
    },
    async read(key, page) {
      const result = await (await opener(key))((source) => readPage(source, format, page))
      if (!result) throw new UnknownSessionError()
      return result
    },
    async *follow(key, tail, signal) {
      yield* followFile(await opener(key), format, tail, signal)
    },
  }
}
