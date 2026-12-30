/**
 * This checkout's kernel, which is not on npm yet, in the packaged app: the update to it from an earlier one inside the app, and a click on a
 * notification before and after. Needs `npm run package:mac` and `npm run package:kernel`. It opens one window at a time, two in all.
 *
 *   node_modules/.bin/node test/upgrade/next-fishball.mjs <package of an earlier kernel> [byHand]
 *
 * The home is new, and has the earlier kernel as the app of that time left it. A registry on this computer offers the new kernel and its fishball-core, and
 * passes everything else on from npm. The model is a stand-in.
 *
 * It sends real notifications, so macOS must already have asked about Fishball Desktop on this Mac, see `real-cards.mjs`.
 * `byHand` waits for someone to click each banner. Without it the click is Electron's own event.
 */
import assert from 'node:assert/strict'
import { cpSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { FIXTURE_HOME } from '@fishball-desktop/contract/fixtures'
import { appPaths } from '../../apps/desktop/src/paths.mjs'
import { nameOf } from '../../apps/desktop/src/versions.mjs'
import { board, BRIEF, createProject, startApp, waitFor } from '../../packages/fishball-notifications/test/real-app.mjs'
import { giveEarlierKernel, kernelRegistry, pinnedCore, pinnedId, pinnedKernel, trialKernels } from '../../scripts/lib/kernel-registry.mjs'

const [earlier, byHand] = process.argv.slice(2)
if (!earlier) { console.error('usage: next-fishball.mjs <package of an earlier kernel> [byHand]'); process.exit(2) }
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'))
const log = (message) => console.log(`ok   ${message}`)
const offer = trialKernels(earlier)
const [old] = Object.keys(offer.kernels)
const [oldCore] = Object.keys(offer.cores)
/** The earlier one has its core inside, so it has one version for both. */
const id = pinnedId()
const version = nameOf(id)
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'fishball-next-')))

const notice = (app) => app.inMain(`const page = electron.webContents.getAllWebContents().find((item) => item.getURL().startsWith('data:')); return page && !page.isLoading() ? page.executeJavaScript('document.body.innerText') : undefined`)

async function open(home, url) {
  // The home has one already.
  const app = await startApp({ home, env: { FISHBALL_REGISTRY: url }, kernel: false })
  await (await app.connect()).ready()
  await app.inMain(`
    globalThis.seen = []
    const { prototype } = electron.Notification
    const { show } = prototype
    prototype.show = function () {
      const item = { id: this.id, title: this.title, clicked: false }
      Object.defineProperty(item, 'native', { value: this })
      this.on('click', () => { item.clicked = true })
      seen.push(item)
      return show.call(this)
    }`)
  return app
}

/** Clicks the card's notification and waits for the card and its project. */
async function click(app, title, projectId) {
  const item = await waitFor(`the notification "${title}"`, () => app.inMain(`return seen.find((item) => item.title === ${JSON.stringify(title)})`))
  if (byHand === 'byHand') console.log(`CLICK the banner "${title}" now. It is also in Notification Center.`)
  else await app.inMain(`seen.find((item) => item.id === ${JSON.stringify(item.id)}).native.emit('click', {})`)
  await waitFor('the click', () => app.inMain(`return seen.find((item) => item.id === ${JSON.stringify(item.id)}).clicked`), 300_000)
  await waitFor('the card and its project', () => app.inPage(`
    const shown = (selector) => [...document.querySelectorAll(selector)].find((element) => element.getClientRects().length > 0)
    const front = shown('[data-fishball-deck-front]')?.getAttribute('data-fishball-deck-card')
    const project = shown('[data-fishball-taskboard] [data-fishball-breadcrumb] [data-fishball-quote]')?.getAttribute('data-fishball-quote')
    return front && JSON.parse(front)[0] === ${JSON.stringify(item.id)} && project === ${JSON.stringify(projectId)}`), 15_000)
  await app.inMain('electron.Notification.remove?.(seen.map(({ id }) => id))')
}

const QUESTION = { status: 'blocked', block: { reason: 'Synthetic decision', hook: { kind: 'userFeedback', question: { question: 'Synthetic choice?', header: 'Choice', options: [{ label: 'Yes' }, { label: 'No' }] } } } }
/** The project's own session files the card. */
async function projectThatAsks(app, name) {
  const asked = app.model.next({ tool: 'taskboard_add', without: 'taskboard_project_message', args: { tasks: [{ title: 'Asking', ...BRIEF, ...QUESTION }] } })
  const { project } = JSON.parse(await (await app.say(createProject(name))).result())
  assert.ok(JSON.parse(await asked).created)
  return project
}

async function round(home, source) {
  let app
  try {
    app = await open(home, source.url)
    const { paths } = app
    assert.equal(readJson(paths.currentFile).current, old)
    const before = await projectThatAsks(app, 'Before')
    await click(app, 'Before · Question: Choice', before.id)
    log(`Fishball ${old}: a click on the notification opens the card and its project`)
    // It also looks by itself some seconds after its start, and then says that it is current. Only what comes later counts.
    const updateLog = () => (existsSync(paths.updateLog) ? readFileSync(paths.updateLog, 'utf8') : '')
    if (byHand !== 'byHand') await waitFor('its first look', () => /"kind":"current"/.test(updateLog()), 30_000)
    const seenBefore = updateLog().length
    Object.assign(source, { latest: pinnedKernel(), latestCore: pinnedCore() })
    // The app has looked at its start, and looks again only after a day. Its answer is a dialog, which would wait for a click.
    await app.inMain(`electron.dialog.showMessageBox = async (...args) => ({ response: args.at(-1).cancelId ?? 0 })`)
    const { asked } = source
    // While its own look is just ending, the menu item gives that answer and does not ask again.
    await waitFor('the app asks for updates', async () => {
      await app.inMain(`electron.Menu.getApplicationMenu().items[0].submenu.items.find((item) => /Check for Updates/.test(item.label)).click()`)
      await sleep(2_000)
      return source.asked > asked
    }, 60_000)
    await waitFor('the update is ready', async () => {
      assert.doesNotMatch(updateLog().slice(seenBefore), /"kind":"(?!staged)/, 'the update did not work')
      return /is ready/.test(await notice(app) ?? '')
    }, 900_000)
    assert.equal(readJson(paths.currentFile).current, id)
    log(`Fishball ${version} was downloaded and has passed the checks`)
    await app.stop({ keep: true })

    app = await open(home, source.url)
    const state = await waitFor('the new version is ready', () => { const now = readJson(paths.currentFile); return now.ready && now }, 30_000)
    assert.deepEqual(state, { current: id, ready: true, data: id })
    const kept = await board(app)
    assert.ok(kept.projects.some((project) => project.id === before.id) && kept.tasks.some((task) => task.title === 'Asking'))
    log(`after the update Fishball ${version} starts with the project and the open card`)

    const after = await projectThatAsks(app, 'After')
    await click(app, 'After · Question: Choice', after.id)
    log(`Fishball ${version}: a click on the notification opens the card and its project`)
  } catch (error) {
    if (app) console.error(app.log().slice(-2000), app.hostLog().slice(-2000), existsSync(app.paths.updateLog) ? readFileSync(app.paths.updateLog, 'utf8').slice(-2000) : '')
    throw error
  } finally { await app?.stop({ keep: true }) }
}

let source
try {
  source = await kernelRegistry(offer, { latest: old, latestCore: oldCore })
  const home = join(temp, 'home')
  cpSync(FIXTURE_HOME, home, { recursive: true })
  await giveEarlierKernel(appPaths({ HOME: home }), earlier)
  await round(home, source)
} finally {
  source?.close()
  rmSync(temp, { recursive: true, force: true, maxRetries: 5 })
}
