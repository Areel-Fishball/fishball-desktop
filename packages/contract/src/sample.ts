/**
 * Synthetic, contract-shaped data for building the viewer and for the placeholder adapters.
 * It tells the same story as the transcripts under `fixtures/home`; ids are illustrative.
 */
import type { AgentKind, Message, SessionSummary } from './index.ts'

const START = Date.UTC(2026, 0, 5, 9, 0, 0)

const DIFF = {
  path: '/work/demo/greet.js',
  unified: '--- a/greet.js\n+++ b/greet.js\n@@ -1,3 +1,3 @@\n export function greet(name) {\n-  return "Hi " + name\n+  return `Hello, ${name}!`\n }\n',
}

const AGENTS: { agent: AgentKind; nativeId: string; model: string; status: SessionSummary['status'] }[] = [
  { agent: 'claude-code', nativeId: '11111111-1111-4111-8111-111111111111', model: 'sample-claude', status: 'live' },
  { agent: 'codex', nativeId: '22222222-2222-4222-8222-222222222222', model: 'sample-codex', status: 'idle' },
  { agent: 'dsh', nativeId: 'session-33333333-3333-4333-8333-333333333333', model: 'sample-dsh', status: 'idle' },
  { agent: 'antigravity', nativeId: '44444444-4444-4444-8444-444444444444', model: 'sample-antigravity', status: 'unknown' },
]

export const SAMPLE_SESSIONS: SessionSummary[] = AGENTS.map(({ agent, nativeId, model, status }, index) => ({
  key: `${agent}:sample`,
  agent,
  nativeId,
  title: `Sample ${agent} session`,
  cwd: '/work/demo',
  model,
  createdAt: START,
  updatedAt: START + (AGENTS.length - index) * 60_000,
  status,
}))

export const SAMPLE_MESSAGES: Message[] = [
  { id: 'm1', seq: 1, role: 'user', at: START, blocks: [{ type: 'text', text: 'Make the greeting friendlier.' }] },
  {
    id: 'm2',
    seq: 2,
    role: 'assistant',
    at: START + 1_000,
    blocks: [
      { type: 'thinking', text: 'I should read the file before changing it.' },
      { type: 'tool', callId: 'call-1', name: 'read', input: { path: DIFF.path }, output: 'export function greet(name) {\n  return "Hi " + name\n}\n', state: 'ok' },
      { type: 'tool', callId: 'call-2', name: 'edit', input: { path: DIFF.path }, output: 'File updated.', state: 'ok', diffs: [DIFF] },
      { type: 'tool', callId: 'call-3', name: 'bash', input: { command: 'npm test' }, output: 'missing script: test', state: 'error' },
      { type: 'tool', callId: 'call-4', name: 'bash', input: { command: 'node demo.js' }, state: 'running' },
    ],
  },
  {
    id: 'm3',
    seq: 3,
    role: 'assistant',
    at: START + 5_000,
    blocks: [{ type: 'text', text: 'Done. `greet` now returns **Hello, name!**\n\n- one file changed\n' }],
  },
  { id: 'm4', seq: 4, role: 'system', at: START + 6_000, blocks: [{ type: 'notice', text: 'Conversation compacted.' }] },
]
