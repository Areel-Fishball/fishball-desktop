/**
 * Builds the icons for Linux (`icon.png`) and Windows (`icon.ico`) from Fishball's official one: only scaled and clipped to a rounded tile, each
 * size drawn from the vector. Run it with Electron: `electron scripts/make-icon-other.cjs`. The Mac has `make-icon.mjs`.
 */
const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')

const ASSETS = join(__dirname, '../apps/desktop/assets')
const SIZES = [16, 24, 32, 48, 64, 128, 256]

/** An .ico file is a list of pictures; Windows takes PNG for each. */
function icoOf(pictures) {
  const head = Buffer.alloc(6 + 16 * pictures.length)
  head.writeUInt16LE(1, 2)
  head.writeUInt16LE(pictures.length, 4)
  let at = head.length
  pictures.forEach(({ size, data }, index) => {
    const entry = 6 + 16 * index
    head.writeUInt8(size % 256, entry)
    head.writeUInt8(size % 256, entry + 1)
    head.writeUInt16LE(1, entry + 4)
    head.writeUInt16LE(32, entry + 6)
    head.writeUInt32LE(data.length, entry + 8)
    head.writeUInt32LE(at, entry + 12)
    at += data.length
  })
  return Buffer.concat([head, ...pictures.map(({ data }) => data)])
}

app.whenReady().then(async () => {
  const window = new BrowserWindow({ show: false })
  await window.loadURL('data:text/html,')
  const source = `data:image/svg+xml;base64,${readFileSync(join(ASSETS, 'fishball-icon-256.svg')).toString('base64')}`
  const draw = async (size) => Buffer.from(await window.webContents.executeJavaScript(`(async () => {
    const logo = new Image(); logo.src = ${JSON.stringify(source)}; await logo.decode()
    const canvas = new OffscreenCanvas(${size}, ${size}); const context = canvas.getContext('2d')
    context.beginPath(); context.roundRect(0, 0, ${size}, ${size}, ${size} * 0.225); context.clip()
    context.drawImage(logo, 0, 0, ${size}, ${size})
    return [...new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())]
  })()`))
  const pictures = []
  for (const size of SIZES) pictures.push({ size, data: await draw(size) })
  writeFileSync(join(ASSETS, 'icon.ico'), icoOf(pictures))
  writeFileSync(join(ASSETS, 'icon.png'), await draw(512))
  app.quit()
})
