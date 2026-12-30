/** Small read-only helpers shared by the DSH and Antigravity adapters. */
import { open, readdir, stat, type FileHandle } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import type { SessionSummary } from '@fishball-desktop/contract'

export const UNTITLED = 'Untitled session'
/** `follow` polls: one `stat` per tick, and a read only after a change. */
const POLL_MS = 500
/** A session whose last turn is still open counts as live for this long after its last write. */
const LIVE_MS = 10 * 60_000
const LIST_CONCURRENCY = 32
const TITLE_LENGTH = 100

export interface FileStamp {
  ino: number
  size: number
  mtimeMs: number
}

/** Undefined when there is no such regular file. */
export async function stampOf(path: string): Promise<FileStamp | undefined> {
  try {
    const info = await stat(path)
    return info.isFile() ? { ino: info.ino, size: info.size, mtimeMs: info.mtimeMs } : undefined
  } catch {
    return undefined
  }
}

export const sameStamp = (a: FileStamp, b: FileStamp): boolean => a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs

/** Names of the real subfolders; a missing or unreadable folder has none. */
export async function folders(path: string): Promise<string[]> {
  try {
    return (await readdir(path, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch {
    return []
  }
}

export async function withFile<T>(path: string, use: (file: FileHandle) => Promise<T>): Promise<T> {
  const file = await open(path, 'r')
  try {
    return await use(file)
  } finally {
    await file.close()
  }
}

/** Bytes from `start` up to `end`; shorter when the file is. */
export async function readRange(file: FileHandle, start: number, end: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(Math.max(0, end - start))
  let filled = 0
  while (filled < buffer.length) {
    const { bytesRead } = await file.read(buffer, filled, buffer.length - filled, start + filled)
    if (bytesRead === 0) break
    filled += bytesRead
  }
  return buffer.subarray(0, filled)
}

/** Maps with bounded concurrency, in input order. An item that fails is dropped: it must not end the listing. */
export async function* mapBounded<T, R>(items: readonly T[], map: (item: T) => Promise<R | undefined>): AsyncIterable<R> {
  for (let at = 0; at < items.length; at += LIST_CONCURRENCY) {
    const batch = await Promise.all(items.slice(at, at + LIST_CONCURRENCY).map((item) => map(item).catch(() => undefined)))
    for (const result of batch) if (result !== undefined) yield result
  }
}

/** Resolves to false once aborted. */
export async function nextTick(signal: AbortSignal): Promise<boolean> {
  try {
    await delay(POLL_MS, undefined, { signal })
    return true
  } catch {
    return false
  }
}

export function titleFrom(text: string): string | undefined {
  // Bounded first, so a huge pasted prompt is not scanned in full.
  const line = text.slice(0, 2_000).replace(/\s+/g, ' ').trim()
  if (!line) return undefined
  return line.length > TITLE_LENGTH ? `${line.slice(0, TITLE_LENGTH - 1).trimEnd()}…` : line
}

/** Nothing on disk says for sure that an agent is running, so an old session with an open turn is unknown. */
export function statusOf(turnOpen: boolean, updatedAt: number): SessionSummary['status'] {
  if (!turnOpen) return 'idle'
  return Date.now() - updatedAt < LIVE_MS ? 'live' : 'unknown'
}

export type Json = Record<string, unknown>

export const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)
export const asObject = (value: unknown): Json => (isObject(value) ? value : {})
export const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
export const asString = (value: unknown): string | undefined => (typeof value === 'string' ? value : undefined)
export const asNumber = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)

export function parseObject(line: string): Json | undefined {
  try {
    const value: unknown = JSON.parse(line)
    return isObject(value) ? value : undefined
  } catch {
    return undefined
  }
}
