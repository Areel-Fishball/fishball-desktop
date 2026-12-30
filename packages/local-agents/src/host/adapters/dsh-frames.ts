/**
 * Finds zstd frame boundaries without decompressing, and keeps an incremental index of them per file.
 * DSH appends one frame per batch of rows, and no row spans two frames.
 */
import { zstdDecompressSync } from 'node:zlib'
import type { FileHandle } from 'node:fs/promises'
import { readRange, sameStamp, stampOf, withFile, type FileStamp } from './dsh-shared.ts'

const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const CHUNK = 1024 * 1024
/** Indexes kept in memory; one is a few thousand small objects at most. */
const MAX_INDEXES = 16

export interface Frame {
  start: number
  end: number
}

/** End of the frame at `start`; 'partial' when the buffer stops first, 'invalid' when it is not a frame. */
function frameEnd(data: Buffer, start: number): number | 'partial' | 'invalid' {
  const magic = data.subarray(start, start + 4)
  if (!magic.equals(MAGIC.subarray(0, magic.length))) return 'invalid'
  if (data.length < start + 5) return 'partial'
  const descriptor = data[start + 4]!
  if (descriptor & 0b11000) return 'invalid'
  const singleSegment = (descriptor & 0b100000) !== 0
  const contentSizeFlag = descriptor >> 6
  let at = start + 5
  at += singleSegment ? 0 : 1
  at += [0, 1, 2, 4][descriptor & 3]!
  at += contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag
  for (let last = false; !last; ) {
    if (data.length < at + 3) return 'partial'
    const header = data.readUIntLE(at, 3)
    last = (header & 1) === 1
    const type = (header >> 1) & 3
    if (type === 3) return 'invalid'
    // A run-length block stores one byte, whatever its size says.
    at += 3 + (type === 1 ? 1 : header >> 3)
  }
  at += descriptor & 0b100 ? 4 : 0
  return at <= data.length ? at : 'partial'
}

/** Complete frames in `data`, and how many bytes need no second look. Skips damage by searching for the next frame. */
export function scanFrames(data: Buffer): { frames: Frame[]; consumed: number } {
  const frames: Frame[] = []
  let at = 0
  while (at < data.length) {
    const end = frameEnd(data, at)
    if (end === 'partial') break
    if (end === 'invalid') {
      const next = data.indexOf(MAGIC, at + 1)
      // A magic number may itself be cut off, so its first bytes stay unconsumed.
      at = next === -1 ? Math.max(at + 1, data.length - MAGIC.length + 1) : next
      continue
    }
    frames.push({ start: at, end })
    at = end
  }
  return { frames, consumed: at }
}

/** Frames at the end of a file, from a chunk that probably starts inside one. */
export function scanTail(data: Buffer): Frame[] {
  for (let at = data.indexOf(MAGIC); at !== -1; at = data.indexOf(MAGIC, at + 1)) {
    const { frames } = scanFrames(data.subarray(at))
    // The magic number can occur by chance inside compressed data; a real start decompresses.
    if (frames[0] && decompress(data.subarray(at + frames[0].start, at + frames[0].end)) !== undefined) {
      return frames.map(({ start, end }) => ({ start: at + start, end: at + end }))
    }
  }
  return []
}

/** Undefined for a damaged frame. */
export function decompress(frame: Buffer): Buffer | undefined {
  try {
    return zstdDecompressSync(frame)
  } catch {
    return undefined
  }
}

export interface FrameIndex {
  stamp: FileStamp
  frames: readonly Frame[]
}

async function scanFile(file: FileHandle, from: number, size: number): Promise<Frame[]> {
  const frames: Frame[] = []
  let base = from
  let rest: Buffer = Buffer.alloc(0)
  for (let at = from; at < size; ) {
    const chunk = await readRange(file, at, Math.min(size, at + CHUNK))
    if (chunk.length === 0) break
    at += chunk.length
    const data = rest.length ? Buffer.concat([rest, chunk]) : chunk
    const found = scanFrames(data)
    for (const { start, end } of found.frames) frames.push({ start: base + start, end: base + end })
    rest = data.subarray(found.consumed)
    base += found.consumed
  }
  return frames
}

/** Indexes are immutable snapshots, so concurrent readers of one file do not disturb each other. */
export class FrameIndexes {
  private readonly cache = new Map<string, FrameIndex>()

  /** Reads only what was appended since the last call. Undefined when the file is gone. */
  async get(path: string): Promise<FrameIndex | undefined> {
    const stamp = await stampOf(path)
    const known = this.cache.get(path)
    if (!stamp) {
      this.cache.delete(path)
      return undefined
    }
    if (known && sameStamp(known.stamp, stamp)) return this.remember(path, known)
    return withFile(path, async (file) => {
      const last = known?.frames.at(-1)
      if (known && last && known.stamp.ino === stamp.ino && last.end <= stamp.size) {
        // Rescanning the last known frame shows whether the file only grew.
        const frames = await scanFile(file, last.start, stamp.size)
        if (frames[0]?.start === last.start && frames[0].end === last.end) {
          return this.remember(path, { stamp, frames: frames.length > 1 ? known.frames.concat(frames.slice(1)) : known.frames })
        }
      }
      return this.remember(path, { stamp, frames: await scanFile(file, 0, stamp.size) })
    })
  }

  private remember(path: string, index: FrameIndex): FrameIndex {
    this.cache.delete(path)
    this.cache.set(path, index)
    if (this.cache.size > MAX_INDEXES) this.cache.delete(this.cache.keys().next().value!)
    return index
  }
}

/** Position of the frame that starts at `offset`, `frames.length` for the end of the last one, or -1. */
export function frameAt(frames: readonly Frame[], offset: number): number {
  let low = 0
  let high = frames.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (frames[middle]!.start < offset) low = middle + 1
    else high = middle
  }
  if (frames[low]?.start === offset) return low
  return offset === (frames.at(-1)?.end ?? 0) ? frames.length : -1
}
