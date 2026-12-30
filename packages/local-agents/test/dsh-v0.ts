/** A synthetic session in DSH's oldest file format, and the same session as DSH's own migrations write it in every later one. */
import { zstdCompressSync } from 'node:zlib'
import { KNOWN_SESSION_EVENT_TYPES } from '@deepseek-ai/dsh-session'
import { createSessionFormatCatalog, type SessionFormatCatalogOptions } from '@deepseek-ai/dsh-session-format'
import { releasedV0SessionFormatCodec, releasedV1SessionFormatCodec, sessionFormatV0ToV1 } from '@deepseek-ai/dsh-session-format-v0-to-v1'
import { releasedV2SessionFormatCodec, sessionFormatV1ToV2 } from '@deepseek-ai/dsh-session-format-v1-to-v2'
import { releasedV3SessionFormatCodec, sessionFormatV2ToV3 } from '@deepseek-ai/dsh-session-format-v2-to-v3'
import { createSessionFormatV3ToV4, releasedV4SessionFormatCodec, restoreReleasedV4Artifact } from '@deepseek-ai/dsh-session-format-v3-to-v4'

export type Row = Record<string, any>
export const V0_START = Date.UTC(2026, 0, 5)
export const V0_FILE = 'session.jsonl.zstd'

export const frame = (rows: readonly unknown[]): Buffer => zstdCompressSync(Buffer.from(rows.map((row) => `${JSON.stringify(row)}\n`).join('')))
const text = (value: string) => [{ type: 'text', text: value }]

/** Writes rows as DSH did in v0: sequence numbers without gaps, and answers preceded by their stream. */
export function v0Session(id: string) {
  const model = { kind: 'model', provider: 'sample', model: 'sample-v0' }
  let seq = 0
  let step = 0
  const row = (type: string, data: Row, extra: Row = {}): Row => ({ type, seq, time: V0_START + 1_000 * seq++, data, ...extra })
  const user = (value: string, source: Row = { kind: 'user' }) =>
    row('user/message', { role: 'user', id: `user-${seq}`, content: text(value), source }, { surfaceOp: 'append' })
  return {
    row, user,
    header: { type: 'session', version: 0, id, createdAt: V0_START, cwd: '/work/old', delegationDepth: 0, agentPreset: 'standard' } as Row,
    turn: (turn: number) => { step = 0; return row('turn/start', { turn }) },
    endTurn: (turn: number, reason: Row = { kind: 'completed' }) => row('turn/end', { turn, reason }),
    title: (title: string) => row('session/title', { title, messageSeqs: [], source: { kind: 'user' } }),
    /** One model step: what was asked, the stream in packed rows, the answer, and any rows its tools write. */
    answer(turn: number, content: Row[], tools: () => Row[] = () => [], prompts: () => Row[] = () => []): Row[] {
      step++
      const rows = [row('step/start', { turn, step }), ...prompts()]
      const first = seq
      rows.push({ type: 'text-chunks', seq0: seq, time0: V0_START + 1_000 * seq, data: { turn, step, index: 0, dt: [1, 1], texts: ['never ', 'shown ', 'twice'] } })
      seq += 3
      rows.push(row('assistant/message', { turn, step, message: { role: 'assistant', id: `answer-${seq}`, content, source: model } }, { surfaceOp: 'append', sourceEventSeqs: [[first, seq - 1]] }))
      rows.push(...tools(), row('step/end', { turn, step }))
      return rows
    },
    call(turn: number, callId: string, output: string, isError = false, meta?: Row): Row[] {
      const call = row('tool/call', { turn, step, callId, name: 'bash', arguments: '{"command":"ls"}' })
      const message = { role: 'user', id: `result-${callId}`, source: { kind: 'tool', callId }, content: [{ type: 'tool-result', toolCallId: callId, content: text(output), isError }] }
      return [call, row('tool/result', { turn, step, message, ...(meta && { meta }) }, { surfaceOp: 'append', sourceEventSeqs: [call.seq] })]
    },
  }
}

export const toolCall = (id: string): Row => ({ type: 'tool-call', id, name: 'bash', arguments: '{"command":"ls"}' })
export const say = (value: string): Row => ({ type: 'text', text: value })

/** Two turns with everything the viewer shows, in the batches DSH would have written. */
export function v0Rows(id: string): Row[][] {
  const s = v0Session(id)
  return [
    [s.header],
    [s.turn(1)],
    s.answer(1, [{ type: 'reasoning', text: 'Look first.' }, say('Looking.'), toolCall('c1'), toolCall('c2')], () => [
      ...s.call(1, 'c1', 'greet.js', false, { diffs: [{ path: '/work/old/greet.js', oldText: 'a\n', newText: 'b\n' }] }),
      s.row('tool/code-dispatch-start', { rootCallId: 'c2', parentCallId: 'c2', subCallId: 'c2/1', name: 'read', arguments: { path: 'x' } }),
      s.row('tool/code-dispatch', { rootCallId: 'c2', parentCallId: 'c2', subCallId: 'c2/1', name: 'read', arguments: { path: 'x' }, isError: false, content: text('nested') }),
      ...s.call(1, 'c2', 'no such file', true),
    ], () => [
      s.user('system facts', { kind: 'plugin', plugin: '@deepseek-ai/dsh-system-prompt', form: 'snapshot', sections: [] }),
      s.user('Please look around'),
      s.user('Mind the build', { kind: 'plugin', plugin: 'repeat-tool-reminder', form: 'notice', summary: 'x' }),
    ]),
    [s.title('An old session'), s.endTurn(1)],
    [s.turn(2)],
    s.answer(2, [say('All done.')], undefined, () => [s.user('And now?')]),
    [s.endTurn(2, { kind: 'error', error: { message: 'overloaded', code: 'BUSY' } })],
  ]
}

/** The rows of `version`, converted by the code that DSH itself runs. `version` 1 has the layout of 0. */
export function migrated(rows: readonly Row[], version: 1 | 2 | 3 | 4): unknown[] {
  if (version === 1) return rows.map((row) => (row.type === 'session' ? { ...row, version } : row))
  const newer = { 2: releasedV2SessionFormatCodec, 3: releasedV3SessionFormatCodec, 4: releasedV4SessionFormatCodec }
  const same = <T>(value: T): T => value
  const restore4: SessionFormatCatalogOptions['restoreCurrent'] = (artifact) => (version === 4 ? restoreReleasedV4Artifact(artifact, KNOWN_SESSION_EVENT_TYPES) : artifact)
  const catalog = createSessionFormatCatalog({
    currentVersion: version,
    codecs: [releasedV0SessionFormatCodec, releasedV1SessionFormatCodec, ...Object.values(newer)].slice(0, version + 1),
    currentEncoder: newer[version],
    migrations: [sessionFormatV0ToV1, sessionFormatV1ToV2, sessionFormatV2ToV3, createSessionFormatV3ToV4([])].slice(0, version),
    restoreCurrent: restore4, restoreTransformedCurrent: restore4, restoreCurrentHeader: same,
  })
  const [header, ...events] = rows
  const restore = catalog.createRestore(header!, { recovery: 'strict', validation: 'transformed' })
  for (const row of events) restore.decodeRow(row)
  const { header: current, inheritedEventCount, events: converted } = restore.finish()
  return [catalog.encodeCurrentHeader(current, inheritedEventCount), ...converted.map((event) => catalog.encodeCurrentEvent(event))]
}
