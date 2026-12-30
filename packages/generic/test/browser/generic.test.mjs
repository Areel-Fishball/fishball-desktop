/**
 * The built plugin in real DSH and Chrome. Needs `npm run build`.
 *   npm run test:browser -w fishball-generic
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync } from 'node:fs'
import { describe, test } from 'node:test'
import { addMockProvider, button, chat, createSession, selectMockModel, skipGuide, tag } from './harness.mjs'

const GENERIC = 'fishball-generic'
const PRODUCT = 'Fishball Desktop'
const UPSTREAM = 'DeepSeek Harness'
const NOTICE = { en: 'Preview Notice', zh: '预览版说明' }
const DEEPSEEK = /deepseek/i
/** The Chinese headline of the blank chat page: DeepSeek's slogan, and ours. */
const HEADLINE = { theirs: '探索未至之境', ours: `开始使用 ${PRODUCT}` }
/** With this key set, DSH's own DeepSeek provider calls api.deepseek.com on start. */
const env = { DEEPSEEK_API_KEY: 'synthetic-key' }

assert.ok(existsSync(new URL('../../lib/client.js', import.meta.url)), 'run npm run build first')

/** Set to a folder to keep screenshots for a visual check. */
const { SCREENSHOTS } = process.env
if (SCREENSHOTS) mkdirSync(SCREENSHOTS, { recursive: true })
const shot = async (page, name) => { if (SCREENSHOTS) await page.screenshot({ path: `${SCREENSHOTS}/${name}.png`, clip: { x: 0, y: 0, width: 420, height: 160 } }) }

const waitForTitle = (page, title) => page.waitForFunction((wanted) => document.title === wanted, title)

async function openLocalAgents(page) {
  const [response] = await Promise.all([page.waitForResponse(/\/api\/local-agents\/sessions/), button(page, 'Local Agents').click()])
  assert.equal(response.status(), 200)
  await button(page, 'Fishball').last().click()
}

async function assertBranded(page) {
  await waitForTitle(page, PRODUCT)
  assert.equal(await tag(page).innerText(), PRODUCT)
}

async function assertUpstreamFirstRun(page) {
  await page.getByRole('dialog').getByText(NOTICE.en).waitFor()
  assert.equal(await page.title(), UPSTREAM)
  await button(page, 'Continue').click()
  await page.getByText('Sign in to your DeepSeek account', { exact: false }).waitFor()
  await button(page, 'Sign in').waitFor()
}

// Each scenario has its own home, so two run side by side. More than that slows every one of them.
describe('fishball-generic in the browser', { concurrency: 2 }, () => {
  test('first run, then disabled, then enabled again', async (t) => {
    const session = await createSession(t)
    const { mock, hosts } = session

    await t.test('enabled: neutral first run, provider, model and chat', async () => {
      const watch = ['DeepSeek', NOTICE.en]
      const { page, errors, seen } = await session.open({ env, watch })
      await assertBranded(page)
      await skipGuide(page)
      assert.doesNotMatch(await page.locator('body').innerText(), DEEPSEEK)
      assert.equal(await page.getByRole('dialog').count(), 0, 'no dialog opens by itself')
      assert.deepEqual(await seen(), [], 'never shown, not even briefly')

      await addMockProvider(page, mock)
      await selectMockModel(page, session)
      // The user's own words must stay as they are, in the chat and in the page title.
      await chat(page, mock, `Tell me about ${UPSTREAM}`)
      await page.getByText(`Tell me about ${UPSTREAM}`).last().waitFor()
      await page.waitForFunction((suffix) => document.title.endsWith(suffix), ` — ${PRODUCT}`)
      await openLocalAgents(page)
      assert.deepEqual(errors, [])
      await session.close()

      t.diagnostic(`hosts while enabled: ${JSON.stringify(hosts)}`)
      assert.deepEqual([...hosts.dsh, ...hosts.browser].filter((name) => DEEPSEEK.test(name)), [], 'no DeepSeek host')
      assert.deepEqual(hosts.dsh, [], 'DSH contacted only the mock provider')
      assert.deepEqual(hosts.page, [], 'the page contacted only DSH')
    })

    await t.test('disabled: DeepSeek returns, Fishball and Local Agents still work', async () => {
      const { page, errors } = await session.open({ env, without: [GENERIC] })
      await page.waitForFunction((name) => document.title.endsWith(name), UPSTREAM)
      assert.equal(await tag(page).innerText(), 'Deepseek Harness')
      await chat(page, mock, 'Still there?')
      await openLocalAgents(page)
      await button(page, 'Settings').click()
      const settings = page.getByRole('dialog', { name: 'Settings' })
      await button(settings, 'Models').click()
      await settings.getByText('Mock Provider').waitFor()
      await settings.getByText('DeepSeek API', { exact: true }).waitFor()
      assert.deepEqual(errors, [])
      await session.close()
      // Also proves that the proxy would have seen DeepSeek traffic above.
      assert.ok(hosts.dsh.includes('api.deepseek.com'), 'the DeepSeek provider is back')
    })

    await t.test('enabled again: branding returns and the settings are kept', async () => {
      const { page, errors } = await session.open({ env })
      await page.waitForFunction((name) => document.title.endsWith(name), PRODUCT)
      assert.equal(await tag(page).innerText(), PRODUCT)
      await chat(page, mock, 'And now?')
      assert.deepEqual(errors, [])
    })
  })

  test('Chinese first run', async (t) => {
    const session = await createSession(t, { locale: 'zh-CN' })
    const { page, seen } = await session.open({ watch: ['DeepSeek', NOTICE.zh, HEADLINE.theirs] })
    await assertBranded(page)
    await skipGuide(page)
    await page.getByText(HEADLINE.ours, { exact: true }).waitFor()
    assert.equal(await page.getByRole('dialog').count(), 0, 'no dialog opens by itself')
    assert.deepEqual(await seen(), [], 'never shown, not even briefly')
    await button(page, '设置').click()
    await button(page.getByRole('dialog', { name: '设置' }), '模型').click()
    await page.getByRole('dialog', { name: '设置' }).getByText('添加模型提供商').first().waitFor()
    await page.getByRole('dialog', { name: '设置' }).getByRole('button', { name: '关闭' }).click()
    await button(page, '插件').click()
    await button(page, '添加插件').click()
    await button(page, '插件安装引导和示例').click()
    await page.getByText(`来源不明的插件可能损坏 ${PRODUCT}，`).waitFor()
  })

  test('the Chinese headline follows the plugin, without a restart', async (t) => {
    const session = await createSession(t, { locale: 'zh-CN' })
    const { page, errors } = await session.open()
    const headline = (text) => page.getByText(text, { exact: true })
    await headline(HEADLINE.ours).waitFor()
    const flip = async () => {
      await button(page, '插件').click()
      await page.getByText(GENERIC, { exact: true }).first().click()
      await page.getByRole('switch', { name: `启用 ${GENERIC}`, exact: true }).click()
    }
    await flip()
    await waitForTitle(page, UPSTREAM)
    await page.reload()
    await headline(HEADLINE.theirs).waitFor({ state: 'attached' })
    assert.equal(await headline(HEADLINE.ours).count(), 0)
    assert.deepEqual(errors, [])

    const { page: again } = await session.open()
    await again.getByText(HEADLINE.ours, { exact: true }).waitFor()
    assert.equal(await again.getByText(HEADLINE.theirs, { exact: true }).count(), 0)
  })

  test('without the plugin, a first run is DSH\'s own', async (t) => {
    const session = await createSession(t)
    const { page } = await session.open({ without: [GENERIC] })
    await assertUpstreamFirstRun(page)
  })

  test('switched off and on in the Plugins page, without a restart', async (t) => {
    const session = await createSession(t)
    const { page, errors } = await session.open()
    await assertBranded(page)
    await button(page, 'Plugins').click()
    await page.getByText(GENERIC, { exact: true }).first().click()
    const enabled = page.getByRole('switch', { name: `Enable ${GENERIC}` })
    await enabled.click()
    await waitForTitle(page, UPSTREAM)
    assert.equal(await tag(page).innerText(), 'Deepseek Harness')

    await enabled.click()
    await assertBranded(page)

    await enabled.click()
    await waitForTitle(page, UPSTREAM)
    await page.reload()
    await assertUpstreamFirstRun(page)
    assert.deepEqual(errors, [])
  })

  // fishball-core writes "Deepseek Harness" into its logo.
  for (const [colorScheme, locale] of [['light', 'en-US'], ['dark', 'en-US'], ['light', 'zh-CN'], ['dark', 'zh-CN']]) {
    test(`logo label: ${colorScheme}, ${locale}`, async (t) => {
      const zh = locale === 'zh-CN'
      const session = await createSession(t, { locale })
      const { page, seen } = await session.open({ watch: ['DeepSeek'], colorScheme })
      await assertBranded(page)
      assert.deepEqual(await seen(), [], 'not shown in any frame of the first load')
      assert.ok(await tag(page).isVisible())
      await shot(page, `logo-${colorScheme}-${locale}-wide`)

      await button(page, zh ? '收起侧边栏' : 'Collapse sidebar').click()
      await tag(page).waitFor({ state: 'hidden' })
      await page.waitForTimeout(400) // DSH slides the sidebar.
      await shot(page, `logo-${colorScheme}-${locale}-collapsed`)
      assert.doesNotMatch(await page.locator('html').innerHTML(), /deepseek harness/i, 'not in a hidden label or title either')
      await button(page, zh ? '打开侧边栏' : 'Open sidebar').click()
      await tag(page).waitFor()
      await page.reload()
      await assertBranded(page)
      assert.deepEqual(await seen(), [], 'not shown in any frame since the reload')

      const off = await session.open({ without: [GENERIC], colorScheme })
      await tag(off.page).waitFor()
      assert.equal(await tag(off.page).innerText(), 'Deepseek Harness')
      await shot(off.page, `logo-${colorScheme}-${locale}-off`)
    })
  }
})
