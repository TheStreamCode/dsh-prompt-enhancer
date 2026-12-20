import assert from 'node:assert/strict'

// A tiny persistent hook runtime for the composer activity. It is deliberately
// static (no React) but keeps hook slots across renders so the effects, refs
// and async handlers can be exercised more faithfully than the one-shot state
// override shim in client.test.mjs. Nested hook-bearing components are not
// supported; the tested trees contain only hook-free children.
let captured = null
globalThis.window = { __ModuleLoader__: { load(spec) { captured = spec } } }
globalThis.document = { baseURI: 'http://127.0.0.1:38497/' }
await import('../client.js')

let active = null

function depsChanged(previous, next) {
  if (previous === undefined || next === undefined) return true
  if (previous.length !== next.length) return true
  return previous.some((value, index) => !Object.is(value, next[index]))
}

function requireHooks() {
  if (active === null) throw new Error('nested hook-bearing components are not supported by this test harness')
  return active
}

const React = {
  createElement(type, props, ...children) {
    if (typeof type === 'function') {
      const saved = active
      active = null
      try {
        return type({ ...(props ?? {}), children })
      } finally {
        active = saved
      }
    }
    return { type, props: props ?? {}, children }
  },
  useState(initial) {
    const runtime = requireHooks()
    const index = runtime.index++
    if (runtime.hooks.length <= index) {
      runtime.hooks.push({ kind: 'state', value: typeof initial === 'function' ? initial() : initial })
    }
    const slot = runtime.hooks[index]
    const set = (next) => {
      const value = typeof next === 'function' ? next(slot.value) : next
      if (Object.is(slot.value, value)) return
      slot.value = value
      runtime.dirty = true
    }
    return [slot.value, set]
  },
  useEffect(fn, deps) {
    const runtime = requireHooks()
    const index = runtime.index++
    if (runtime.hooks.length <= index) runtime.hooks.push({ kind: 'effect', deps: undefined, cleanup: undefined })
    runtime.hooks[index].pending = { fn, deps }
  },
  useLayoutEffect(fn, deps) {
    React.useEffect(fn, deps)
  },
  useRef(initial) {
    const runtime = requireHooks()
    const index = runtime.index++
    if (runtime.hooks.length <= index) runtime.hooks.push({ kind: 'ref', current: initial })
    return runtime.hooks[index]
  },
  useCallback(fn, deps) {
    const runtime = requireHooks()
    const index = runtime.index++
    if (runtime.hooks.length <= index) runtime.hooks.push({ kind: 'memo', value: fn, deps })
    const slot = runtime.hooks[index]
    if (depsChanged(slot.deps, deps)) {
      slot.value = fn
      slot.deps = deps
    }
    return slot.value
  },
  useMemo(fn, deps) {
    const runtime = requireHooks()
    const index = runtime.index++
    if (runtime.hooks.length <= index) runtime.hooks.push({ kind: 'memo', value: undefined, deps: undefined, ready: false })
    const slot = runtime.hooks[index]
    if (!slot.ready || depsChanged(slot.deps, deps)) {
      slot.value = fn()
      slot.deps = deps
      slot.ready = true
    }
    return slot.value
  },
  useSyncExternalStore(subscribe, getSnapshot) {
    const runtime = requireHooks()
    const index = runtime.index++
    if (runtime.hooks.length <= index) runtime.hooks.push({ kind: 'store', unsubscribe: undefined })
    const slot = runtime.hooks[index]
    if (slot.unsubscribe === undefined) {
      slot.unsubscribe = subscribe(() => { runtime.dirty = true }) ?? (() => {})
    }
    return getSnapshot()
  },
}

const runtimes = []
function createRender(component, initialProps) {
  const runtime = {
    component,
    props: initialProps,
    hooks: [],
    index: 0,
    dirty: false,
    tree: null,
    unmounted: false,
    render(patch) {
      if (patch !== undefined) runtime.props = { ...runtime.props, ...patch }
      active = runtime
      runtime.index = 0
      runtime.dirty = false
      runtime.tree = runtime.component(runtime.props)
      active = null
      runtime.flushEffects()
      return runtime.tree
    },
    flushEffects() {
      for (const slot of runtime.hooks) {
        if (slot === undefined || slot.pending === undefined) continue
        const { fn, deps } = slot.pending
        slot.pending = undefined
        if (!depsChanged(slot.deps, deps)) continue
        if (typeof slot.cleanup === 'function') slot.cleanup()
        slot.cleanup = undefined
        slot.deps = deps
        const cleanup = fn()
        if (typeof cleanup === 'function') slot.cleanup = cleanup
      }
    },
    unmount() {
      for (const slot of runtime.hooks) {
        if (slot !== undefined && typeof slot.cleanup === 'function') slot.cleanup()
        if (slot !== undefined) slot.cleanup = undefined
      }
      runtime.unmounted = true
    },
  }
  runtime.render()
  runtimes.push(runtime)
  return runtime
}

async function flush(runtime) {
  for (let i = 0; i < 8; i += 1) {
    await new Promise((resolve) => setImmediate(resolve))
    if (runtime.dirty && !runtime.unmounted) runtime.render()
  }
}

// ---- minimal registration context ----
const plugin = captured.factory((name) => {
  assert.equal(name, 'react')
  return React
})
const registrations = []
const slots = {
  inject(_name, callback) { callback() },
  register(options, component) {
    registrations.push({ options, component })
    return () => {}
  },
}
const modelStores = new Map()
const modelDirectories = {
  directoryFor(sessionId) {
    if (!modelStores.has(sessionId)) {
      modelStores.set(sessionId, { getSnapshot: () => modelSnapshotFor.get(sessionId), subscribe: () => () => {} })
    }
    return { store: modelStores.get(sessionId) }
  },
}
const modelSnapshotFor = new Map([
  ['session-1', { current: { provider: 'alpha', model: 'alpha-1', reasoningEffort: 'high' }, groups: [], failures: [], status: 'ready' }],
  ['session-2', { current: { provider: 'beta', model: 'beta-1' }, groups: [], failures: [], status: 'ready' }],
])
for (const [sessionId, snapshot] of modelSnapshotFor) {
  modelStores.set(sessionId, {
    getSnapshot: () => modelSnapshotFor.get(sessionId) ?? snapshot,
    subscribe: () => () => {},
  })
}
plugin.apply({
  slots,
  inject(deps, callback) {
    assert.deepEqual(deps, ['slots', 'modelDirectories'])
    callback({ slots, modelDirectories })
  },
})
const activity = registrations.find((entry) => entry.options.name === 'conversation.input.activity')
assert.ok(activity)

// ---- tree helpers ----
function walk(node, visit) {
  if (node === null || node === undefined || typeof node === 'boolean') return
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  if (typeof node === 'string' || typeof node === 'number') {
    visit(node)
    return
  }
  if (typeof node === 'object') {
    visit(node)
    if (Array.isArray(node.children)) for (const child of node.children) walk(child, visit)
  }
}
function textOf(node) {
  const parts = []
  walk(node, (item) => { if (typeof item === 'string' || typeof item === 'number') parts.push(String(item)) })
  return parts.join(' ')
}
function allNodes(node) {
  const out = []
  walk(node, (item) => { if (item && typeof item === 'object') out.push(item) })
  return out
}
function triggerOf(tree) {
  return allNodes(tree).find((node) => node.type === 'button' && node.props['aria-label'] === 'Enhance prompt with AI')
}
function stopOf(tree) {
  return allNodes(tree).find((node) => node.type === 'button' && node.props['aria-label'] === 'Stop enhancing prompt')
}

// ---- controllable fetch ----
let fetchCalls = []
let pendingFetch = []
function installFetch() {
  globalThis.fetch = (url, options) => {
    const call = { url, options }
    fetchCalls.push(call)
    return new Promise((resolve, reject) => {
      const entry = {
        call,
        resolve: (payload, status = 200) => resolve({ ok: status >= 200 && status < 300, status, json: async () => payload }),
        reject,
      }
      pendingFetch.push(entry)
      options.signal?.addEventListener('abort', () => {
        const index = pendingFetch.indexOf(entry)
        if (index !== -1) pendingFetch.splice(index, 1)
        reject(new DOMException('The operation was aborted.', 'AbortError'))
      }, { once: true })
    })
  }
}
function resetFetch() {
  fetchCalls = []
  pendingFetch = []
}
async function resolveEnhance(payload, status = 200) {
  const next = pendingFetch.shift()
  assert.ok(next, 'an enhance request is pending')
  next.resolve(payload, status)
  await new Promise((resolve) => setImmediate(resolve))
}

const PortalComponent = (props) => React.createElement('div', { className: 'test-portal' }, props.children)
let currentInput = null
let currentModelStore = modelStores.get('session-1')
const activeCalls = []
const setDraftCalls = []
const actions = { setDraft: (text) => { setDraftCalls.push(text) } }

function activityProps(overrides = {}) {
  return {
    locked: false,
    onActiveChange: (active) => { activeCalls.push(active) },
    sessionId: 'session-1',
    useInput: (selector) => selector(currentInput),
    inputActions: actions,
    modelStore: currentModelStore,
    useDocumentPortal: () => PortalComponent,
    useChat: (selector) => selector({ legacy: { nodes: [] } }),
    ...overrides,
  }
}
function resetState(draft = 'hello world', extra = {}) {
  currentInput = { draft, draftRev: 1, phase: 'plain', occurrences: [], attachmentIds: ['att-1'], ...extra }
  activeCalls.length = 0
  setDraftCalls.length = 0
  resetFetch()
  installFetch()
}
function noticeText(tree) {
  return allNodes(tree).find((node) => node.props?.className?.startsWith('dpe-toast') === true)
    ? textOf(allNodes(tree).find((node) => node.props?.className?.startsWith('dpe-toast') === true))
    : ''
}
function success(text) {
  return { ok: true, enhancedText: text, model: { provider: 'alpha', model: 'alpha-1', name: 'Alpha One' } }
}

let runtime
let tree
let trigger

// ---- Stop aborts, restores the trigger, keeps the draft, and a retry works ----
resetState()
currentModelStore = modelStores.get('session-1')
runtime = createRender(activity.component, activityProps())
tree = runtime.tree
trigger = triggerOf(tree)
assert.ok(trigger)
trigger.props.onClick()
runtime.render()
assert.equal(fetchCalls.length, 1)
assert.deepEqual(activeCalls, [true], 'pending opens the activity')
assert.ok(stopOf(runtime.tree), 'pending replaces the trigger with Stop')
const firstSignal = fetchCalls[0].options.signal
stopOf(runtime.tree).props.onClick()
assert.equal(firstSignal.aborted, true, 'Stop aborts the in-flight request')
await flush(runtime)
assert.equal(activeCalls.at(-1), false, 'Stop releases the expanded activity')
assert.ok(triggerOf(runtime.tree), 'the trigger returns after Stop')
assert.equal(setDraftCalls.length, 0, 'Stop never changes the draft')
assert.match(noticeText(runtime.tree), /Enhancement stopped\. Your draft is unchanged\./)
assert.equal(currentInput.draft, 'hello world')

// A new enhancement after Stop works and writes the result.
triggerOf(runtime.tree).props.onClick()
runtime.render()
assert.equal(fetchCalls.length, 2)
await resolveEnhance(success('  Retried result.  '))
await flush(runtime)
assert.deepEqual(setDraftCalls, ['Retried result.'])
assert.equal(activeCalls.at(-1), false)
assert.match(noticeText(runtime.tree), /Prompt enhanced\./)

// ---- a synchronous double click starts one request ----
resetState()
runtime.render()
tree = runtime.tree
trigger = triggerOf(tree)
trigger.props.onClick()
trigger.props.onClick()
runtime.render()
assert.equal(fetchCalls.length, 1, 'a second click while pending is ignored')
await resolveEnhance(success('Single result.'))
await flush(runtime)
assert.deepEqual(setDraftCalls, ['Single result.'])
assert.deepEqual(activeCalls, [true, false])

// ---- a session change aborts the old request and clears the activity ----
resetState('first session draft')
runtime.render()
triggerOf(runtime.tree).props.onClick()
runtime.render()
const sessionOneSignal = fetchCalls[0].options.signal
assert.ok(stopOf(runtime.tree))
currentInput = { draft: 'second session draft', draftRev: 1, phase: 'plain', occurrences: [], attachmentIds: [] }
currentModelStore = modelStores.get('session-2')
runtime.render({ sessionId: 'session-2', modelStore: currentModelStore })
assert.equal(sessionOneSignal.aborted, true, 'switching session aborts the request')
runtime.render()
assert.equal(activeCalls.at(-1), false, 'switching session releases the activity')
assert.ok(triggerOf(runtime.tree), 'the new session shows its trigger')
assert.equal(setDraftCalls.length, 0)
await flush(runtime)
assert.equal(setDraftCalls.length, 0, 'the aborted result is never applied')
assert.equal(noticeText(runtime.tree), '', 'an aborted old session shows no stale notice')

// The new session sends its own draft and model selection.
triggerOf(runtime.tree).props.onClick()
runtime.render()
assert.equal(fetchCalls.length, 2)
const secondBody = JSON.parse(fetchCalls[1].options.body)
assert.equal(secondBody.text, 'second session draft')
assert.deepEqual(secondBody.chatSelection, { provider: 'beta', model: 'beta-1' })
await resolveEnhance(success('Second session result.'))
await flush(runtime)
assert.deepEqual(setDraftCalls, ['Second session result.'])

// ---- unmount aborts a pending request and releases the activity ----
resetState()
currentModelStore = modelStores.get('session-1')
runtime = createRender(activity.component, activityProps({ sessionId: 'session-1', modelStore: currentModelStore }))
triggerOf(runtime.tree).props.onClick()
runtime.render()
const unmountSignal = fetchCalls[0].options.signal
runtime.unmount()
assert.equal(unmountSignal.aborted, true, 'unmount aborts the in-flight request')
assert.equal(activeCalls.at(-1), false, 'unmount releases the activity')
await new Promise((resolve) => setImmediate(resolve))
assert.equal(setDraftCalls.length, 0)

// ---- results are discarded when the draft, phase, or reference chips changed ----
resetState('same text')
runtime = createRender(activity.component, activityProps())
triggerOf(runtime.tree).props.onClick()
runtime.render()
currentInput = { ...currentInput, draftRev: 2 } // same text, new revision
runtime.render()
await resolveEnhance(success('stale revision'))
await flush(runtime)
assert.equal(setDraftCalls.length, 0)
assert.match(noticeText(runtime.tree), /Your draft changed while enhancing/)
assert.equal(activeCalls.at(-1), false)

resetState('same text')
runtime = createRender(activity.component, activityProps())
triggerOf(runtime.tree).props.onClick()
runtime.render()
currentInput = { ...currentInput, phase: 'sending' }
runtime.render()
await resolveEnhance(success('stale phase'))
await flush(runtime)
assert.equal(setDraftCalls.length, 0)
assert.match(noticeText(runtime.tree), /Your draft changed while enhancing/)

resetState('same text')
runtime = createRender(activity.component, activityProps())
triggerOf(runtime.tree).props.onClick()
runtime.render()
currentInput = { ...currentInput, occurrences: [{ start: 0, end: 2, occurrenceId: 1 }] }
runtime.render()
await resolveEnhance(success('stale chips'))
await flush(runtime)
assert.equal(setDraftCalls.length, 0)
assert.match(noticeText(runtime.tree), /Your draft changed while enhancing/)

// ---- an empty success payload is an error and does not change the draft ----
resetState('empty result draft')
runtime = createRender(activity.component, activityProps())
triggerOf(runtime.tree).props.onClick()
runtime.render()
await resolveEnhance({ ok: true, enhancedText: '   ', model: { provider: 'alpha', model: 'alpha-1', name: 'Alpha One' } })
await flush(runtime)
assert.equal(setDraftCalls.length, 0)
assert.match(noticeText(runtime.tree), /returned an empty prompt/)
assert.equal(activeCalls.at(-1), false)

// ---- error and model text render as text, never as markup ----
resetState('xss draft')
runtime = createRender(activity.component, activityProps())
triggerOf(runtime.tree).props.onClick()
runtime.render()
const markup = '<img src=x onerror="window.__pwned=1">'
await resolveEnhance({
  ok: true,
  enhancedText: markup,
  model: { provider: 'alpha', model: 'alpha-1', name: markup },
})
await flush(runtime)
assert.deepEqual(setDraftCalls, [markup], 'model text is passed verbatim as plain draft text')
assert.equal(allNodes(runtime.tree).some((node) => node.type === 'img'), false)
assert.equal(allNodes(runtime.tree).some((node) => node.props?.dangerouslySetInnerHTML !== undefined), false)

resetState('error draft')
runtime = createRender(activity.component, activityProps())
triggerOf(runtime.tree).props.onClick()
runtime.render()
await resolveEnhance({ ok: false, error: 'enhancement-failed', message: `<b>${markup}</b>` }, 502)
await flush(runtime)
assert.ok(noticeText(runtime.tree).includes('<b><img'))
assert.equal(allNodes(runtime.tree).some((node) => node.type === 'img'), false)
assert.equal(allNodes(runtime.tree).some((node) => node.type === 'b'), false)
assert.equal(allNodes(runtime.tree).some((node) => node.props?.dangerouslySetInnerHTML !== undefined), false)

// ---- request body growth: recent chat context is still bounded ----
resetState('context draft')
runtime = createRender(activity.component, activityProps({
  useChat: (selector) => selector({
    legacy: {
      nodes: Array.from({ length: 12 }, (_, index) => ({
        kind: index % 2 === 0 ? 'user' : 'assistant',
        ...(index % 2 === 0
          ? { content: [{ type: 'text', text: `Q${index} ${'q'.repeat(index === 10 ? 600 : 3)}` }] }
          : { blocks: [{ kind: 'text', text: `A${index} ${'a'.repeat(index === 11 ? 600 : 3)}` }] }),
      })),
    },
  }),
}))
triggerOf(runtime.tree).props.onClick()
runtime.render()
const historyBody = JSON.parse(fetchCalls[0].options.body)
assert.equal(historyBody.history.length, 10)
assert.equal(historyBody.history[0].text.startsWith('Q2 '), true)
assert.equal(historyBody.history[9].text.length, 500 + 3)
assert.equal(historyBody.history[9].text.endsWith('...'), true)
await resolveEnhance(success('Context result.'))
await flush(runtime)
assert.deepEqual(setDraftCalls, ['Context result.'])

// ---- page lifecycle: load both documents, edit the prompt, save ----
const pageRegistration = registrations.find((entry) => entry.options.name === 'main')
assert.ok(pageRegistration)
const pageSettings = {
  ok: true,
  systemPrompt: 'Built-in system prompt.',
  defaultSystemPrompt: 'Built-in system prompt.',
  customPrompt: false,
  model: null,
  limits: { maxTextChars: 20000, maxPromptChars: 12000 },
}
const pageCatalog = {
  ok: true,
  groups: [{ id: 'alpha', name: 'Alpha', models: [{ id: 'alpha-1', name: 'Alpha One' }] }],
  failures: [],
}
let pagePutBody = null
resetFetch()
globalThis.fetch = async (url, options = {}) => {
  fetchCalls.push({ url, options })
  const target = String(url)
  let payload
  if (target.endsWith('/settings') && (options.method ?? 'GET') === 'GET') payload = pageSettings
  else if (target.endsWith('/models')) payload = pageCatalog
  else if (target.endsWith('/settings') && options.method === 'PUT') {
    pagePutBody = JSON.parse(options.body)
    payload = { ...pageSettings, systemPrompt: pagePutBody.systemPrompt, customPrompt: true }
  } else throw new Error(`unexpected page fetch ${target}`)
  return { ok: true, status: 200, json: async () => payload }
}
const pageRuntime = createRender(pageRegistration.component, {})
await flush(pageRuntime)
let pageText = textOf(pageRuntime.tree)
assert.match(pageText, /Enhancement model/)
assert.equal(fetchCalls.length, 2, 'loading requests settings and the catalog')
let pageNodes = allNodes(pageRuntime.tree)
const textarea = pageNodes.find((node) => node.type === 'textarea')
assert.equal(textarea.props.value, 'Built-in system prompt.')
textarea.props.onChange({ target: { value: 'Save this custom prompt.' } })
pageRuntime.render()
pageNodes = allNodes(pageRuntime.tree)
const saveButton = pageNodes.find((node) => node.type === 'button' && textOf(node) === 'Save changes')
assert.equal(saveButton.props.disabled, false, 'an edited prompt enables Save changes')
saveButton.props.onClick()
await flush(pageRuntime)
assert.deepEqual(pagePutBody, { systemPrompt: 'Save this custom prompt.' }, 'Save sends only the changed prompt')
pageText = textOf(pageRuntime.tree)
assert.match(pageText, /Settings saved\./)
assert.equal(allNodes(pageRuntime.tree).find((node) => node.type === 'textarea').props.value, 'Save this custom prompt.')
assert.equal(fetchCalls.length, 3)

for (const mounted of runtimes) {
  if (!mounted.unmounted) mounted.unmount()
}

console.log('prompt-enhancer client lifecycle tests: all assertions passed')
