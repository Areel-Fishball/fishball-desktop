/** Helpers for listing sessions without reading whole transcripts. */
import type { BigIntStats } from 'node:fs'
import { signature } from './files.ts'

const TITLE_LENGTH = 120

/** One line, short enough for a list. Undefined for text that an agent's harness injected. */
export function titleFrom(text: unknown, injected = /^\s*</): string | undefined {
  if (typeof text !== 'string' || injected.test(text)) return undefined
  const line = text.slice(0, 2_000).replace(/\s+/g, ' ').trim()
  if (!line) return undefined
  return line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1)}…` : line
}

export function timeOf(value: unknown): number | undefined {
  const time = typeof value === 'string' ? Date.parse(value) : NaN
  return Number.isNaN(time) ? undefined : time
}

export const stringOf = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined)

/** Keeps what was read from each file until the file changes. */
export class FactCache<T> {
  private readonly held = new Map<string, { signature: string; facts: T }>()

  async get(path: string, stat: BigIntStats, read: () => Promise<T | undefined>): Promise<T | undefined> {
    const current = signature(stat)
    const hit = this.held.get(path)
    if (hit?.signature === current) return hit.facts
    const facts = await read()
    if (facts !== undefined) this.held.set(path, { signature: current, facts })
    return facts
  }

  /** Forgets files that are gone. */
  keep(paths: ReadonlySet<string>): void {
    for (const path of this.held.keys()) if (!paths.has(path)) this.held.delete(path)
  }
}
