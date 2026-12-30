/** Turns DSH session rows into messages. Rows of older formats become v4 rows first. */
import type { Block, Message } from '@fishball-desktop/contract'
import { asArray, asNumber, asObject, asString, isObject, parseObject, type Json } from './dsh-shared.ts'
import { unifiedDiff } from './dsh-unified-diff.ts'

type ToolBlock = Extract<Block, { type: 'tool' }>

const MESSAGE_ROWS = ['user/message', 'assistant/message', 'turn/end', 'compaction/summary']
const TOOL_ROWS = ['tool/call', 'tool/result', 'tool/ptc-dispatch-start', 'tool/ptc-dispatch']
export const TRANSCRIPT_ROWS: ReadonlySet<string> = new Set([...MESSAGE_ROWS, ...TOOL_ROWS])

/** Older names of the rows we use. The full lists are in DSH's `dsh-session-format-v0-to-v1` and `-v2-to-v3`. */
const RENAMED_ROWS: Readonly<Record<string, string>> = {
  'steering/message': 'user/message',
  'compact/summary': 'compaction/summary',
  'tool/code-dispatch-start': 'tool/ptc-dispatch-start',
  'tool/code-dispatch': 'tool/ptc-dispatch',
}
/** Plugins that v4 knows by another name than v0 to v3; from DSH's `dsh-session-format-v3-to-v4`. */
const RENAMED_PLUGINS: Readonly<Record<string, string>> = { compact: 'compact-checkpoint', 'tools-code-mode': 'ptc-mode', 'tools-ptc': 'ptc-mode' }

/**
 * A row of format v0 to v3 in the shape of v4, as far as the viewer reads it; a v4 row stays as it is. These are the
 * steps of DSH's own migrations, which cannot be used here: they need the whole file and refuse one they do not fully know.
 */
function asV4(row: Json): Json {
  const type = RENAMED_ROWS[row.type as string] ?? row.type
  const data = asObject(row.data)
  const as = (changed: Json): Json => ({ ...row, type, data: changed })
  switch (type) {
    case 'user/message': {
      const message = isObject(data.message) ? data.message : data
      const { plugin, ...source } = asObject(message.source)
      const kind = source.kind === 'plugin' && typeof plugin === 'string' ? RENAMED_PLUGINS[plugin] ?? plugin : source.kind
      return as({ ...message, source: { ...source, kind } })
    }
    case 'assistant/message':
      // Before messages had an envelope, the model was named in `provenance`.
      return isObject(data.message) ? row : as({ ...data, message: { content: data.content, source: data.provenance } })
    case 'tool/result': {
      if (!isObject(data.message)) return as({ ...data, message: { toolCallId: data.callId, content: data.content, isError: data.isError } })
      const wrapper = asObject(asArray(data.message.content)[0])
      return wrapper.type === 'tool-result' ? as({ ...data, message: wrapper }) : row
    }
    case 'turn/end': {
      const reason = asObject(data.reason)
      return reason.kind === 'error' && !isObject(reason.error) ? as({ ...data, reason: { ...reason, error: reason.failure ?? { message: reason.message } } }) : row
    }
    default:
      return type === row.type ? row : { ...row, type }
  }
}

/** Context that DSH injects for the model on every turn. Nobody wrote it, so it is not shown. */
const CONTEXT_FORMS = new Set(['snapshot', 'catalog', 'instructions'])
const CONTEXT_KINDS = new Set(['ptc-mode', 'working-directory'])

/**
 * Rows of one decompressed frame, as v4 rows. `wants` is asked line by line, before the line is decoded: most bytes belong to
 * rows that the viewer does not use, and a caller can lose interest in a type once it has found what it needs.
 */
export function* rowsOf(frame: Buffer, wants: (type: string) => boolean): Generator<Json> {
  for (let start = 0; start < frame.length; ) {
    const newline = frame.indexOf(0x0a, start)
    const end = newline === -1 ? frame.length : newline
    const type = /^\{"type":"([^"\\]*)"/.exec(frame.toString('latin1', start, Math.min(end, start + 80)))?.[1]
    if (end > start && (type === undefined || wants(RENAMED_ROWS[type] ?? type))) {
      const parsed = parseObject(frame.toString('utf8', start, end))
      const row = parsed && asV4(parsed)
      if (row && wants(row.type as string)) yield row
    }
    start = end + 1
  }
}

export function contentText(content: unknown): string {
  return asArray(content).map((part) => {
    const { type, text } = asObject(part)
    if (type === 'text') return asString(text) ?? ''
    return type === 'image' ? '[image]' : ''
  }).filter(Boolean).join('\n')
}

function diffsOf(meta: unknown): ToolBlock['diffs'] {
  const diffs = asArray(asObject(meta).diffs).flatMap((value) => {
    const { path, oldText, newText } = asObject(value)
    if (typeof path !== 'string' || typeof newText !== 'string' || (oldText !== null && typeof oldText !== 'string')) return []
    const diff = unifiedDiff(path, oldText, newText)
    return diff ? [{ path, unified: diff.unified }] : []
  })
  return diffs.length ? diffs : undefined
}

function argumentsOf(value: unknown): unknown {
  if (typeof value !== 'string') return value ?? {}
  try {
    return JSON.parse(value)
  } catch {
    return value
  }
}

/** What a `user/message` row is: a person or another agent speaking, a notice, or nothing to show. */
function userBlocks(row: Json): Pick<Message, 'role' | 'blocks'> | undefined {
  const data = asObject(row.data)
  const source = asObject(data.source)
  const kind = asString(source.kind)
  const notice = (text: string) => ({ role: 'system' as const, blocks: [{ type: 'notice' as const, text }] })
  if (isObject(row.surfaceOp)) {
    // These rows replace earlier ones for the model only; the viewer keeps the originals.
    if (kind === 'compact-checkpoint') return undefined // `compaction/summary` already says so
    return kind === 'dsh-rewind' ? notice('Conversation rewound.') : undefined
  }
  if (CONTEXT_FORMS.has(source.form as string) || CONTEXT_KINDS.has(kind as string)) return undefined
  const text = contentText(data.content)
  if (!text) return undefined
  return kind === undefined || kind === 'user' || kind === 'agent-message' ? { role: 'user', blocks: [{ type: 'text', text }] } : notice(text)
}

/** The message a row starts, or undefined. Needs no other row, so pages can be counted from the end. */
export function messageOf(row: Json): Message | undefined {
  const seq = asNumber(row.seq)
  if (seq === undefined) return undefined
  const make = (role: Message['role'], blocks: Block[]): Message => {
    const at = asNumber(row.time)
    return { id: String(seq), seq, role, ...(at !== undefined && { at }), blocks }
  }
  const data = asObject(row.data)
  switch (row.type) {
    case 'user/message': {
      const user = userBlocks(row)
      return user && make(user.role, user.blocks)
    }
    case 'assistant/message': {
      const blocks = asArray(asObject(data.message).content).flatMap((value): Block[] => {
        const part = asObject(value)
        const text = asString(part.text)
        if (part.type === 'text' && text) return [{ type: 'text', text }]
        if (part.type === 'reasoning' && text) return [{ type: 'thinking', text }]
        if (part.type === 'tool-call' && typeof part.id === 'string') return [toolBlock(part.id, part)]
        return []
      })
      return blocks.length ? make('assistant', blocks) : undefined
    }
    case 'turn/end': {
      const reason = asObject(data.reason)
      if (reason.kind !== 'error') return undefined
      const detail = asString(asObject(reason.error).message)
      return make('system', [{ type: 'notice', text: detail ? `Turn failed: ${detail}` : 'Turn failed.' }])
    }
    case 'compaction/summary':
      return make('system', [{ type: 'notice', text: 'Conversation compacted.' }])
    default:
      return undefined
  }
}

const toolBlock = (callId: string, call: Json): ToolBlock =>
  ({ type: 'tool', callId, name: asString(call.name) ?? 'tool', input: argumentsOf(call.arguments), state: 'running' })

/** Feeds on rows in file order. Tool rows always belong to the latest assistant message. */
export class DshTranscript {
  private current: Message | undefined

  /** Messages the row created or changed. The same objects change again later. */
  push(row: Json): Message[] {
    const data = asObject(row.data)
    const changed: Message[] = []
    switch (row.type) {
      case 'tool/call':
        if (this.addCall(asString(data.callId), data)) changed.push(this.current!)
        break
      case 'tool/ptc-dispatch-start':
      case 'tool/ptc-dispatch':
        if (this.addCall(asString(data.subCallId), data, asString(data.parentCallId))) changed.push(this.current!)
        if (row.type === 'tool/ptc-dispatch' && this.settle(asString(data.subCallId), data.content, data) && !changed.length) changed.push(this.current!)
        break
      case 'tool/result': {
        // A result that replaces an earlier one is the shortened copy kept for the model.
        if (isObject(row.surfaceOp)) break
        const message = asObject(data.message)
        const source = asObject(message.source)
        if (this.settle(asString(message.toolCallId) ?? asString(source.callId), message.content, { ...data, isError: message.isError })) changed.push(this.current!)
        break
      }
      case 'turn/end':
        if (this.closeTurn()) changed.push(this.current!)
        break
    }
    const message = messageOf(row)
    if (row.type === 'assistant/message') this.current = message
    if (message) changed.push(message)
    return changed
  }

  private find(callId: string | undefined): ToolBlock | undefined {
    return this.current?.blocks.find((block): block is ToolBlock => block.type === 'tool' && block.callId === callId)
  }

  /** A nested call goes after its parent and the parent's earlier calls. */
  private addCall(callId: string | undefined, call: Json, parentId?: string): boolean {
    if (!this.current || callId === undefined || this.find(callId)) return false
    const { blocks } = this.current
    if (parentId === undefined) {
      blocks.push(toolBlock(callId, call))
      return true
    }
    const parent = this.find(parentId)
    if (!parent) return false
    let at = blocks.indexOf(parent) + 1
    for (let next = blocks[at]; next?.type === 'tool' && this.nestedIn.get(next)?.has(parent); next = blocks[at]) at++
    const block = toolBlock(callId, call)
    this.nestedIn.set(block, new Set([parent, ...(this.nestedIn.get(parent) ?? [])]))
    blocks.splice(at, 0, block)
    return true
  }

  /** Every ancestor of each nested call. */
  private readonly nestedIn = new WeakMap<ToolBlock, Set<ToolBlock>>()

  private settle(callId: string | undefined, content: unknown, result: Json): boolean {
    const block = this.find(callId)
    if (!block) return false
    block.state = result.isError === true ? 'error' : 'ok'
    block.output = contentText(content)
    const diffs = diffsOf(result.meta)
    if (diffs) block.diffs = diffs
    return true
  }

  /** A call without a result when its turn ends will not get one. */
  private closeTurn(): boolean {
    let changed = false
    for (const block of this.current?.blocks ?? []) {
      if (block.type !== 'tool' || block.state !== 'running') continue
      block.state = 'error'
      changed = true
    }
    return changed
  }
}
