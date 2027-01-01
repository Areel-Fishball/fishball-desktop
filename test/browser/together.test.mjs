/** fishball-generic and Fishball itself in one app. Needs `npm run build`. */
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { addMockProvider, button, chat, createSession, MOCK_MODEL, selectMockModel, skipGuide, tag } from '../../packages/generic/test/browser/harness.mjs'

const GENERIC = 'fishball-generic'
const UPSTREAM_TAG = 'Deepseek Harness'
const PRODUCT = 'Fishball Desktop'
const backToFishball = (page) => button(page, 'Fishball').last().click()

/** Through Settings, as a user does. DSH applies it without a reload. */
async function switchLanguage(page, settings, from, to, close) {
  await button(page, settings).click()
  const dialog = page.getByRole('dialog', { name: settings })
  await dialog.getByRole('button', { name: from, exact: true }).or(dialog.getByRole('combobox').filter({ hasText: from })).first().click()
  await page.getByRole('option', { name: to }).or(page.getByRole('menuitemradio', { name: to })).or(page.getByRole('menuitem', { name: to })).first().click()
  await page.getByRole('dialog', { name: close.dialog }).getByRole('button', { name: close.button, exact: true }).click()
}

describe('all of it together', { concurrency: 2 }, () => {
  test('fishball-generic on, off and on again: Fishball chats', async (t) => {
    const session = await createSession(t)
    const { mock } = session

    await t.test('on, with a language switch', async () => {
      const { page, errors } = await session.open()
      await skipGuide(page)
      await addMockProvider(page, mock)
      await selectMockModel(page, session)
      await chat(page, mock, 'First question')
      await switchLanguage(page, 'Settings', 'English', '中文', { dialog: '设置', button: '关闭' })
      assert.equal(await tag(page).innerText(), PRODUCT)

      await switchLanguage(page, '设置', '中文', 'English', { dialog: 'Settings', button: 'Close' })
      await chat(page, mock, 'Second question')
      assert.deepEqual(errors, [])
    })

    for (const [name, without] of [['off', [GENERIC]], ['on again', []]]) {
      await t.test(name, async () => {
        const { page, errors } = await session.open({ without })
        await page.waitForFunction((wanted) => document.querySelector('[data-fishball-logo-tag]')?.innerText === wanted, without.length ? UPSTREAM_TAG : PRODUCT)
        await chat(page, mock, `Question with it ${name}`)
        // The saved choice stays and still answers, and another can be chosen.
        await button(page, 'Fishball settings').first().click()
        const picker = page.locator('[data-settings-model="fb.model"]')
        await picker.locator('option', { hasText: MOCK_MODEL }).waitFor({ state: 'attached' })
        assert.deepEqual(await picker.locator('option').evaluateAll((options) => options.map((option) => option.disabled)), [false])
        await backToFishball(page)
        await page.getByText(`Mock answer to: Question with it ${name}`).last().waitFor()
        assert.deepEqual(errors, [])
      })
    }
  })
})
