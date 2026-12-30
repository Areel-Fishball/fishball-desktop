/** A session that tries everything to run code or reach the network. The same one is opened in Chrome and in the app. */
import assert from 'node:assert/strict'
import { setTimeout as sleep } from 'node:timers/promises'

const session = (key, extra) => ({ key, agent: key.split(':')[0], nativeId: key, updatedAt: Date.now(), status: 'idle', ...extra })
const text = (id, seq, body) => ({ id, seq, role: 'assistant', at: 1_767_600_000_000 + seq * 1_000, blocks: [{ type: 'text', text: body }] })

/** @param {import('./harness.mjs').MockRoutes} routes */
export function addHostileSession(routes) {
  const evil = [
    '<script>window.pwned = 1</script><img src=x onerror="window.pwned = 1"><iframe src="https://evil.test/frame"></iframe>',
    '<style>@import url(https://evil.test/css)</style><link rel="stylesheet" href="https://evil.test/link"><svg onload="window.pwned=1">',
    '![inline](https://evil.test/inline.png) ![ref][pic] [![linked](http://evil.test/linked.png)](https://evil.test/page)',
    '![](//evil.test/bare.png) ![d](data:image/svg+xml;base64,PHN2Zy8+) ![f](file:///etc/passwd) ![r](api/local-agents/sessions)',
    '[js](javascript:window.pwned=1) [data](data:text/html,<script>1</script>) [app](vscode://evil.test/run) [web](https://evil.test/click)',
    '$\\includegraphics{https://evil.test/tex.png}$ $\\href{javascript:window.pwned=1}{x}$ $\\htmlStyle{background:url(https://evil.test/k)}{x}$',
    '`<b>code</b>` https://evil.test/auto',
    '```html\n<img src="https://evil.test/fence.png" onerror="window.pwned=1">\n```',
    '```mermaid\ngraph TD; A[<img src=https://evil.test/mermaid.png>]\n```',
    '[pic]: https://evil.test/ref.png',
  ].join('\n\n')
  const tool = {
    type: 'tool', callId: evil, name: evil, input: { command: evil, url: 'https://evil.test/in' }, state: 'error',
    output: `\u001b]8;;https://evil.test/osc\u0007x\u001b]8;;\u0007${evil}`, diffs: [{ path: evil, unified: `--- a\n+++ b\n@@ -1 +1 @@\n-${evil}\n+${evil}` }],
  }
  routes.sessions = [session('codex:evil', { title: evil, cwd: `/tmp/${evil}`, model: evil })]
  routes.messages.set('codex:evil', [
    { id: 'u', seq: 1, role: 'user', blocks: [{ type: 'text', text: evil }] },
    { id: '"]<img src=https://evil.test/id>', seq: 2, role: 'assistant', blocks: [{ type: 'text', text: evil }, { type: 'thinking', text: evil }, tool] },
    { id: 's', seq: 3, role: 'system', blocks: [{ type: 'notice', text: evil }, { type: 'text', text: evil }, { type: 'later', text: evil }] },
  ])
}

/** Opens it, passes over every part and checks that nothing came of it. The caller checks the network. */
export async function readHostileSession({ page, panel, routes, shot }) {
  const row = (key) => panel.locator(`[data-row="${key}"]`)
  const scroll = panel.locator('[data-fla-scroll]')
  await row('codex:evil').click()
  await scroll.locator('article').first().waitFor()
  await scroll.evaluate((element) => { element.scrollTop = 0 })
  // `click` scrolls there too, and tries again when the list draws the row anew.
  for (const button of [panel.getByRole('button', { name: 'Thinking' }), panel.locator('.fla-card [role=button]')]) await button.click()
  routes.push('codex:evil', text('live', 4, '![live](https://evil.test/live.png)'))
  // Pass over everything, so that each part has been drawn.
  for (let step = 0; step < 12; step++) {
    await page.mouse.move(700, 400)
    await page.mouse.wheel(0, 500)
    await sleep(60)
  }
  await panel.locator('[data-message=live]').waitFor()
  await scroll.evaluate((element) => { element.scrollTop = 0 })
  await sleep(300)
  await shot?.('hostile')

  assert.equal(await page.evaluate(() => window.pwned), undefined, 'no script ran')
  assert.equal(await panel.locator('script, iframe, link, object, embed, video, audio, base, form').count(), 0)
  assert.equal(await panel.locator('img[src], img[srcset], [style*="evil.test"]').count(), 0, 'no image has an address')
  assert.ok(await panel.locator('img.fla-image').count() > 0, 'blocked images show their description')
  assert.equal(await panel.locator('a[href^="javascript:" i], a[href^="data:" i], a[href^="file:" i]').count(), 0)
}
