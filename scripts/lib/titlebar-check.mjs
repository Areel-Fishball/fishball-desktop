/** Checks, inside the app's page, that the window's drag area and buttons leave every control reachable. */

/** Runs in the page. Looks at what a click would really hit, not only at what our own style sheet lists. */
function inspect(landmarks) {
  /** Where the three window buttons are, with some air. */
  const BUTTONS = { right: 82, bottom: 36 }
  const region = (element, pseudo) => getComputedStyle(element, pseudo).webkitAppRegion
  const strip = Number.parseFloat(getComputedStyle(document.documentElement, '::before').height)
  if (!(strip >= 38) || region(document.documentElement, '::before') !== 'drag') return ['the top strip does not drag the window']
  const label = (element) => `${element.localName} "${(element.getAttribute('aria-label') || element.textContent || '').trim().slice(0, 40)}"`
  const problems = []
  // A chat's header leaves this much free on the left. There is no chat here to look at, so the value itself is checked.
  const drawer = document.querySelector('[data-sidebar-drawer]')
  const opener = document.querySelector('[data-shell-leading] [data-sidebar-opener]')?.getBoundingClientRect()
  if (drawer && opener?.width) {
    const ruler = drawer.appendChild(document.createElement('div'))
    ruler.style.cssText = 'position: absolute; height: 0; width: var(--dsh-frame-leading-clearance)'
    if (ruler.offsetWidth < opener.right) problems.push("a chat's header lies under the button that opens the sidebar")
    ruler.remove()
  }
  const reachable = (element) => {
    const box = element.getBoundingClientRect()
    const hit = document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2)
    return hit !== null && element.contains(hit)
  }
  // Covered controls are skipped below, so a notice over the page would make every layout pass unseen.
  if (![...document.querySelectorAll(landmarks)].some(reachable)) problems.push('something covers the page')
  for (const element of document.body.querySelectorAll('*')) {
    // A second drag area could cover controls that were cut out of the first.
    // That of the guide comes before all that can be clicked in it, and it covers the page.
    if (region(element) === 'drag' && !element.matches('[data-fishball-guide-phase] > :first-child')) problems.push(`${label(element)} is a drag area of its own`)
    const box = element.getBoundingClientRect()
    if (box.width === 0 || box.height === 0 || box.top >= strip || box.bottom <= 0) continue
    const style = getComputedStyle(element)
    if (!element.matches('button, a[href], input, select, textarea, summary, iframe, [role=button], [role=tab], [role=switch]') && !['pointer', 'text', 'col-resize'].includes(style.cursor)) continue
    const hit = document.elementFromPoint((box.left + box.right) / 2, (Math.max(box.top, 0) + Math.min(box.bottom, strip)) / 2)
    if (!hit || !(element === hit || element.contains(hit))) continue // hidden, off screen or covered
    let owner = element
    while (owner && region(owner) !== 'no-drag') owner = owner.parentElement
    if (!owner) problems.push(`${label(element)} lies under the drag area`)
    if (box.left < BUTTONS.right && box.top < BUTTONS.bottom && !element.matches('[role=dialog], iframe')) problems.push(`${label(element)} lies under the window buttons`)
  }
  return problems
}

/** One of these must be clickable in every layout; settings and the first-run guide are dialogs over the page. */
const LANDMARKS = '[data-sidebar-toggle], [data-sidebar-opener], [data-sidebar-right-mode]'
const DIALOG_LANDMARKS = '[role=dialog] button'

const click = (selector) => `(() => { const item = ${selector}; item?.click(); return !!item })()`
const query = (selector) => `document.querySelector(${JSON.stringify(selector)})`
const button = (text) => `[...document.querySelectorAll('button')].find((item) => item.innerText.trim() === ${JSON.stringify(text)})`

/** Out of the guide: its Skip leads to the last page, where the button with the same mark closes it, and all swim home first. */
const LEAVE_GUIDE = `(async () => {
  const until = async (find) => { for (const end = Date.now() + 10_000; Date.now() < end; await new Promise((done) => setTimeout(done, 50))) { const found = find(); if (found) return found } }
  for (const page of ['', ':is([data-fishball-guide-name=unready], [data-fishball-guide-name=say])'])
    (await until(() => document.querySelector('[data-fishball-guide-phase=open]' + page + ' [data-fishball-guide-skip]')))?.click()
  return !!await until(() => !document.querySelector('[data-fishball-guide-phase]'))
})()`

/**
 * @param {{ evaluate(expression: string): Promise<any>, resize(width?: number, height?: number): Promise<void> }} page
 * @param {() => Promise<void>} settle waits for DSH's animations
 * @returns {Promise<string[]>} the layouts that were checked
 */
export async function checkTitlebar(page, settle) {
  const layouts = [
    // Fishball opens it in a new profile, and it covers everything else.
    ['first-run guide', undefined],
    ['Plugins', button('Plugins'), LEAVE_GUIDE],
    ['icon rail', query('[data-sidebar-toggle]')],
    ['full sidebar', query('[data-sidebar-toggle]')],
    ['right panel', query('[data-sidebar-right-expand]'), click(button('Everything'))],
    ['right panel, whole window', query('[data-sidebar-right-mode=fullscreen]')],
    ['right panel closed', query('[data-sidebar-right-toggle]')],
    ['narrow window', undefined],
    ['narrow window, drawer', query('[data-sidebar-opener]')],
    ['narrow window, Plugins', button('Plugins')],
    ['settings', button('Settings')],
  ]
  const failures = []
  for (const [name, target, first] of layouts) {
    if (name === 'narrow window') await page.resize(720, 560)
    if (name === 'settings') await page.resize()
    await settle()
    if (await page.evaluate(click(button('Continue')))) await settle() // DSH's preview notice can come late
    if (first) { await page.evaluate(first); await settle() }
    if (target && !await page.evaluate(click(target))) { failures.push(`${name}: its button was not found`); continue }
    await settle()
    failures.push(...(await page.evaluate(`(${inspect})(${JSON.stringify(['first-run guide', 'settings'].includes(name) ? DIALOG_LANDMARKS : LANDMARKS)})`) ?? ['no answer']).map((problem) => `${name}: ${problem}`))
  }
  if (failures.length > 0) throw new Error(`the titlebar covers controls:\n  ${[...new Set(failures)].join('\n  ')}`)
  return layouts.map(([name]) => name)
}
