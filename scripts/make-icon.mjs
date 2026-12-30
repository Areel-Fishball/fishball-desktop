/**
 * Builds the app icon from Fishball's official one, which is kept unchanged. It is only scaled, clipped to a rounded
 * tile and given Apple's transparent margin. Uses macOS tools alone; every size is drawn from the vector.
 *
 *   npm run icon [-- <folder>]   also keeps the PNG files in that folder
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { ROOT } from './lib/dsh.mjs'

const ASSETS = join(ROOT, 'apps/desktop/assets')

/** Runs in macOS's own JavaScript. Apple's grid: an 824 tile with 185 corners on a 1024 canvas. */
function draw([source, folder]) {
  ObjC.import('AppKit')
  const logo = $.NSImage.alloc.initWithContentsOfFile(source)
  if (logo.isNil()) throw new Error('macOS cannot read the logo')
  for (const points of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const pixels = points * scale
      const bitmap = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
        null, pixels, pixels, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0)
        .bitmapImageRepByRetaggingWithColorSpace($.NSColorSpace.sRGBColorSpace)
      const context = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(bitmap)
      $.NSGraphicsContext.setCurrentContext(context)
      const at = (value) => value * pixels / 1024
      const tile = $.NSMakeRect(at(100), at(100), at(824), at(824))
      $.NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius(tile, at(185), at(185)).addClip
      logo.drawInRect(tile)
      context.flushGraphics
      if (bitmap.colorAtXY(pixels / 2, pixels / 2).alphaComponent !== 1) throw new Error(`nothing was drawn at ${pixels} px`)
      const name = `icon_${points}x${points}${scale === 2 ? '@2x' : ''}.png`
      const png = bitmap.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({}))
      if (!png.writeToFileAtomically(`${folder}/${name}`, true)) throw new Error(`cannot write ${name}`)
    }
  }
}

const temp = mkdtempSync(join(tmpdir(), 'fishball-icon-'))
try {
  const iconset = join(temp, 'icon.iconset')
  mkdirSync(iconset)
  const keep = process.argv[2] && resolve(process.argv[2])
  execFileSync('/usr/bin/osascript', ['-l', 'JavaScript', '-e', `function run(argv) { (${draw})(argv) }`, join(ASSETS, 'fishball-icon-256.svg'), iconset])
  execFileSync('/usr/bin/iconutil', ['--convert', 'icns', '--output', join(ASSETS, 'icon.icns'), iconset])
  if (keep) execFileSync('/bin/cp', ['-R', `${iconset}/.`, keep])
} finally {
  rmSync(temp, { recursive: true, force: true })
}
