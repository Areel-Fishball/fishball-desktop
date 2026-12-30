/** Codex: `rollout-*.jsonl` and `.jsonl.zst` in `~/.codex/sessions` and `~/.codex/archived_sessions`. */
import { join } from 'node:path'
import { UnknownSessionError, type Adapter, type Block, type SessionSummary } from '@fishball-desktop/contract'
import { added, changed, deleted, type FileDiff } from '../diff.ts'
import { mapSome, parseRow, Source, statInside, walk, type Line } from '../files.ts'
import { FactCache, stringOf, timeOf, titleFrom } from '../summary.ts'
import { followFile, readPage, type Format, type Op, type Open } from '../transcript.ts'
import type { AdapterOptions } from './registry.ts'

const FOLDERS = ['sessions', 'archived_sessions']
const HEAD_BYTES = 512 * 1024
const TAIL_BYTES = 64 * 1024
const RECENT_MS = 10 * 60_000
/** A resumed session continues in a second file, whose name has two ids. The whole part is unique. */
const ROLLOUT = /(?:^|\/)rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-([0-9a-f-]{36}(?:_[0-9a-f-]{36})?)\.jsonl(?:\.zst)?$/
/** The newer encoding, `event_msg/item_completed`, and the older one, `response_item`. A file can hold both. */
const ITEMS = 'i'
const RESPONSES = 'r'
/**
 * What Codex itself sends as a user message starts with one of these tags. Those with an underscore are recognized by it, as no HTML
 * or usual XML tag has one; the names are in `codex-rs/protocol/src/protocol.rs` and `codex-rs/core/src/context`.
 */
const CONTEXT = /^\s*<(?:[a-z]+(?:_[a-z]+)+|skill|tools|filesystem|INSTRUCTIONS)[\s>]/i
const BOOKKEEPING = new Set(['session_meta', 'turn_context', 'world_state', 'compacted', 'token_usage_record'])

type Row = Record<string, any>
type Tool = Extract<Block, { type: 'tool' }>

const notice = (text: string): Block[] => [{ type: 'notice', text }]
const texts = (parts: unknown): Block[] =>
  (Array.isArray(parts) ? (parts as Row[]) : []).flatMap((part): Block[] => {
    if (typeof part.text === 'string') return part.text.trim() ? [{ type: 'text', text: part.text }] : []
    return typeof part.type === 'string' ? [{ type: 'text', text: `[${part.type}]` }] : []
  })
const thinking = (parts: unknown): Block[] =>
  (Array.isArray(parts) ? parts : []).flatMap((part): Block[] => {
    const text = typeof part === 'string' ? part : part?.text
    return typeof text === 'string' && text.trim() ? [{ type: 'thinking', text }] : []
  })

function outputOf(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map((part: Row) => (typeof part?.text === 'string' ? part.text : `[${part?.type ?? 'data'}]`)).join('\n')
  return value === undefined || value === null ? '' : JSON.stringify(value, null, 2)
}

/** Shows `bash -lc <script>` as the script. */
function commandLine(command: unknown): string {
  if (!Array.isArray(command)) return typeof command === 'string' ? command : ''
  return command.length === 3 && /^-l?c$/.test(command[1]) ? command[2] : command.join(' ')
}

function fileDiff(path: string, change: Row): FileDiff | undefined {
  if (typeof change.unified_diff === 'string') return changed(path, change.unified_diff, stringOf(change.move_path))
  if (typeof change.content !== 'string') return undefined
  return change.type === 'delete' ? deleted(path, change.content) : added(path, change.content)
}

const STATES: Record<string, Tool['state']> = { completed: 'ok', in_progress: 'running' }

function itemBlocks(item: Row): Block[] {
  const tool = (name: string, input: unknown, output: unknown, extra: Partial<Tool> = {}): Block[] => [
    { type: 'tool', callId: String(item.id), name, input, output: outputOf(output), state: typeof item.status === 'string' ? STATES[item.status] ?? 'error' : 'ok', ...extra },
  ]
  switch (item.type) {
    case 'UserMessage':
    case 'AgentMessage':
      return texts(item.content)
    case 'Reasoning': {
      const summary = thinking(item.summary_text)
      return summary.length > 0 ? summary : thinking(item.raw_content)
    }
    case 'CommandExecution':
      return tool('shell', { command: commandLine(item.command), cwd: item.cwd }, item.aggregated_output)
    case 'FileChange': {
      const changes = Object.entries((item.changes ?? {}) as Record<string, Row>)
      const diffs = changes.flatMap(([path, change]) => fileDiff(path, change) ?? [])
      return tool('apply_patch', { files: changes.map(([path]) => path) }, [item.stdout, item.stderr].filter(Boolean).join('\n'), { diffs })
    }
    case 'McpToolCall':
      return tool(`${item.server}.${item.tool}`, item.arguments, item.error ? item.error.message ?? item.error : item.result?.content, item.result?.isError || item.error ? { state: 'error' } : {})
    case 'Extension':
      return tool(String(item.kind), { query: item.query, action: item.action }, item.results)
    case 'ImageView':
      return tool('view_image', { path: item.path }, '')
    case 'FunctionCallOutput':
      return tool([item.namespace, item.name].filter(Boolean).join('.'), undefined, item.output)
    case 'CollabAgentToolCall':
      return tool(String(item.tool), { prompt: item.prompt, model: item.model, agents: item.receiver_thread_ids }, '')
    case 'SubAgentActivity':
      return notice(`Subagent ${item.agent_path ?? ''}: ${item.kind}`)
    case 'ContextCompaction':
      return notice('Conversation compacted.')
    default:
      return []
  }
}

const roleOf = (type: unknown) => (type === 'UserMessage' ? 'user' : type === 'SubAgentActivity' || type === 'ContextCompaction' ? 'system' : 'assistant')

/** The files in an `apply_patch` text, which has no line numbers. */
function patchDiffs(patch: string): FileDiff[] {
  return patch.split(/^\*\*\* (?=(?:Add|Update|Delete) File: )/m).slice(1).map((section) => {
    const [, action, path] = /^(\w+) File: (.*)/.exec(section)!
    const lines = section.split('\n').slice(1)
    const moved = lines.find((line) => line.startsWith('*** Move to: '))?.slice('*** Move to: '.length)
    const body = lines.filter((line) => !line.startsWith('*** ') && line !== '').join('\n')
    if (action === 'Add') return added(path!, `${body.replace(/^\+/gm, '')}\n`)
    return action === 'Delete' ? deleted(path!, '') : changed(path!, body, moved)
  })
}

function parseArguments(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

/** Older outputs are JSON text with the exit code inside; newer ones are plain. */
function callResult(output: unknown): Pick<Tool, 'output' | 'state'> {
  const parsed = typeof output === 'string' && output.startsWith('{') ? parseArguments(output) as Row : undefined
  if (typeof parsed?.output !== 'string') return { output: outputOf(output), state: 'ok' }
  return { output: parsed.output, state: parsed.metadata?.exit_code ? 'error' : 'ok' }
}

function responseOps(payload: Row, id: string, at: number | undefined): Op[] {
  const message = (role: 'user' | 'assistant', blocks: Block[]): Op[] => (blocks.length > 0 ? [{ kind: 'message', id, part: id, role, at, blocks }] : [])
  const call = (name: string, input: unknown, extra: Partial<Tool> = {}) =>
    message('assistant', [{ type: 'tool', callId: String(payload.call_id), name, input, state: 'running', ...extra }])
  switch (payload.type) {
    case 'message':
      if (payload.role === 'assistant') return message('assistant', texts(payload.content))
      // Codex sends its own context as user messages wrapped in a tag.
      return payload.role === 'user' ? message('user', texts(payload.content).filter((block) => block.type === 'text' && !CONTEXT.test(block.text))) : []
    case 'reasoning':
      return message('assistant', thinking(payload.summary))
    case 'function_call':
      return call(payload.name, parseArguments(payload.arguments))
    case 'local_shell_call':
      return call('shell', { command: commandLine(payload.action?.command) })
    case 'custom_tool_call': {
      const diffs = payload.name === 'apply_patch' && typeof payload.input === 'string' ? patchDiffs(payload.input) : undefined
      return call(payload.name, payload.input, diffs && { diffs })
    }
    case 'function_call_output':
    case 'custom_tool_call_output':
      return [{ kind: 'result', callId: String(payload.call_id), ...callResult(payload.output) }]
    default:
      return []
  }
}

function opsOf(row: Row, offset: number, variant: string): Op[] {
  const { payload } = row
  const at = timeOf(row.timestamp)
  const position = String(row.ordinal ?? `@${offset}`)
  if (row.type === 'response_item') return variant === RESPONSES ? responseOps(payload, `r${position}`, at) : []
  if (row.type !== 'event_msg') return []
  if (payload.type === 'turn_aborted') return [{ kind: 'message', id: `n${position}`, part: '', role: 'system', at, blocks: notice('Turn interrupted.') }]
  if (payload.type !== 'item_completed' || variant !== ITEMS) return []
  const blocks = itemBlocks(payload.item)
  // Several reasoning items can share one id, so the position is what makes it unique.
  const id = `${payload.item.id}:${position}`
  return blocks.length > 0 ? [{ kind: 'message', id, part: '', role: roleOf(payload.item.type), at, blocks }] : []
}

const format: Format = {
  async variant(source) {
    for await (const { bytes, offset } of source.lines()) {
      if (offset === 0 && parseRow(bytes)?.payload?.history_mode === 'paginated') return ITEMS
      if (bytes.includes('"type":"item_completed"')) return ITEMS
    }
    return RESPONSES
  },
  parse({ bytes, offset }: Line, variant) {
    // The row's own type is the first one in it. Skipping by it avoids parsing most of a large file.
    const type = /"type":"(\w+)"/.exec(bytes.toString('latin1', 0, 160))?.[1]
    if (type !== undefined && (BOOKKEEPING.has(type) || (variant === ITEMS && type === 'response_item'))) return []
    const row = parseRow(bytes)
    if (!row) return []
    try {
      return opsOf(row, offset, variant)
    } catch {
      return []
    }
  },
}

interface Facts {
  nativeId?: string
  title?: string
  cwd?: string
  model?: string
  createdAt?: number
  updatedAt: number
  parentId?: string
  /** Whether the last turn seen near the end is unfinished; undefined if that cannot be told. */
  working?: boolean
}

async function readFacts(source: Source): Promise<Facts> {
  const facts: Facts = { updatedAt: source.mtime }
  let agent: string | undefined
  for await (const line of source.lines()) {
    if (line.end > HEAD_BYTES) break
    const row = parseRow(line.bytes)
    const payload = row?.payload
    if (!row || typeof payload !== 'object' || payload === null) continue
    if (row.type === 'session_meta' && facts.nativeId === undefined) {
      facts.nativeId = stringOf(payload.id)
      facts.cwd = stringOf(payload.cwd)
      facts.createdAt = timeOf(payload.timestamp) ?? timeOf(row.timestamp)
      facts.parentId = stringOf(payload.parent_thread_id)
      agent = stringOf(payload.agent_nickname) ?? stringOf(payload.agent_path)
    }
    if (row.type === 'turn_context') facts.model ??= stringOf(payload.model)
    const content = payload.type === 'item_completed' && payload.item?.type === 'UserMessage' ? payload.item.content
      : payload.type === 'message' && payload.role === 'user' ? payload.content : undefined
    if (Array.isArray(content)) facts.title ??= content.map((part) => titleFrom(part?.text, CONTEXT)).find(Boolean)
    if (facts.title && facts.model) break
  }
  facts.title = agent ?? facts.title
  // Compressed files are finished, and cannot be read from the end.
  if (source.compressed) return { ...facts, working: false }
  for (const bytes of (await source.tail(TAIL_BYTES)).reverse()) {
    const row = parseRow(bytes)
    if (!row) continue
    if (facts.updatedAt === source.mtime) facts.updatedAt = timeOf(row.timestamp) ?? source.mtime
    const event = row.type === 'event_msg' ? row.payload?.type : undefined
    if (event === 'task_started') facts.working = true
    if (event === 'task_complete' || event === 'turn_aborted') facts.working = false
    if (facts.working !== undefined) break
  }
  return facts
}

interface Place {
  root: string
  path: string
}

export function createCodexAdapter({ home }: AdapterOptions): Adapter {
  const base = join(home, '.codex')
  const roots = FOLDERS.map((folder) => join(base, folder))
  const cache = new FactCache<Facts>()
  const names = new FactCache<Map<string, string>>()
  let places = new Map<string, Place>()

  async function scan(): Promise<void> {
    const found = new Map<string, Place>()
    let failed: unknown
    for (const root of roots) {
      try {
        for await (const path of walk(root)) {
          const id = ROLLOUT.exec(path)?.[1]
          if (id === undefined) continue
          const key = `codex:${id}`
          // While Codex compresses or restores a file both can exist. The plain one is the one it appends to.
          if (!found.has(key) || found.get(key)!.path.endsWith('.zst')) found.set(key, { root, path })
        }
      } catch (error) {
        failed = error
      }
    }
    if (failed && found.size === 0) throw failed
    places = found
  }

  async function opener(key: string): Promise<Open> {
    if (!places.has(key)) await scan()
    if (!places.has(key)) throw new UnknownSessionError()
    return async (use) => {
      const current = places.get(key)
      let result = current && await Source.use(current.root, current.path, use)
      if (result === undefined) {
        // Codex archives and compresses sessions, which moves the file.
        await scan()
        const moved = places.get(key)
        if (moved && moved.path !== current?.path) result = await Source.use(moved.root, moved.path, use)
      }
      return result
    }
  }

  async function threadNames(): Promise<Map<string, string>> {
    const file = 'session_index.jsonl'
    try {
      const stat = await statInside(base, file)
      return stat && await names.get(file, stat, () => Source.use(base, file, async (source) => {
        const found = new Map<string, string>()
        for await (const { bytes } of source.lines()) {
          const row = parseRow(bytes)
          const name = titleFrom(row?.thread_name)
          if (name && typeof row?.id === 'string') found.set(row.id, name)
        }
        return found
      })) || new Map()
    } catch {
      return new Map()
    }
  }

  async function summary(key: string, { root, path }: Place, titles: Map<string, string>): Promise<SessionSummary | undefined> {
    const stat = await statInside(root, path)
    if (!stat) return undefined
    const facts = await cache.get(join(root, path), stat, () => Source.use(root, path, readFacts))
    if (!facts) return undefined
    const nativeId = facts.nativeId ?? key.slice('codex:'.length)
    const { cwd, model, createdAt, updatedAt, working, parentId } = facts
    const recent = Date.now() - Number(stat.mtimeMs) < RECENT_MS
    const parentKey = `codex:${parentId}`
    return {
      key,
      agent: 'codex',
      nativeId,
      title: titles.get(nativeId) ?? facts.title ?? 'Untitled session',
      ...(cwd && { cwd }),
      ...(model && { model }),
      ...(createdAt !== undefined && { createdAt }),
      updatedAt,
      status: recent && working !== false ? 'live' : 'idle',
      ...(parentId && places.has(parentKey) && { parentKey }),
    }
  }

  return {
    kind: 'codex',
    roots: () => roots,
    async *list() {
      const [titles] = await Promise.all([threadNames(), scan()])
      cache.keep(new Set([...places.values()].map(({ root, path }) => join(root, path))))
      // Compressed files need decoding, so do fewer at once than for plain ones.
      yield* mapSome([...places], ([key, place]) => summary(key, place, titles), 8)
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
