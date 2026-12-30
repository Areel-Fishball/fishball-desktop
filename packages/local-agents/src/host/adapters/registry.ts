/** The one list of adapters. Each adapter owns its own file, so this one should not need to change. */
import type { Adapter } from '@fishball-desktop/contract'
import { createAntigravityAdapter } from './antigravity.ts'
import { createClaudeCodeAdapter } from './claude-code.ts'
import { createCodexAdapter } from './codex.ts'
import { createDshAdapter } from './dsh.ts'

export interface AdapterOptions {
  /** The user's home folder; tests pass the fixture home instead. */
  home: string
}

export function createAdapters(options: AdapterOptions): Adapter[] {
  return [
    createClaudeCodeAdapter(options),
    createCodexAdapter(options),
    createDshAdapter(options),
    createAntigravityAdapter(options),
  ]
}
