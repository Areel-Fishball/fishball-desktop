/**
 * Writes the synthetic transcripts under `fixtures/home`. Everything here is invented; only the
 * record shapes follow the real formats. Each transcript covers text, thinking, a tool call and its
 * result, a failed tool, a diff, an unknown record type, one malformed line and a cut-off last record.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { FIXTURE_FILES, FIXTURE_HOME } from '../src/fixtures.ts'

const CWD = '/work/demo'
const FILE = `${CWD}/greet.js`
const BEFORE = 'export function greet(name) {\n  return "Hi " + name\n}\n'
const AFTER = 'export function greet(name) {\n  return `Hello, ${name}!`\n}\n'
const HUNK = '@@ -1,3 +1,3 @@\n export function greet(name) {\n-  return "Hi " + name\n+  return `Hello, ${name}!`\n }\n'
const ASK = 'Make the greeting friendlier.'
const THINK = 'I should read the file before changing it.'
const DONE = 'Done. `greet` now returns **Hello, name!**'
const MALFORMED = '{"type":"broken", this is not JSON'

const START = Date.UTC(2026, 0, 5, 9, 0, 0)
const iso = (seconds) => new Date(START + seconds * 1000).toISOString()
const line = (value) => (typeof value === 'string' ? value : JSON.stringify(value)) + '\n'
const jsonl = (rows) => rows.map(line).join('')
/** A final record whose writer has not finished: no closing part, no newline. */
const cut = (row) => JSON.stringify(row).slice(0, -25)

function write(relative, content) {
  const file = join(FIXTURE_HOME, relative)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, content)
}

function claudeCode() {
  const sessionId = '11111111-1111-4111-8111-111111111111'
  let count = 0
  let parentUuid = null
  const row = (type, message, extra = {}) => {
    const uuid = `c0000000-0000-4000-8000-${String(++count).padStart(12, '0')}`
    const value = { parentUuid, isSidechain: false, type, message, uuid, timestamp: iso(count), userType: 'external', cwd: CWD, sessionId, version: '0.0.0', gitBranch: 'main', ...extra }
    parentUuid = uuid
    return value
  }
  const assistant = (id, block, extra) =>
    row('assistant', { model: 'sample-claude', id, type: 'message', role: 'assistant', content: [block], stop_reason: null, usage: { input_tokens: 1, output_tokens: 1 } }, extra)
  const result = (id, content, toolUseResult, isError) =>
    row('user', { role: 'user', content: [{ tool_use_id: id, type: 'tool_result', content, ...(isError && { is_error: true }) }] }, { toolUseResult })

  const rows = [
    { type: 'custom-title', customTitle: 'Sample claude-code session', sessionId },
    row('user', { role: 'user', content: ASK }),
    // One API message is written as several rows that share message.id.
    assistant('msg_1', { type: 'thinking', thinking: THINK, signature: 'sample' }),
    assistant('msg_1', { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: FILE } }),
    result('toolu_1', [{ type: 'text', text: BEFORE }], { type: 'text', file: { filePath: FILE, content: BEFORE, numLines: 3, startLine: 1, totalLines: 3 } }),
    MALFORMED,
    assistant('msg_2', { type: 'tool_use', id: 'toolu_2', name: 'Edit', input: { file_path: FILE, old_string: '"Hi " + name', new_string: '`Hello, ${name}!`' } }),
    result('toolu_2', 'File updated.', {
      filePath: FILE, oldString: '"Hi " + name', newString: '`Hello, ${name}!`', originalFile: BEFORE, userModified: false, replaceAll: false,
      structuredPatch: [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: HUNK.trimEnd().split('\n').slice(1) }],
    }),
    assistant('msg_3', { type: 'tool_use', id: 'toolu_3', name: 'Bash', input: { command: 'npm test' } }),
    result('toolu_3', 'missing script: test', 'Error: missing script: test', true),
    { type: 'sample-future-record', sessionId, value: 1 },
    assistant('msg_4', { type: 'text', text: DONE }),
  ]
  write(FIXTURE_FILES.claudeCode, jsonl(rows) + cut(assistant('msg_5', { type: 'text', text: 'This row is still being written.' })))

  parentUuid = null
  const side = { isSidechain: true, agentId: 'a1' }
  write(FIXTURE_FILES.claudeCodeSubagent, jsonl([
    row('user', { role: 'user', content: 'Check the callers of greet.' }, side),
    assistant('msg_s1', { type: 'text', text: 'There are no other callers.' }, side),
  ]))
}

function codex() {
  const id = '22222222-2222-4222-8222-222222222222'
  let ordinal = 0
  const row = (type, payload) => ({ timestamp: iso(++ordinal), ordinal, type, payload })
  const meta = (sessionId) => row('session_meta', { session_id: sessionId, id: sessionId, timestamp: iso(0), cwd: CWD, originator: 'sample', cli_version: '0.0.0', source: 'cli', model_provider: 'sample' })
  const context = () => row('turn_context', { turn_id: 't1', cwd: CWD, model: 'sample-codex' })
  const item = (value) => row('event_msg', { type: 'item_completed', thread_id: id, turn_id: 't1', item: value, started_at_ms: START, completed_at_ms: START + ordinal * 1000 })
  const response = (payload) => row('response_item', payload)
  const message = (role, text) => response({ type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] })
  const command = (callId, cmd, output, exitCode) => item({
    type: 'CommandExecution', id: callId, process_id: '1', command: ['bash', '-lc', cmd], cwd: CWD, parsed_cmd: [{ type: 'unknown', cmd }], source: 'agent',
    status: exitCode === 0 ? 'completed' : 'failed', aggregated_output: output, exit_code: exitCode, duration: { secs: 0, nanos: 1 },
  })

  const rows = [
    meta(id),
    context(),
    // Both encodings of the same user message and answer: a reader must render only one.
    message('user', ASK),
    item({ type: 'UserMessage', id: 'i1', content: [{ type: 'text', text: ASK, text_elements: [] }] }),
    item({ type: 'Reasoning', id: 'i2', summary_text: [THINK], raw_content: [] }),
    command('i3', `cat ${FILE}`, BEFORE, 0),
    MALFORMED,
    item({ type: 'FileChange', id: 'i4', changes: { [FILE]: { type: 'update', unified_diff: HUNK, move_path: null } }, status: 'completed', stdout: 'File updated.', stderr: '' }),
    command('i5', 'npm test', 'missing script: test', 1),
    item({ type: 'McpToolCall', id: 'i6', server: 'sample', tool: 'lookup', arguments: { q: 'greet' }, status: 'completed', result: { content: [{ type: 'text', text: 'one match' }] }, duration: { secs: 0, nanos: 1 } }),
    row('sample_future_record', { value: 1 }),
    message('assistant', DONE),
    item({ type: 'AgentMessage', id: 'i7', content: [{ type: 'Text', text: DONE }], phase: 'final_answer' }),
  ]
  write(FIXTURE_FILES.codex, jsonl(rows) + cut(item({ type: 'AgentMessage', id: 'i8', content: [{ type: 'Text', text: 'Still being written.' }] })))

  const older = '22222222-2222-4222-8222-222222222220'
  ordinal = 0
  const patch = `*** Begin Patch\n*** Update File: ${FILE}\n${HUNK.replace('@@ -1,3 +1,3 @@', '@@')}*** End Patch\n`
  const compressed = [
    meta(older),
    context(),
    message('user', ASK),
    response({ type: 'reasoning', id: 'r1', summary: [{ type: 'summary_text', text: THINK }], encrypted_content: 'sample' }),
    response({ type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['cat', FILE] }), call_id: 'call_1' }),
    response({ type: 'function_call_output', call_id: 'call_1', output: BEFORE }),
    MALFORMED,
    response({ type: 'custom_tool_call', status: 'completed', call_id: 'call_2', name: 'apply_patch', input: patch }),
    response({ type: 'custom_tool_call_output', call_id: 'call_2', output: [{ type: 'input_text', text: 'File updated.' }] }),
    message('assistant', DONE),
  ]
  write(FIXTURE_FILES.codexZst, zstdCompressSync(Buffer.from(jsonl(compressed) + cut(message('assistant', 'Still being written.')))))
  write(FIXTURE_FILES.codexIndex, jsonl([
    { id: older, thread_name: 'Sample compressed codex session', updated_at: iso(-86_400) },
    { id, thread_name: 'Sample codex session', updated_at: iso(20) },
  ]))
}

function dsh() {
  let seq = 0
  const row = (type, data) => ({ type, seq: ++seq, time: START + seq * 1000, data })
  const text = (value) => [{ type: 'text', text: value }]
  const source = { kind: 'model', provider: 'sample', model: 'sample-dsh' }
  const assistant = (step, content) => row('assistant/message', { turn: 1, step, message: { role: 'assistant', content, source, id: `a${step}` }, usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 }, stream: [] })
  const step = (number, callId, name, input, output, meta, isError = false) => {
    const args = JSON.stringify(input)
    return [
      assistant(number, [...(number === 1 ? [{ type: 'reasoning', text: THINK }] : []), { type: 'tool-call', id: callId, name, arguments: args }]),
      row('tool/call', { turn: 1, step: number, callId, name, arguments: args }),
      row('tool/result', { turn: 1, step: number, message: { role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId, content: text(output), isError, id: `r${number}` }, meta }),
    ]
  }
  const nested = { rootCallId: 'call_4', parentCallId: 'call_4', subCallId: 'call_4/1', name: 'bash', arguments: { command: 'ls' } }
  const batches = [
    [
      { type: 'session', version: 4, id: 'session-33333333-3333-4333-8333-333333333333', createdAt: START, cwd: CWD, isSeeded: false, delegationDepth: 0, agentPreset: 'standard' },
      row('user/message', { content: text(ASK), source: { kind: 'user' }, role: 'user', id: 'u1' }),
      row('request/header', { header: { config: { provider: 'sample', model: 'sample-dsh' }, tools: [] }, reason: 'initial' }),
      row('session/title', { title: 'Sample dsh session', messageSeqs: [1], source: { kind: 'user' } }),
    ],
    step(1, 'call_1', 'read', { path: FILE }, BEFORE, { path: FILE, offset: 1, lines: [], totalLines: 3, lang: 'javascript' }),
    [MALFORMED, ...step(2, 'call_2', 'edit', { path: FILE }, 'File updated.', { path: FILE, diffs: [{ path: FILE, oldText: BEFORE, newText: AFTER }] })],
    step(3, 'call_3', 'bash', { command: 'npm test' }, 'missing script: test', { cwd: CWD }, true),
    [
      row('tool/ptc-dispatch-start', nested),
      row('tool/ptc-dispatch', { ...nested, isError: false, content: text('greet.js'), meta: { cwd: CWD } }),
      row('sample/future-record', { value: 1 }),
      assistant(5, text(DONE)),
    ],
  ]
  const frames = batches.map((rows) => zstdCompressSync(Buffer.from(jsonl(rows))))
  const last = zstdCompressSync(Buffer.from(line(assistant(6, text('This frame is still being written.')))))
  write(FIXTURE_FILES.dsh, Buffer.concat([...frames, last.subarray(0, -20)]))
}

function antigravity() {
  let index = 0
  const row = (type, source, extra, status = 'DONE') => ({ step_index: index++, source, type, status, created_at: iso(index), ...extra })
  const planner = (extra) => row('PLANNER_RESPONSE', 'MODEL', { model: 'sample-antigravity', input_tokens: 1, output_tokens: 1, ...extra })
  const rows = [
    row('USER_INPUT', 'USER_EXPLICIT', { content: ASK }),
    planner({ thinking: THINK, tool_calls: [{ name: 'view_file', args: { Path: FILE } }] }),
    row('GENERIC', 'MODEL', { content: BEFORE }),
    MALFORMED,
    // The transcript has no unified diff: the edit is only in the call's arguments.
    planner({ tool_calls: [{ name: 'edit_file', args: { Path: FILE, Target: '"Hi " + name', Replacement: '`Hello, ${name}!`' } }] }),
    row('GENERIC', 'MODEL', { content: 'File updated.' }),
    planner({ tool_calls: [{ name: 'run_command', args: { CommandLine: 'npm test', WaitMsBeforeAsync: 1000, toolSummary: 'Run tests' } }] }),
    row('GENERIC', 'MODEL', { content: '', error: 'missing script: test' }, 'ERROR'),
    row('SAMPLE_FUTURE_RECORD', 'SYSTEM', { content: 'ignored' }),
    planner({ content: DONE }),
  ]
  write(FIXTURE_FILES.antigravity, jsonl(rows) + cut(planner({ content: 'This row is still being written.' })))
}

rmSync(FIXTURE_HOME, { recursive: true, force: true })
claudeCode()
codex()
dsh()
antigravity()
