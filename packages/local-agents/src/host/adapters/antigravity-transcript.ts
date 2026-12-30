/** Turns the rows of an Antigravity `transcript_full.jsonl` into messages. */
import type { Block, Message } from '@fishball-desktop/contract'
import { asArray, asNumber, asObject, asString, isObject, parseObject, type Json } from './dsh-shared.ts'
import { unifiedDiff } from './dsh-unified-diff.ts'

type ToolBlock = Extract<Block, { type: 'tool' }>

/** Complete rows only: a last line that is still being written does not parse yet. */
export function parseTranscript(text: string): Json[] {
  return text.split('\n').flatMap((line) => {
    const row = line ? parseObject(line) : undefined
    return row && asNumber(row.step_index) !== undefined ? [row] : []
  })
}

/** What the person typed, without the state that the app wraps around it. */
export function promptOf(row: Json): string {
  const content = asString(row.content) ?? ''
  const requests = [...content.matchAll(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/g)].map((match) => match[1]!.trim())
  const text = requests.length ? requests.join('\n') : content
  return [text, ...asArray(row.media).map(() => '[image]')].filter(Boolean).join('\n')
}

/** Latest row of every step, in step order. */
function latestSteps(rows: Json[]): [number, Json][] {
  const steps = new Map<number, Json>()
  for (const row of rows) {
    const step = row.step_index as number
    const earlier = steps.get(step)
    // A new prompt on a used step is a rewind: the steps after it belong to the abandoned branch.
    if (row.type === 'USER_INPUT' && earlier && (earlier.type !== 'USER_INPUT' || earlier.created_at !== row.created_at)) {
      for (const later of [...steps.keys()]) if (later > step) steps.delete(later)
    }
    steps.set(step, row)
  }
  return [...steps].sort(([a], [b]) => a - b)
}

const isFailed = (status: unknown): boolean => status === 'ERROR' || status === 'CANCELED' || status === 'INVALID'

/** The tool's own words, without the timestamps put before them (sometimes twice). */
const outputOf = (row: Json): string => (asString(row.content) ?? '').replace(/^(?:(?:Created|Completed) At: [^\n]*(?:\n|$))+/, '')

function applyResult(block: ToolBlock, row: Json): void {
  const output = [outputOf(row), asString(row.error), ...asArray(row.media).map(() => '[image]')].filter(Boolean).join('\n')
  const exitCode = asNumber(row.exit_code) ?? 0
  block.state = row.status === 'RUNNING' ? 'running' : isFailed(row.status) || exitCode !== 0 ? 'error' : 'ok'
  block.output = output
  const diff = block.state === 'ok' ? diffOf(block, output) : undefined
  if (diff) block.diffs = [diff]
}

/**
 * The transcript has no diff. An edit's arguments become one only when the output confirms it: a single
 * replacement at a known line with matching line counts, or a write that created the file.
 */
function diffOf({ name, input }: ToolBlock, output: string): { path: string; unified: string } | undefined {
  const { Path: path, Target: target, Replacement: replacement, Content: content } = asObject(input)
  if (typeof path !== 'string') return undefined
  if (name === 'write_file' && typeof content === 'string' && output.startsWith('Created file.')) {
    const diff = unifiedDiff(path, null, content, { created: true })
    return diff && { path, unified: diff.unified }
  }
  if (name !== 'edit_file' || typeof target !== 'string' || typeof replacement !== 'string') return undefined
  const match = /^Made 1 replacement in .* starting at line (\d+) \(\+(\d+)\/-(\d+) lines\)/.exec(output)
  if (!match) return undefined
  const diff = unifiedDiff(path, target, replacement, { startLine: Number(match[1]) })
  if (!diff) return undefined
  // Antigravity may count unchanged lines between two changes on both sides; ours never counts more than it does.
  const extra = Number(match[2]) - diff.added
  return extra >= 0 && extra === Number(match[3]) - diff.removed ? { path, unified: diff.unified } : undefined
}

/** A system message, without the envelope that explains it to the model. */
const systemText = (row: Json): string => {
  const content = asString(row.content) ?? ''
  return (/\n<SYSTEM_MESSAGE>\n?([\s\S]*)<\/SYSTEM_MESSAGE>/.exec(content)?.[1] ?? content).trim()
}

const TASK_STARTED = /^Tool is running as a background task with task id: (\S+)/m
const TASK_ENDED = /content=Task id "([^"]+)" (finished|was canceled) with result:/

export function buildMessages(rows: Json[]): Message[] {
  const steps = latestSteps(rows)
  const messages: Message[] = []
  /** Commands moved to the background; their step stays RUNNING and a system message reports the end. */
  const tasks = new Map<string, ToolBlock>()

  const add = (step: number, row: Json, role: Message['role'], blocks: Block[]): void => {
    if (!blocks.length) return
    const at = Date.parse(asString(row.created_at) ?? '')
    messages.push({ id: String(step), seq: step, role, ...(Number.isFinite(at) && { at }), blocks })
  }
  /** Output steps already shown inside their call. */
  const claimed = new Set<number>()
  const notice = (text: string): Block[] => (text ? [{ type: 'notice', text }] : [])

  for (let at = 0; at < steps.length; at++) {
    const [step, row] = steps[at]!
    switch (row.type) {
      case 'USER_INPUT': {
        const text = promptOf(row)
        add(step, row, 'user', text ? [{ type: 'text', text }] : [])
        break
      }
      case 'PLANNER_RESPONSE': {
        const blocks: Block[] = []
        const thinking = asString(row.thinking)
        const text = asString(row.content)
        if (thinking) blocks.push({ type: 'thinking', text: thinking })
        if (text) blocks.push({ type: 'text', text })
        const calls = asArray(row.tool_calls).filter(isObject).map((call, index): ToolBlock => ({
          type: 'tool', callId: `${step}/${index}`, name: asString(call.name) ?? 'tool', input: call.args ?? {}, state: 'running',
        }))
        // Outputs are the GENERIC steps up to the next answer or prompt, in call order.
        const results: [number, Json][] = []
        let end = at + 1
        for (; end < steps.length && steps[end]![1].type !== 'PLANNER_RESPONSE' && steps[end]![1].type !== 'USER_INPUT'; end++) {
          if (steps[end]![1].type === 'GENERIC') results.push(steps[end]!)
        }
        // Parallel calls can finish out of order. While one is missing, its empty step number keeps its place.
        const others = (until: number) => steps.slice(at + 1, end).filter(([other, value]) => other < until && value.type !== 'GENERIC').length
        for (const [index, [resultStep, result]] of results.entries()) {
          const call = calls[results.length < calls.length ? resultStep - step - 1 - others(resultStep) : index]
          if (!call) continue
          applyResult(call, result)
          claimed.add(resultStep)
          const task = call.state === 'running' ? TASK_STARTED.exec(call.output ?? '')?.[1] : undefined
          if (task) tasks.set(task, call)
        }
        if (end < steps.length || isFailed(row.status)) {
          for (const call of calls) if (call.output === undefined) call.state = 'error'
        }
        if (isFailed(row.status)) blocks.push(...notice(row.status === 'CANCELED' ? 'Canceled.' : 'Response failed.'))
        add(step, row, 'assistant', [...blocks, ...calls])
        break
      }
      case 'GENERIC': {
        if (claimed.has(step)) break
        const block: ToolBlock = { type: 'tool', callId: String(step), name: 'tool', input: {}, state: 'running' }
        applyResult(block, row)
        add(step, row, 'assistant', [block])
        break
      }
      case 'SYSTEM_MESSAGE': {
        const text = systemText(row)
        const ended = TASK_ENDED.exec(text)
        const task = ended ? tasks.get(ended[1]!) : undefined
        if (task) {
          const exitCode = /^Command exited with code (-?\d+)/m.exec(text)?.[1] ?? '0'
          task.state = ended![2] === 'finished' && exitCode === '0' ? 'ok' : 'error'
        }
        add(step, row, 'system', notice(text))
        break
      }
      case 'ERROR_MESSAGE':
        add(step, row, 'system', notice(asString(row.error) || asString(row.content) || ''))
        break
      case 'CHECKPOINT':
        add(step, row, 'system', notice('Conversation compacted.'))
        break
    }
  }
  return messages
}

/** The agent stops with an answer that calls no tool. */
export function isTurnOpen(rows: Json[]): boolean {
  const last = rows.findLast((row) => row.type === 'PLANNER_RESPONSE' || row.type === 'USER_INPUT' || row.type === 'GENERIC')
  if (!last) return false
  return last.type !== 'PLANNER_RESPONSE' || (!isFailed(last.status) && (last.status === 'RUNNING' || asArray(last.tool_calls).length > 0))
}
