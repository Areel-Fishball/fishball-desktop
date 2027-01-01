import { cloneElement, createElement, isValidElement, useSyncExternalStore } from 'react'
import type { ComponentType, FunctionComponent, ReactElement, ReactNode } from 'react'
import type { StoredEntry } from '@deepseek-ai/dsh-client-ui-slots/client'
import type { SidebarBrandMarkOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { Tag } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { FISH } from '../fish.ts'
import { PRODUCT, rebrand } from '../product.ts'
import type { Observable } from './observable.ts'
import type { TestVersion } from './test-version.ts'

/** For the seats where nothing else puts a logo; DSH would show its whale. */
export function BrandMark({ size }: SidebarBrandMarkOwnerProps) {
  return (
    <svg width={size} height={size} viewBox={FISH.viewBox} aria-hidden="true">
      <path d={FISH.body} fill="currentColor" />
      <path d={FISH.eye} fill={FISH.accent} />
    </svg>
  )
}

/** Rename text in an element tree, keeping every element, key and handler. */
export function rebrandNode(node: ReactNode): ReactNode {
  if (typeof node === 'string') return rebrand(node)
  if (Array.isArray(node)) return node.map(rebrandNode)
  if (!isValidElement<{ children?: ReactNode }>(node)) return node
  const { children } = node.props
  if (children === undefined) return node
  // Spread, as the original call did, so React does not ask for keys.
  return cloneElement(node as ReactElement, undefined, ...(Array.isArray(children) ? children : [children]).map(rebrandNode))
}

const isPlainFunction = (component: unknown): component is FunctionComponent<object> =>
  typeof component === 'function' && !component.prototype?.isReactComponent

const renamed = new WeakMap<object, ComponentType<object>>()

/** The same component with renamed output. Its hooks run in the wrapper, so it keeps its behaviour. */
function rename(component: FunctionComponent<object>): ComponentType<object> {
  let wrapper = renamed.get(component)
  if (!wrapper) {
    wrapper = function RenamedBrandName(props: object) { return rebrandNode(component(props) as ReactNode) }
    renamed.set(component, wrapper)
  }
  return wrapper
}

const never = () => () => {}
const nothing = () => undefined
/** Past the end of the logo, which fishball-core draws wider than its box. */
const TAG = { marginLeft: 16 }

/**
 * The sidebar name. fishball-core's logo has "Deepseek Harness" written into it, and also carries the button's
 * label, status and click. So it is rendered as it is with only that text changed, not replaced. Beside it stands a tag while a test version runs: on the Mac
 * the window shows no title.
 */
export function createBrandName(entries: Observable<readonly StoredEntry[]>, test?: { version: TestVersion, label: () => string }) {
  return function BrandName(props: object) {
    const all = useSyncExternalStore(entries.subscribe, entries.getSnapshot)
    const state = useSyncExternalStore(test?.version.subscribe ?? never, test?.version.getSnapshot ?? nothing)
    const next = all.find((entry) => entry.component !== BrandName)
    // An entry with injected props needs DSH's renderer, so it cannot be rendered from here.
    const name = !next || next.inject || next.store || next.locale || !isPlainFunction(next.component) ? PRODUCT : createElement(rename(next.component), props)
    if (!test || !state?.isTest) return name
    return <>{name}<span title={state.version} data-fishball-test-tag="" style={TAG}><Tag tone="warning">{test.label()}</Tag></span></>
  }
}
