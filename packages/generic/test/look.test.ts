/** The shared classes of our own rows and pages inside DSH. */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { addLook, LOOK, LOOK_CSS } from '../src/client/look.ts'

const CSS = LOOK_CSS.replace(/\/\*[\s\S]*?\*\//g, '')
const all = (pattern: RegExp) => [...new Set([...CSS.matchAll(pattern)].map(([, name]) => name!))].sort()

test('every class of the look has a rule, and no rule names another one', () => {
  const selectors = [...CSS.matchAll(/([^{}]+)\{/g)].map(([, selector]) => selector).join('\n')
  const ruled = [...new Set([...selectors.matchAll(/\.(fbd-[\w-]+)/g)].map(([, name]) => name!))].sort()
  assert.deepEqual(ruled, Object.values(LOOK).toSorted())
})

test('every variable of our own is defined in the sheet', () => {
  const defined = all(/(--fbd-[\w-]+)\s*:/g)
  const used = all(/var\(\s*(--fbd-[\w-]+)/g)
  assert.ok(used.length > 0)
  assert.deepEqual(used.filter((name) => !defined.includes(name)), [])
  assert.deepEqual(all(/var\(\s*(--[\w-]+)/g).filter((name) => !/^--(fbd|dsw)-/.test(name)), [], 'the others are DSH\'s')
})

test('the sheet is one element in the head, and only that one is taken out again', () => {
  type Element = { tag: string, textContent: string, remove: () => void }
  const children: Element[] = []
  const isNow = (...expected: (Element | undefined)[]) => children.length === expected.length && children.every((child, at) => child === expected[at])
  const createElement = (tag: string): Element => {
    const element = { tag, textContent: '', remove: () => { children.splice(children.indexOf(element), 1) } }
    return element
  }
  const page = { createElement, head: { append: (...added: Element[]) => { children.push(...added) } } } as unknown as Document
  const other = createElement('style')
  children.push(other)
  const removeFirst = addLook(page)
  assert.deepEqual(children.map(({ tag, textContent }) => [tag, textContent]), [['style', ''], ['style', LOOK_CSS]])
  // Each plugin brings the sheet for itself.
  const removeSecond = addLook(page)
  const second = children[2]
  removeFirst()
  assert.ok(isNow(other, second))
  removeSecond()
  assert.ok(isNow(other))
})
