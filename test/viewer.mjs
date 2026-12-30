/** Reads one synthetic session of each agent in the real viewer. For the tests in Chrome and in the app. */
import assert from 'node:assert/strict'
import { button } from '../packages/generic/test/browser/harness.mjs'

/** What every synthetic transcript holds, in this order. */
const ASK = 'Make the greeting friendlier.'
export const DONE = 'Done. greet now returns Hello, name!'
const AGENTS = ['claude-code', 'codex', 'dsh', 'antigravity']

export const viewerOf = (page) => page.locator('[data-fishball-local-agents]')

/** Opens the viewer first. Everything goes through the host's own routes. */
export async function readEveryAgent(page) {
  await button(page, 'Local Agents').click()
  const panel = viewerOf(page)
  const scroll = panel.locator('[data-fla-scroll]')
  for (const agent of AGENTS) {
    await panel.locator(`[data-row^="${agent}:"]:not([data-row$="/children"])`).first().click()
    await panel.locator(`[data-row^="${agent}:"][aria-current=true]`).waitFor()
    await scroll.getByText(DONE).first().waitFor()
    const text = await scroll.innerText()
    assert.ok(text.indexOf(ASK) >= 0 && text.indexOf(ASK) < text.indexOf(DONE), `${agent}: the question comes before the answer`)
    assert.ok(await scroll.locator('.fla-card').count() > 0, `${agent}: tool calls`)
    assert.equal(await panel.getByRole('alert').count(), 0, agent)
  }
}
