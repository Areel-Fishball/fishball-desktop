/** Opening a card's project, without a browser: a page with only the elements that are looked for. */
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { Context } from '@deepseek-ai/cordis'
import { createOpener } from '../src/client/open.ts'
import type { Tracker } from '../src/client/tracker.ts'

const PROJECTS = [{ id: 'top', name: 'Top', parent_project_id: null }, { id: 'sub', name: 'Sub', parent_project_id: 'top' }]

function page(t: TestContext, services: Record<string, unknown> = {}) {
  const events: string[] = []
  /** The project that the board shows, `null` for its first screen, or undefined while it is closed. */
  let shown: string | null | undefined
  const element = (onClick = () => {}) => ({ getClientRects: () => [{}], click: onClick, querySelectorAll: (selector: string) => find(selector) })
  function find(selector: string) {
    if (selector === '[data-fishball-deck-front]') return [{ ...element(), matches: () => false, getAttribute: () => '["card","q1"]' }]
    if (shown === undefined) return []
    if (selector === '[data-fishball-taskboard]') return [element()]
    if (selector.includes('[data-fishball-pulse]')) return shown === null ? [element()] : []
    if (selector === `[data-fishball-breadcrumb] [data-fishball-quote="${shown}"]`) return [element()]
    const folder = /^\[data-fishball-project="(.*)"\]$/.exec(selector)?.[1]
    const below = PROJECTS.find((project) => project.id === folder && project.parent_project_id === shown)
    return below ? [element(() => { events.push(`press ${below.id}`); shown = below.id })] : []
  }
  const own = { document: { querySelectorAll: find }, CSS: { escape: (text: string) => text } }
  Object.assign(globalThis, own)
  t.after(() => { for (const name of Object.keys(own)) Reflect.deleteProperty(globalThis, name) })
  const all: Record<string, unknown> = {
    sessions: { list: { getSnapshot: () => ({ byId: { manager: {} } }) } },
    uiSession: { adapter: { current: { getSnapshot: () => ({ key: 'manager' }) } } },
    sidebarRight: { openTab: (kind: string) => { events.push(`tab ${kind}`); shown = null } },
    ...services,
  }
  const tracker = { managerSessionId: 'manager', currentBoard: { projects: PROJECTS, tasks: [] }, isOpen: () => true } as unknown as Tracker
  const opener = createOpener({ get: (name: string) => all[name] } as unknown as Context, tracker)
  return { events, open: () => opener.open({ id: 'card', projectId: 'sub' }), show: (id: string) => { shown = id }, shown: () => shown }
}

test('the board of fishball-core 1.4.0 is asked for the project', async (t) => {
  const asked: unknown[] = []
  const now = page(t, { fishballTaskboardView: { openProject: (target: { projectId: string }) => { asked.push(target); now.show(target.projectId) } } })
  await now.open()
  assert.deepEqual(asked, [{ sessionId: 'manager', projectId: 'sub' }])
  assert.deepEqual(now.events, [], 'nothing is pressed')
})

test('the board of fishball-core 1.3.1 is walked down to the project', async (t) => {
  const now = page(t)
  await now.open()
  assert.deepEqual(now.events, ['tab fishball-taskboard', 'press top', 'press sub'])
  assert.equal(now.shown(), 'sub')
})
