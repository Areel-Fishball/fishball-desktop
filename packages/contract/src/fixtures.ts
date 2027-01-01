/** Where the synthetic transcripts live, for tests that start the app in a home of someone who uses coding agents. */
import { fileURLToPath } from 'node:url'

/** Laid out like a real home folder. */
export const FIXTURE_HOME: string = fileURLToPath(new URL('../fixtures/home', import.meta.url))

/** Paths relative to {@link FIXTURE_HOME}. */
export const FIXTURE_FILES = {
  claudeCode: '.claude/projects/-work-demo/11111111-1111-4111-8111-111111111111.jsonl',
  claudeCodeSubagent: '.claude/projects/-work-demo/11111111-1111-4111-8111-111111111111/subagents/agent-a1.jsonl',
  codex: '.codex/sessions/2026/01/05/rollout-2026-01-05T09-00-00-22222222-2222-4222-8222-222222222222.jsonl',
  codexIndex: '.codex/session_index.jsonl',
  /** Compressed, and has no `item_completed` rows: only `response_item`. */
  codexZst: '.codex/sessions/2026/01/04/rollout-2026-01-04T09-00-00-22222222-2222-4222-8222-222222222220.jsonl.zst',
  /** One zstd frame per batch of rows; the last frame is cut short. */
  dsh: '.dsh/sessions/-work-demo/session-33333333-3333-4333-8333-333333333333/session.v4.jsonl.zstd',
  antigravity: '.gemini/antigravity/brain/44444444-4444-4444-8444-444444444444/.system_generated/logs/transcript_full.jsonl',
} as const
