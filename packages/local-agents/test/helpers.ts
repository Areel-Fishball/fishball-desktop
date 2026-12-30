import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { TestContext } from 'node:test'
import type { Adapter, Message, SessionSummary } from '@fishball-desktop/contract'

export function tempHome(t: TestContext): string {
  const home = mkdtempSync(join(tmpdir(), 'local-agents-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  return home
}

export const lines = (...rows: unknown[]): string => rows.map((row) => `${JSON.stringify(row)}\n`).join('')

export function put(path: string, content: string | Buffer): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  return path
}

export const append = (path: string, ...rows: unknown[]): void => appendFileSync(path, lines(...rows))

export async function listAll(adapter: Adapter): Promise<SessionSummary[]> {
  const sessions: SessionSummary[] = []
  for await (const session of adapter.list()) sessions.push(session)
  return sessions
}

export async function readAll(adapter: Adapter, key: string, limit: number): Promise<Message[]> {
  const messages: Message[] = []
  let before: string | undefined
  do {
    const page = await adapter.read(key, { before, limit })
    if (page.messages.length > limit) throw new Error('page too long')
    messages.unshift(...page.messages)
    before = page.before
  } while (before)
  return messages
}

export const textOf = (message: Message): string =>
  message.blocks.map((block) => (block.type === 'tool' ? `${block.name}:${block.state}` : block.text)).join('|')

// Synthetic Claude Code rows.
let clock = Date.UTC(2026, 0, 5)
const row = (type: string, uuid: string, rest: object) => ({ parentUuid: null, type, uuid, cwd: '/work/demo', timestamp: new Date(clock += 1000).toISOString(), ...rest })
export const prompt = (uuid: string, content: unknown = uuid) => row('user', uuid, { message: { role: 'user', content } })
export const say = (uuid: string, id: string, ...content: object[]) =>
  row('assistant', uuid, { message: { id, role: 'assistant', model: 'sample', content: content.length ? content : [{ type: 'text', text: uuid }] } })
export const use = (id: string) => ({ type: 'tool_use', id, name: 'Read', input: {} })
export const result = (uuid: string, id: string, output = 'ok') => prompt(uuid, [{ type: 'tool_result', tool_use_id: id, content: output }])
