/** Read-only access to transcript files. Everything that opens a file in an agent folder goes through here. */
import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { lstat, open, readdir, realpath, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { constants as zlib, createZstdDecompress } from 'node:zlib'

const CHUNK = 256 * 1024
const NEWLINE = 0x0a
const PREFIX = 256

export interface Line {
  /** Position of the line in the (decompressed) transcript, and of the line after it. */
  offset: number
  end: number
  bytes: Buffer
}

const isGone = (error: unknown) => ['ENOENT', 'ENOTDIR', 'ELOOP'].includes((error as NodeJS.ErrnoException).code ?? '')

/** Files below `root` as relative paths. Symbolic links are never followed; a missing folder is empty. */
export async function* walk(root: string, prefix = ''): AsyncGenerator<string> {
  let entries
  try {
    entries = await readdir(join(root, prefix), { withFileTypes: true })
  } catch (error) {
    // Only the root itself may report a real failure; one unreadable subfolder must not hide the rest.
    if (prefix || isGone(error)) return
    throw error
  }
  for (const entry of entries) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) yield* walk(root, path)
    else if (entry.isFile()) yield path
  }
}

/** Changes whenever the file is appended to, rewritten or replaced. */
export const signature = (stat: BigIntStats): string => `${stat.ino}:${stat.size}:${stat.mtimeNs}`

/** Undefined if the file is missing or is not a regular file. */
export async function statInside(root: string, path: string): Promise<BigIntStats | undefined> {
  try {
    const stat = await lstat(join(root, path), { bigint: true })
    return stat.isFile() ? stat : undefined
  } catch (error) {
    if (isGone(error)) return undefined
    throw error
  }
}

/** Opens for reading only. Undefined if the file is gone, or if any link would lead out of its place under `root`. */
async function openInside(root: string, path: string): Promise<FileHandle | undefined> {
  let handle: FileHandle | undefined
  try {
    const full = join(await realpath(root), path)
    handle = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const [opened, placed, real] = await Promise.all([handle.stat({ bigint: true }), lstat(full, { bigint: true }), realpath(full)])
    if (opened.isFile() && opened.ino === placed.ino && opened.dev === placed.dev && real === full) return handle
  } catch (error) {
    if (!isGone(error)) {
      await handle?.close()
      throw error
    }
  }
  await handle?.close()
  return undefined
}

const hash = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex').slice(0, 12)

/** One open transcript, plain or `.zst`. Offsets always count decompressed bytes. */
export class Source {
  readonly compressed: boolean
  readonly signature: string
  readonly size: number
  readonly mtime: number
  private readonly handle: FileHandle

  private constructor(handle: FileHandle, compressed: boolean, stat: BigIntStats) {
    this.handle = handle
    this.compressed = compressed
    this.signature = signature(stat)
    this.size = Number(stat.size)
    this.mtime = Number(stat.mtimeMs)
  }

  /** Runs `use` with the file open; undefined if there is no such file. */
  static async use<T>(root: string, path: string, use: (source: Source) => Promise<T>): Promise<T | undefined> {
    const handle = await openInside(root, path)
    if (!handle) return undefined
    try {
      return await use(new Source(handle, path.endsWith('.zst'), await handle.stat({ bigint: true })))
    } finally {
      await handle.close()
    }
  }

  private async bytes(from: number, to: number): Promise<Buffer> {
    const buffer = Buffer.allocUnsafeSlow(Math.max(0, to - from))
    let filled = 0
    while (filled < buffer.length) {
      const { bytesRead } = await this.handle.read(buffer, filled, buffer.length - filled, from + filled)
      if (bytesRead === 0) break
      filled += bytesRead
    }
    return buffer.subarray(0, filled)
  }

  private async *rawChunks(from: number, to: number): AsyncGenerator<Buffer> {
    for (let at = from; at < to; at += CHUNK) {
      const chunk = await this.bytes(at, Math.min(to, at + CHUNK))
      if (chunk.length === 0) return
      yield chunk
    }
  }

  private async *chunks(from: number): AsyncGenerator<Buffer> {
    if (!this.compressed) return yield* this.rawChunks(from, this.size)
    // A frame can only be decoded from its start. A cut-off frame gives what it has.
    const decoder = createZstdDecompress({ finishFlush: zlib.ZSTD_e_continue, chunkSize: CHUNK })
    const feed = async () => {
      for await (const chunk of this.rawChunks(0, this.size)) {
        if (decoder.destroyed) return
        if (!decoder.write(chunk)) await new Promise<void>((resolve) => {
          const done = () => {
            decoder.off('drain', done).off('close', done)
            resolve()
          }
          decoder.on('drain', done).on('close', done)
        })
      }
      if (!decoder.destroyed) decoder.end()
    }
    const feeding = feed().catch((error: Error) => void decoder.destroy(error))
    try {
      let skip = from
      for await (const chunk of decoder as AsyncIterable<Buffer>) {
        if (skip < chunk.length) yield chunk.subarray(skip)
        skip = Math.max(0, skip - chunk.length)
      }
    } catch (error) {
      if (!String((error as NodeJS.ErrnoException).code).startsWith('ZSTD_') && (error as NodeJS.ErrnoException).code !== 'Z_BUF_ERROR') throw error
    } finally {
      decoder.destroy()
      await feeding
    }
  }

  /** Complete lines from `from`, which must be the start of a line. An unfinished last line is left out. */
  async *lines(from = 0): AsyncGenerator<Line> {
    let offset = from
    let parts: Buffer[] = []
    for await (const chunk of this.chunks(from)) {
      let start = 0
      for (let at = chunk.indexOf(NEWLINE); at !== -1; at = chunk.indexOf(NEWLINE, start)) {
        const piece = chunk.subarray(start, at)
        const bytes = parts.length ? Buffer.concat([...parts, piece]) : piece
        parts = []
        const end = offset + bytes.length + 1
        yield { offset, end, bytes }
        offset = end
        start = at + 1
      }
      if (start < chunk.length) parts.push(chunk.subarray(start))
    }
  }

  /** Lines before `to`, last one first. `to` must be the start of a line. Plain files only. */
  async *linesBackward(to: number): AsyncGenerator<Line> {
    let end = to
    let parts: Buffer[] = []
    for (let high = to; high > 0;) {
      const low = Math.max(0, high - CHUNK)
      const chunk = await this.bytes(low, high)
      if (chunk.length < high - low) return
      let stop = chunk.length
      // The newline just before `to` closes the first line we return.
      if (high === to) stop -= 1
      for (let at = stop > 0 ? chunk.lastIndexOf(NEWLINE, stop - 1) : -1; at !== -1; at = at > 0 ? chunk.lastIndexOf(NEWLINE, at - 1) : -1) {
        const bytes = Buffer.concat([chunk.subarray(at + 1, stop), ...parts])
        parts = []
        const offset = low + at + 1
        yield { offset, end, bytes }
        end = offset
        stop = at
      }
      parts.unshift(chunk.subarray(0, stop))
      high = low
    }
    if (end > 0) yield { offset: 0, end, bytes: Buffer.concat(parts) }
  }

  /** Where the last complete line ends. Plain files only. */
  async completeEnd(): Promise<number> {
    for (let high = this.size; high > 0;) {
      const low = Math.max(0, high - CHUNK)
      const at = (await this.bytes(low, high)).lastIndexOf(NEWLINE)
      if (at !== -1) return low + at + 1
      high = low
    }
    return 0
  }

  /** Identifies the content just before `offset`, to notice a rewritten file. Plain files only. */
  async fingerprint(offset: number): Promise<string> {
    return hash(await this.bytes(Math.max(0, offset - PREFIX), offset))
  }

  /** The raw content. For files known to be small. */
  async all(): Promise<Buffer> {
    return this.bytes(0, this.size)
  }

  /** Complete lines in the first `limit` decompressed bytes. */
  async head(limit: number): Promise<Buffer[]> {
    const lines: Buffer[] = []
    for await (const line of this.lines()) {
      if (line.end > limit) break
      lines.push(line.bytes)
    }
    return lines
  }

  /** Complete lines in the last `limit` bytes. Plain files only. */
  async tail(limit: number): Promise<Buffer[]> {
    const low = Math.max(0, this.size - limit)
    const bytes = await this.bytes(low, this.size)
    const lines: Buffer[] = []
    let start = low === 0 ? 0 : bytes.indexOf(NEWLINE) + 1
    if (low > 0 && start === 0) return lines
    for (let at = bytes.indexOf(NEWLINE, start); at !== -1; at = bytes.indexOf(NEWLINE, start)) {
      lines.push(bytes.subarray(start, at))
      start = at + 1
    }
    return lines
  }
}

/** The same fingerprint as {@link Source.fingerprint}, for content that arrives as a stream. */
export class RollingPrefix {
  private last: Buffer = Buffer.alloc(0)

  push(line: Buffer): void {
    this.last = Buffer.concat([this.last, line.subarray(-PREFIX), Buffer.of(NEWLINE)]).subarray(-PREFIX)
  }

  fingerprint(): string {
    return hash(this.last)
  }
}

export function parseRow(bytes: Buffer): Record<string, any> | undefined {
  try {
    const value: unknown = JSON.parse(bytes.toString('utf8'))
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : undefined
  } catch {
    return undefined
  }
}

/** Runs `work` over `items`, a few at a time, and yields results as they finish. A failed item is left out. */
export async function* mapSome<T, R>(items: readonly T[], work: (item: T) => Promise<R | undefined>, width = 16): AsyncGenerator<R> {
  let next = 0
  const running = new Map<number, Promise<{ id: number; result: R | undefined }>>()
  const start = () => {
    const id = next++
    running.set(id, work(items[id]!).catch(() => undefined).then((result) => ({ id, result })))
  }
  while (next < items.length && running.size < width) start()
  while (running.size > 0) {
    const { id, result } = await Promise.race(running.values())
    running.delete(id)
    if (next < items.length) start()
    if (result !== undefined) yield result
  }
}
