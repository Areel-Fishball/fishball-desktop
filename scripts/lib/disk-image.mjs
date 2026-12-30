/**
 * How the window of the .dmg looks in the Finder. The Finder reads that from a `.DS_Store` file, which is written here byte by byte. The usual way is to
 * have the Finder arrange a real window by AppleScript, which needs a screen and somebody's permission. Runs anywhere; `package-dmg.mjs` uses it on a Mac.
 */
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs'
import { join, posix } from 'node:path'

/** In points. The picture is `apps/desktop/assets/disk-image`; it goes on for 60 points below the window, as the bars that a person has on take their place from it. */
export const PICTURE = { width: 660, height: 410 }
const TITLE_BAR = 32
const BOUNDS = `{{200, 160}, {${PICTURE.width}, ${PICTURE.height - 60 + TITLE_BAR}}}`
/** The middle of each icon. */
const ICON_SIZE = 128
export const APP_PLACE = [170, 162]
export const APPLICATIONS_PLACE = [490, 162]

/** A number that must be written as a real one. */
class Real { constructor(value) { this.value = value } }
const real = (value) => new Real(value)
const u8 = (value) => Buffer.from([value])
const u16 = (value) => { const bytes = Buffer.alloc(2); bytes.writeUInt16BE(value); return bytes }
const u32 = (...values) => { const bytes = Buffer.alloc(4 * values.length); values.forEach((value, index) => bytes.writeUInt32BE(value, 4 * index)); return bytes }
const u64 = (value) => { const bytes = Buffer.alloc(8); bytes.writeBigUInt64BE(BigInt(value)); return bytes }
const utf16 = (text) => Buffer.from(text, 'utf16le').swap16()

/** A dictionary as Apple's binary property list, with plain letters, numbers up to 255, real numbers, bytes, and yes or no in it. */
function propertyList(dictionary) {
  const size = (kind, length) => length < 15 ? u8(kind | length) : length < 256 ? Buffer.from([kind | 15, 0x10, length]) : Buffer.concat([u8(kind | 15), u8(0x11), u16(length)])
  const encode = (value) => {
    if (typeof value === 'boolean') return u8(value ? 9 : 8)
    if (typeof value === 'number') return Buffer.from([0x10, value])
    if (typeof value === 'string') return Buffer.concat([size(0x50, value.length), Buffer.from(value, 'ascii')])
    if (value instanceof Real) { const bytes = Buffer.alloc(9); bytes[0] = 0x23; bytes.writeDoubleBE(value.value, 1); return bytes }
    return Buffer.concat([size(0x40, value.length), value])
  }
  const objects = []
  // Each value is there once, and named by its number.
  const numberOf = (value) => {
    const bytes = encode(value)
    const found = objects.findIndex((other) => other.equals(bytes))
    return 1 + (found < 0 ? objects.push(bytes) - 1 : found)
  }
  const names = Object.keys(dictionary).sort()
  const numbers = [...names.map(numberOf), ...names.map((name) => numberOf(dictionary[name]))]
  const all = [Buffer.concat([size(0xd0, names.length), Buffer.from(numbers)]), ...objects]
  let end = 8
  const starts = all.map((bytes) => { const start = end; end += bytes.length; return start })
  const wide = end > 255
  return Buffer.concat([Buffer.from('bplist00'), ...all, ...starts.map(wide ? u16 : u8), Buffer.alloc(6), u8(wide ? 2 : 1), u8(1), u64(all.length), u64(0), u64(end)])
}

/** Apple counts from 1904, here in 65536ths of a second. */
const appleTime = (nanoseconds) => (nanoseconds + 2_082_844_800n * 10n ** 9n) * 65536n / 10n ** 9n

/**
 * An alias, by which the Finder finds the picture on the volume, wherever that is mounted.
 * @param {{ name: string, path: string, created: bigint }} volume `created` is in nanoseconds since 1970
 * @param {{ name: string, folder: number, id: number, created: bigint }} file in the first folder of the volume; `folder` and `id` are inode numbers
 */
function alias(volume, file) {
  const fixed = (text, length) => { const bytes = Buffer.alloc(length); bytes[0] = text.length; bytes.write(text, 1, 'ascii'); return bytes }
  const part = (tag, bytes) => Buffer.concat([u16(tag), u16(bytes.length), bytes, Buffer.alloc(bytes.length % 2)])
  const counted = (text) => Buffer.concat([u16(text.length), utf16(text)])
  const seconds = (time) => u32(Number(appleTime(time) >> 16n))
  const body = Buffer.concat([
    u16(2), u16(0), fixed(volume.name, 28), seconds(volume.created), Buffer.from('H+'), u16(0),
    u32(file.folder), fixed(file.name, 64), u32(file.id), seconds(file.created), Buffer.alloc(8), u16(0xffff), u16(0xffff), Buffer.alloc(16),
    part(0, Buffer.from(volume.name)), part(16, u64(appleTime(volume.created))), part(17, u64(appleTime(file.created))), part(2, Buffer.from(`${volume.name}:${file.name}`)),
    part(14, counted(file.name)), part(15, counted(volume.name)), part(18, Buffer.from(`/${file.name}`)), part(19, Buffer.from(volume.path)), u16(0xffff), u16(0),
  ])
  return Buffer.concat([u32(0), u16(body.length + 6), body])
}

/** The records in a file of the kind that the Finder writes: one page of a tree, in an allocator of blocks that are powers of two. */
function store(records) {
  const page = Buffer.alloc(4096)
  Buffer.concat([u32(0, records.length), ...records]).copy(page)
  const free = []
  for (let bits = 0; bits < 32; bits++) free.push(bits > 5 && bits < 31 && bits !== 11 && bits !== 13 ? u32(1, 2 ** bits) : u32(0))
  // Where the blocks are, with the power of two in the last five bits: this index itself, the head of the tree, the page.
  const blocks = u32(2048 | 11, 32 | 5, 8192 | 13)
  const index = Buffer.concat([u32(3, 0), blocks, Buffer.alloc(4 * 256 - blocks.length), u32(1), u8(4), Buffer.from('DSDB'), u32(1), ...free])
  const file = Buffer.alloc(4 + 16384)
  file.writeUInt32BE(1)
  const put = (at, ...parts) => Buffer.concat(parts).copy(file, 4 + at)
  put(0, Buffer.from('Bud1'), u32(2048, 2048, 2048, 0x100c, 0x87, 0x200b, 0))
  put(32, u32(2, 0, records.length, 1, page.length))
  put(2048, index)
  put(8192, page)
  return file
}

/**
 * The `.DS_Store` of the volume: a window of one size with the picture, the app and the Applications folder, and without the Finder's own bars.
 * The same bytes as dmgbuild 2.0.0 writes for it, which the test holds it to. There is no `pBBk` record: from macOS 26.2 on, the window stays white with one.
 * @param {Parameters<typeof alias>[0]} volume
 * @param {Parameters<typeof alias>[1]} picture
 * @param {string} app the name of the app with its ending
 */
export function windowLayout(volume, picture, app) {
  const record = (name, kind, type, value) => Buffer.concat([u32(name.length), utf16(name), Buffer.from(kind + type), value])
  const blob = (name, kind, value) => record(name, kind, 'blob', Buffer.concat([u32(value.length), value]))
  const place = (name, [x, y]) => blob(name, 'Iloc', u32(x, y, 0xffffffff, 0xffff0000))
  // The Finder looks a name up by its place in the alphabet, so the order counts.
  return store([
    blob('.', 'bwsp', propertyList({
      ContainerShowSidebar: false, PreviewPaneVisibility: false, ShowPathbar: false, ShowSidebar: false, ShowStatusBar: false, ShowTabView: false, ShowToolbar: false,
      SidebarWidth: 180, WindowBounds: BOUNDS,
    })),
    record('.', 'icvl', 'type', Buffer.from('icnv')),
    blob('.', 'icvp', propertyList({
      viewOptionsVersion: 1, backgroundType: 2, backgroundImageAlias: alias(volume, picture), backgroundColorRed: real(1), backgroundColorGreen: real(1), backgroundColorBlue: real(1),
      arrangeBy: 'none', gridOffsetX: real(0), gridOffsetY: real(0), gridSpacing: real(100), iconSize: real(ICON_SIZE), textSize: real(13), labelOnBottom: true,
      scrollPositionX: real(0), scrollPositionY: real(0), showIconPreview: false, showItemInfo: false,
    })),
    record('.', 'vSrn', 'long', u32(1)),
    ...[['Applications', APPLICATIONS_PLACE], [app, APP_PLACE]].sort(([a], [b]) => a.toLowerCase() < b.toLowerCase() ? -1 : 1).map(([name, at]) => place(name, at)),
  ])
}

/** Every file, folder and link below a folder, with its rights and what is in it. Two copies of an app are the same when these are. */
export function contentsOf(folder, inside = '') {
  return readdirSync(join(folder, inside)).sort().flatMap((name) => {
    const path = posix.join(inside, name)
    const { mode } = lstatSync(join(folder, path))
    const kind = mode & 0o170000
    const head = `${mode.toString(8)} ${path}`
    if (kind === 0o040000) return [head, ...contentsOf(folder, path)]
    if (kind === 0o120000) return [`${head} -> ${readlinkSync(join(folder, path))}`]
    return [`${head} ${createHash('sha256').update(readFileSync(join(folder, path))).digest('hex')}`]
  })
}
