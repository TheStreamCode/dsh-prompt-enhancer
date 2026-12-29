import assert from 'node:assert/strict'

let captured = null
globalThis.window = { __ModuleLoader__: { load(spec) { captured = spec } } }
globalThis.document = { baseURI: 'http://127.0.0.1:38497/' }
await import('../client.js')

assert.equal(captured.id, '@thestreamcode/dsh-prompt-enhancer')

// Minimal hooks shim: only useState is override-driven; refs, callbacks and
// sync-store reads use their defaults. Unlike the real renderer, effects are
// recorded so the activity cleanup can be exercised.
let stateOverrides = null
let stateIndex = 0
let effectCallbacks = []
const calls = []

const React = {
  createElement(type, props, ...children) {
    calls.push(type)
    if (typeof type === 'function') {
      const savedOverrides = stateOverrides
      const savedIndex = stateIndex
      const savedEffects = effectCallbacks
      stateOverrides = null
      stateIndex = 0
      effectCallbacks = []
      const rendered = type({ ...(props ?? {}), children })
      stateOverrides = savedOverrides
      stateIndex = savedIndex
      effectCallbacks = savedEffects
      return rendered
    }
    return { type, props: props ?? {}, children }
  },
  useState(initial) {
    const index = stateIndex++
    if (stateOverrides !== null && index < stateOverrides.length && stateOverrides[index] !== undefined) {
      return [stateOverrides[index], () => {}]
    }
    return [typeof initial === 'function' ? initial() : initial, () => {}]
  },
  useEffect(fn) { effectCallbacks.push(fn) },
  useLayoutEffect() {},
  useRef(initial) { return { current: initial } },
  useCallback(fn) { return fn },
  useMemo(fn) { return fn() },
  useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot() },
}

const plugin = captured.factory((name) => {
  assert.equal(name, 'react')
  return React
})
assert.deepEqual(plugin.inject, ['slots'])

function modelStoreFor(snapshot) {
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
  }
}

const defaultModelSnapshot = {
  current: { provider: 'alpha', model: 'alpha-1', reasoningEffort: 'high' },
  groups: [],
  failures: [],
  status: 'ready',
}
const modelStores = new Map([
  ['session-1', modelStoreFor(defaultModelSnapshot)],
  ['session-2', modelStoreFor({ current: null, groups: [], failures: [], status: 'idle' })],
])
const directoryCalls = []
const registered = []
const slotInjections = []
const modelDirectories = {
  directoryFor(sessionId) {
    directoryCalls.push(sessionId)
    const store = modelStores.get(sessionId)
    if (!store) throw new Error(`unexpected session ${sessionId}`)
    return { store }
  },
}
const slots = {
  inject(slotName, callback) {
    slotInjections.push(slotName)
    callback()
  },
  register(options, component) {
    registered.push({ options, component })
    return () => {}
  },
}
const ctx = {
  slots,
  inject(deps, callback) {
    assert.deepEqual(deps, ['slots', 'modelDirectories'])
    callback({ slots, modelDirectories })
  },
}
plugin.apply(ctx)

assert.equal(registered.length, 3)
assert.deepEqual([...slotInjections].sort(), ['conversation.input.activity', 'main', 'sidebar.panellist'])
const sidebar = registered.find((entry) => entry.options.name === 'sidebar.panellist')
const main = registered.find((entry) => entry.options.name === 'main')
const activity = registered.find((entry) => entry.options.name === 'conversation.input.activity')
assert.ok(sidebar && main && activity)
assert.equal(sidebar.options.id, 'prompt-enhancer')
assert.equal(sidebar.options.order, 28)
assert.equal(sidebar.options.label(), 'Prompt Enhancer')
assert.equal(main.options.key, 'prompt-enhancer')
assert.equal(Object.prototype.hasOwnProperty.call(activity.options, 'id'), false)
const face = activity.options.inject('session-1')
assert.equal(face.modelStore, modelStores.get('session-1'))
assert.deepEqual(directoryCalls, ['session-1'])
assert.equal(activity.options.inject('session-2').modelStore, modelStores.get('session-2'))

// A client context that exposes the service directly but has no ctx.inject
// helper still receives all three registrations.
const fallbackRegistered = []
plugin.apply({
  slots: {
    inject(_slotName, callback) { callback() },
    register(options, component) {
      fallbackRegistered.push({ options, component })
      return () => {}
    },
  },
  modelDirectories,
})
assert.equal(fallbackRegistered.length, 3)
const fallbackActivity = fallbackRegistered.find((entry) => entry.options.name === 'conversation.input.activity')
assert.ok(fallbackActivity)
assert.equal(fallbackActivity.options.inject('session-1').modelStore, modelStores.get('session-1'))

// ---- icon component ----
let tree = sidebar.component({ size: 22, active: true })
assert.equal(tree.type, 'svg')
assert.equal(tree.props.width, 22)
assert.equal(tree.props.height, 22)
assert.equal(tree.props['aria-hidden'], true)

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

function findByText(treeNode, tag, label) {
  return allNodes(treeNode).find((node) => node.type === tag && textOf(node) === label)
}

function render(component, props, overrides = null) {
  stateOverrides = overrides
  stateIndex = 0
  effectCallbacks = []
  const rendered = component(props)
  stateOverrides = null
  stateIndex = 0
  const effects = effectCallbacks.slice()
  effectCallbacks = []
  return { tree: rendered, effects }
}

// ---- sidebar page: initial loading and load error ----
tree = render(main.component, {}, null).tree
assert.equal(tree.type, 'section')
assert.equal(tree.props['aria-label'], 'Prompt Enhancer')
let pageText = textOf(tree)
assert.match(pageText, /Prompt Enhancer/)
assert.match(pageText, /Loading settings/)
assert.match(pageText, /Follows the chat model by default; a pinned model always wins; editable system prompt applies to all sessions; changes apply to next enhancement\./)
assert.equal(pageText.includes('Save changes'), false)

const loadErrorOverrides = [false, 'The Prompt Enhancer service is unavailable.', null, null, '', 'none', '', null]
tree = render(main.component, {}, loadErrorOverrides).tree
pageText = textOf(tree)
assert.match(pageText, /The Prompt Enhancer service is unavailable\./)
assert.match(pageText, /Retry/)
assert.equal(allNodes(tree).some((node) => node.props?.role === 'alert' && textOf(node).includes('unavailable')), true)
assert.equal(pageText.includes('Save changes'), false)

// ---- sidebar page: loaded defaults ----
const DEFAULT_TEXT = [
  'You are a prompt editor. Rewrite the draft into a clear, specific, actionable prompt.',
  'Preserve language, facts, constraints, names, code, URLs and numbers.',
].join('\n')
const baseSettings = {
  ok: true,
  systemPrompt: DEFAULT_TEXT,
  defaultSystemPrompt: DEFAULT_TEXT,
  customPrompt: false,
  model: null,
  limits: { maxTextChars: 20000, maxPromptChars: 12000 },
}
const baseCatalog = {
  ok: true,
  groups: [
    { id: 'alpha', name: 'Alpha', models: [{ id: 'alpha-1', name: 'Alpha One', description: 'First alpha model' }, { id: 'alpha-2', name: 'Alpha Two' }] },
    { id: 'beta', name: 'Beta', models: [{ id: 'beta-1', name: 'Beta One' }] },
    { id: 'empty', name: 'Empty', models: [] },
  ],
  failures: [],
}
function pageState(values = {}) {
  return [
    values.loading ?? true,
    values.loadError ?? '',
    values.settings ?? null,
    values.catalog ?? null,
    values.promptText ?? '',
    values.modelChoice ?? 'none',
    values.busy ?? '',
    values.status ?? null,
  ]
}

tree = render(main.component, {}, pageState({
  loading: false,
  settings: baseSettings,
  catalog: baseCatalog,
  promptText: DEFAULT_TEXT,
})).tree
pageText = textOf(tree)
assert.match(pageText, /Enhancement model/)
assert.match(pageText, /Use the model selected in chat \(default\)/)
assert.match(pageText, /Alpha One/)
assert.match(pageText, /Beta One/)
assert.match(pageText, /System prompt/)
const textarea = allNodes(tree).find((node) => node.type === 'textarea')
assert.equal(textarea.props.value, DEFAULT_TEXT, 'the textarea is prefilled with the effective prompt')
assert.equal(textarea.props.maxLength, 12000)
assert.match(pageText, new RegExp(`${DEFAULT_TEXT.length} / 12000`))
assert.match(pageText, /Default/)
assert.equal(pageText.includes('Custom'), false)
const nodes = allNodes(tree)
assert.equal(textarea.props.id, 'dpe-system-prompt')
assert.equal(textarea.props.name, 'dpe-system-prompt')
assert.equal(textarea.props.autoComplete, 'off', 'browser autofill cannot overwrite the system prompt')
assert.equal(textarea.props['aria-describedby'], 'dpe-prompt-hint dpe-prompt-counter')
assert.equal(nodes.some((node) => node.type === 'label' && node.props?.htmlFor === 'dpe-system-prompt'), true, 'the field has a label')
const promptHint = nodes.find((node) => node.props?.id === 'dpe-prompt-hint')
const promptCounter = nodes.find((node) => node.props?.id === 'dpe-prompt-counter')
assert.ok(promptHint, 'the described-by hint exists')
assert.ok(promptCounter, 'the described-by character counter exists')
assert.equal(promptCounter.props['aria-label'], `${DEFAULT_TEXT.length} of 12000 characters used`)
assert.equal(textOf(promptCounter), `${DEFAULT_TEXT.length} / 12000`)
const optgroups = nodes.filter((node) => node.type === 'optgroup')
assert.deepEqual(optgroups.map((node) => node.props.label), ['Alpha', 'Beta'], 'empty provider groups are not rendered as empty optgroups')
const select = nodes.find((node) => node.type === 'select')
assert.equal(select.props.id, 'dpe-model-select')
assert.equal(select.props.value, 'none')
const optionNodes = nodes.filter((node) => node.type === 'option')
assert.equal(optionNodes[0].props.value, 'none')
assert.equal(textOf(optionNodes[0]), 'Use the model selected in chat (default)')
assert.equal(optionNodes.some((node) => node.props.value === JSON.stringify(['alpha', 'alpha-1'])), true)
assert.equal(optionNodes.some((node) => textOf(node) === 'Alpha One'), true)
assert.equal(optionNodes.length, 1 + 3)
const defaultSave = findByText(tree, 'button', 'Save changes')
const defaultRestore = findByText(tree, 'button', 'Restore default')
assert.equal(defaultSave.props.disabled, true, 'unchanged settings cannot be saved')
assert.equal(defaultRestore.props.disabled, true, 'the built-in default cannot be restored again')
assert.equal(nodes.some((node) => node.props?.role === 'status' && textOf(node) === ''), true, 'a persistent status live region exists')
assert.equal(nodes.some((node) => node.props?.role === 'alert' && textOf(node) === ''), true, 'a persistent alert live region exists')

// ---- custom prompt badge and enabled restore ----
const customSettings = { ...baseSettings, systemPrompt: 'Rewrite every draft in one short paragraph.', customPrompt: true }
tree = render(main.component, {}, pageState({
  loading: false,
  settings: customSettings,
  catalog: baseCatalog,
  promptText: customSettings.systemPrompt,
})).tree
pageText = textOf(tree)
assert.match(pageText, /Custom/)
assert.equal(allNodes(tree).find((node) => node.type === 'textarea').props.value, 'Rewrite every draft in one short paragraph.')
assert.equal(findByText(tree, 'button', 'Restore default').props.disabled, false)
assert.equal(findByText(tree, 'button', 'Save changes').props.disabled, true)
assert.equal(allNodes(tree).some((node) => /dpe-badge-custom/.test(node.props?.className ?? '')), true)

// ---- unsaved prompt edit enables save; invalid prompt disables it ----
tree = render(main.component, {}, pageState({
  loading: false,
  settings: baseSettings,
  catalog: baseCatalog,
  promptText: 'My own rewriting instructions for every draft.',
})).tree
assert.equal(findByText(tree, 'button', 'Save changes').props.disabled, false)
assert.equal(textOf(tree).includes('Default'), true, 'the badge follows the saved state until Save')

tree = render(main.component, {}, pageState({
  loading: false,
  settings: baseSettings,
  catalog: baseCatalog,
  promptText: '   ',
})).tree
pageText = textOf(tree)
assert.equal(findByText(tree, 'button', 'Save changes').props.disabled, true)
assert.match(pageText, /The system prompt cannot be empty\. Use Restore default to go back to the built-in prompt\./)
assert.equal(allNodes(tree).some((node) => node.props?.role === 'alert' && textOf(node).includes('cannot be empty')), true)

// ---- saved pinned model, stale pin warning and reset action ----
tree = render(main.component, {}, pageState({
  loading: false,
  settings: { ...baseSettings, model: { provider: 'alpha', model: 'alpha-2' } },
  catalog: baseCatalog,
  promptText: DEFAULT_TEXT,
  modelChoice: JSON.stringify(['alpha', 'alpha-2']),
})).tree
assert.equal(allNodes(tree).find((node) => node.type === 'select').props.value, JSON.stringify(['alpha', 'alpha-2']))
assert.equal(textOf(tree).includes('no longer available'), false)
assert.equal(textOf(tree).includes('Reset to chat model'), false)

tree = render(main.component, {}, pageState({
  loading: false,
  settings: { ...baseSettings, model: { provider: 'gone', model: 'old-model' } },
  catalog: baseCatalog,
  promptText: DEFAULT_TEXT,
  modelChoice: JSON.stringify(['gone', 'old-model']),
})).tree
pageText = textOf(tree)
assert.match(pageText, /no longer available in the model list/)
assert.match(pageText, /old-model/)
const resetModelButton = findByText(tree, 'button', 'Reset to chat model')
assert.ok(resetModelButton)
assert.equal(resetModelButton.props.disabled, false)
const staleOption = allNodes(tree).find((node) => node.type === 'option' && node.props.value === JSON.stringify(['gone', 'old-model']))
assert.ok(staleOption)
assert.equal(staleOption.props.disabled, true)
assert.match(textOf(staleOption), /unavailable/)
assert.equal(allNodes(tree).some((node) => node.props?.role === 'alert' && textOf(node).includes('no longer available')), true)

// ---- provider failures and empty catalog ----
tree = render(main.component, {}, pageState({
  loading: false,
  settings: baseSettings,
  catalog: { ok: true, groups: [baseCatalog.groups[0]], failures: [{ provider: 'beta', name: 'Beta', message: 'Could not load models from this provider.' }] },
  promptText: DEFAULT_TEXT,
})).tree
pageText = textOf(tree)
assert.match(pageText, /Some providers did not report their models\./)
assert.match(pageText, /Beta: Could not load models from this provider\./)
assert.equal(findByText(tree, 'button', 'Retry').props.disabled, false)

tree = render(main.component, {}, pageState({
  loading: false,
  settings: baseSettings,
  catalog: { ok: true, groups: [], failures: [] },
  promptText: DEFAULT_TEXT,
})).tree
pageText = textOf(tree)
assert.match(pageText, /No models are listed by DSH right now\./)
assert.equal(allNodes(tree).filter((node) => node.type === 'option').length, 1)

// ---- saving, success and error status regions ----
tree = render(main.component, {}, pageState({
  loading: false,
  settings: baseSettings,
  catalog: baseCatalog,
  promptText: 'Unsaved custom prompt.',
  busy: 'save',
  status: { tone: 'info', text: 'Saving changes\u2026' },
})).tree
pageText = textOf(tree)
assert.equal(findByText(tree, 'button', 'Saving\u2026').props.disabled, true)
assert.equal(allNodes(tree).some((node) => node.props?.role === 'status' && textOf(node) === 'Saving changes\u2026'), true)
assert.equal(allNodes(tree).some((node) => node.props?.['aria-busy'] === 'true'), true)

tree = render(main.component, {}, pageState({
  loading: false,
  settings: baseSettings,
  catalog: baseCatalog,
  promptText: DEFAULT_TEXT,
  status: { tone: 'success', text: 'Settings saved.' },
})).tree
assert.equal(allNodes(tree).some((node) => node.props?.role === 'status' && textOf(node) === 'Settings saved.'), true)

tree = render(main.component, {}, pageState({
  loading: false,
  settings: baseSettings,
  catalog: baseCatalog,
  promptText: DEFAULT_TEXT,
  status: { tone: 'error', text: 'The settings could not be saved. Try again.' },
})).tree
assert.equal(allNodes(tree).some((node) => node.props?.role === 'alert' && textOf(node) === 'The settings could not be saved. Try again.'), true)

// ---- page actions send only the changed fields via PUT ----
const pageOriginalFetch = globalThis.fetch
const pageFetchCalls = []
globalThis.fetch = (url, options) => {
  pageFetchCalls.push({ url, options })
  return new Promise(() => {})
}

const savedPayload = {
  ok: true,
  systemPrompt: 'My new prompt',
  defaultSystemPrompt: DEFAULT_TEXT,
  customPrompt: true,
  model: { provider: 'alpha', model: 'alpha-1' },
  limits: { maxTextChars: 20000, maxPromptChars: 12000 },
}
let actionTree = render(main.component, {}, pageState({
  loading: false,
  settings: baseSettings,
  catalog: baseCatalog,
  promptText: 'My new prompt',
  modelChoice: JSON.stringify(['alpha', 'alpha-1']),
})).tree
const saveButton = findByText(actionTree, 'button', 'Save changes')
assert.equal(saveButton.props.disabled, false)
saveButton.props.onClick()
await Promise.resolve()
assert.equal(pageFetchCalls.length, 1)
assert.match(String(pageFetchCalls[0].url), /\/api\/dsh-prompt-enhancer\/settings$/)
assert.equal(pageFetchCalls[0].options.method, 'PUT')
assert.deepEqual(JSON.parse(pageFetchCalls[0].options.body), {
  systemPrompt: 'My new prompt',
  model: { provider: 'alpha', model: 'alpha-1' },
})

pageFetchCalls.length = 0
globalThis.fetch = (url, options) => {
  pageFetchCalls.push({ url, options })
  return Promise.resolve({
    ok: true,
    status: 200,
    json: async () => ({
      ...baseSettings,
      systemPrompt: DEFAULT_TEXT,
      model: { provider: 'alpha', model: 'alpha-2' },
    }),
  })
}
actionTree = render(main.component, {}, pageState({
  loading: false,
  settings: { ...baseSettings, systemPrompt: 'Custom prompt.', customPrompt: true, model: { provider: 'alpha', model: 'alpha-2' } },
  catalog: baseCatalog,
  promptText: 'Custom prompt.',
  modelChoice: JSON.stringify(['alpha', 'alpha-2']),
})).tree
const restoreButton = findByText(actionTree, 'button', 'Restore default')
assert.equal(restoreButton.props.disabled, false)
restoreButton.props.onClick()
await new Promise((resolve) => setImmediate(resolve))
assert.equal(pageFetchCalls.length, 1)
assert.equal(pageFetchCalls[0].options.method, 'PUT')
assert.deepEqual(JSON.parse(pageFetchCalls[0].options.body), { systemPrompt: null }, 'Restore default never sends a model change')

pageFetchCalls.length = 0
globalThis.fetch = (url, options) => {
  pageFetchCalls.push({ url, options })
  return Promise.resolve({
    ok: true,
    status: 200,
    json: async () => ({ ...baseSettings, model: null }),
  })
}
actionTree = render(main.component, {}, pageState({
  loading: false,
  settings: { ...baseSettings, model: { provider: 'gone', model: 'old-model' } },
  catalog: baseCatalog,
  promptText: DEFAULT_TEXT,
  modelChoice: JSON.stringify(['gone', 'old-model']),
})).tree
findByText(actionTree, 'button', 'Reset to chat model').props.onClick()
await new Promise((resolve) => setImmediate(resolve))
assert.equal(pageFetchCalls.length, 1)
assert.deepEqual(JSON.parse(pageFetchCalls[0].options.body), { model: null }, 'Reset to chat model never sends a prompt change')

globalThis.fetch = pageOriginalFetch

// ---- composer activity ----
const PortalComponent = (props) => React.createElement('div', { className: 'test-portal' }, props.children)
const modelStore = modelStores.get('session-1')
const activeCalls = []
const setDraftCalls = []
const inputState = { draft: 'hello world', draftRev: 3, phase: 'plain', occurrences: [], attachmentIds: ['att-1'] }
const actions = { setDraft: (text) => { setDraftCalls.push(text) } }
function activityProps(overrides = {}) {
  return {
    locked: false,
    onActiveChange: (active) => { activeCalls.push(active) },
    sessionId: 'session-1',
    useInput: (selector) => selector(inputState),
    inputActions: actions,
    modelStore,
    useDocumentPortal: () => PortalComponent,
    ...overrides,
  }
}
function triggerOf(activityTree) {
  return allNodes(activityTree).find((node) => node.type === 'button' && node.props['aria-label'] === 'Enhance prompt with AI')
}

let activityTree = render(activity.component, activityProps()).tree
let trigger = triggerOf(activityTree)
assert.ok(trigger)
assert.equal(trigger.props.disabled, false)
assert.equal(trigger.props.title, 'Enhance prompt with AI')
assert.equal(allNodes(activityTree).some((node) => node.type === 'style'), true)
assert.equal(textOf(trigger).includes('Enhance'), false, 'the old label is not rendered as body text')

inputState.draft = '   '
activityTree = render(activity.component, activityProps()).tree
assert.equal(triggerOf(activityTree).props.disabled, true)
assert.equal(triggerOf(activityTree).props.title, 'Type a draft to enhance.')
const blankReasonId = triggerOf(activityTree).props['aria-describedby']
assert.equal(typeof blankReasonId, 'string')
assert.equal(allNodes(activityTree).some((node) => node.props?.id === blankReasonId
  && node.props?.className === 'dpe-sr' && textOf(node) === 'Type a draft to enhance.'), true)
inputState.draft = 'plain draft'
inputState.phase = 'sending'
assert.equal(triggerOf(render(activity.component, activityProps()).tree).props.disabled, true)
assert.equal(triggerOf(render(activity.component, activityProps()).tree).props.title, 'Wait for the current message to finish before enhancing.')
inputState.phase = 'plain'
inputState.occurrences = [{ start: 0, end: 4, id: 'ref-1' }]
assert.equal(triggerOf(render(activity.component, activityProps()).tree).props.disabled, true)
assert.equal(triggerOf(render(activity.component, activityProps()).tree).props.title, 'Remove reference chips from the draft to enhance it.')
inputState.occurrences = []
const lockedTree = render(activity.component, activityProps({ locked: true })).tree
assert.equal(triggerOf(lockedTree).props.disabled, true)
assert.equal(triggerOf(lockedTree).props.title, 'The prompt is locked.')
assert.equal(textOf(lockedTree).includes('The prompt is locked.'), true)

// pending override: spinner, status text and a Stop button replace the trigger
activityTree = render(activity.component, activityProps(), [true]).tree
assert.equal(triggerOf(activityTree), undefined)
assert.equal(textOf(activityTree).includes('Enhancing prompt\u2026'), true)
const stopButton = allNodes(activityTree).find((node) => node.type === 'button' && node.props['aria-label'] === 'Stop enhancing prompt')
assert.ok(stopButton)
assert.equal(stopButton.props.className, 'dpe-stop')
assert.equal(allNodes(activityTree).some((node) => node.props?.role === 'status' && textOf(node).includes('Enhancing prompt')), true)
assert.equal(allNodes(activityTree).some((node) => node.props?.['aria-busy'] === true), true)

// error and info notices render through the document portal
activityTree = render(activity.component, activityProps(), [false, { id: 1, tone: 'error', text: 'The selected model is not available.' }]).tree
let portal = allNodes(activityTree).find((node) => node.type === 'div' && node.props?.className === 'test-portal')
assert.ok(portal, 'the notice uses useDocumentPortal')
assert.equal(allNodes(activityTree).some((node) => node.props?.role === 'alert' && node.props?.['aria-live'] === 'assertive' && textOf(node).includes('The selected model is not available.')), true)
assert.equal(findByText(activityTree, 'button', 'Dismiss').props['aria-label'], 'Dismiss message')
assert.equal(textOf(activityTree).includes('Enhance prompt with AI'), false, 'aria-label is not body text')
activityTree = render(activity.component, activityProps(), [undefined, { id: 2, tone: 'info', text: 'Prompt enhanced.' }]).tree
assert.equal(allNodes(activityTree).some((node) => node.props?.role === 'status' && textOf(node).includes('Prompt enhanced.')), true)

// ---- trigger click: POST body, onActiveChange lifecycle and setDraft ----
const originalFetch = globalThis.fetch
const fetchCalls = []
let resolveFetch
globalThis.fetch = (url, options) => {
  fetchCalls.push({ url, options })
  return new Promise((resolve) => { resolveFetch = resolve })
}
activeCalls.length = 0
setDraftCalls.length = 0
inputState.draft = 'hello world'
inputState.draftRev = 7
activityTree = render(activity.component, activityProps()).tree
trigger = triggerOf(activityTree)
trigger.props.onClick()
await Promise.resolve()
assert.equal(fetchCalls.length, 1)
assert.match(String(fetchCalls[0].url), /\/api\/dsh-prompt-enhancer\/enhance$/)
assert.equal(fetchCalls[0].options.method, 'POST')
assert.equal(fetchCalls[0].options.headers['Content-Type'], 'application/json')
assert.deepEqual(JSON.parse(fetchCalls[0].options.body), {
  text: 'hello world',
  chatSelection: { provider: 'alpha', model: 'alpha-1', reasoningEffort: 'high' },
})
assert.deepEqual(activeCalls, [true], 'pending starts the expanded activity')
resolveFetch({
  ok: true,
  status: 200,
  json: async () => ({ ok: true, enhancedText: '  Better prompt.  ', model: { provider: 'alpha', model: 'alpha-1', name: 'Alpha One' } }),
})
await new Promise((resolve) => setImmediate(resolve))
assert.deepEqual(setDraftCalls, ['Better prompt.'], 'the enhanced text is trimmed and written to the draft')
assert.deepEqual(activeCalls, [true, false], 'settling releases the expanded activity')
assert.equal(inputState.attachmentIds.length, 1, 'the draft action never removes attachments')

// ---- recent chat context: last 10 finalized text messages, trimmed to 500 chars ----
const longContextTail = 'CTX_LONG_' + 'C'.repeat(600)
const chatNodes = [
  { kind: 'context', content: [{ type: 'text', text: 'IGNORED_CONTEXT' }] },
  { kind: 'assistant', blocks: [{ kind: 'reasoning', text: 'IGNORED_REASONING_ONLY' }] },
  ...Array.from({ length: 12 }, (_, index) => {
    const label = `CTX_${String(index + 1).padStart(2, '0')}`
    if (index % 2 === 0) {
      return {
        kind: index === 6 ? 'steering' : 'user',
        content: [{ type: 'text', text: index === 11 ? `  ${label} ${longContextTail}  ` : `  ${label} question  ` }],
      }
    }
    return {
      kind: 'assistant',
      blocks: [
        { kind: 'reasoning', text: 'IGNORED_REASONING' },
        { kind: 'text', text: index === 11 ? `${label} ${longContextTail}` : `${label} answer` },
        { kind: 'tool-call', callId: 'call-1', name: 'ignored-tool', argsRaw: '{}' },
      ],
    }
  }),
]
const contextFetchCalls = []
globalThis.fetch = async (url, options) => {
  contextFetchCalls.push({ url, options })
  return {
    ok: true,
    status: 200,
    json: async () => ({ ok: true, enhancedText: 'Context-aware prompt.', model: { provider: 'alpha', model: 'alpha-1', name: 'Alpha One' } }),
  }
}
setDraftCalls.length = 0
inputState.draft = 'context draft'
inputState.draftRev = 8
activityTree = render(activity.component, activityProps({
  useChat: (selector) => selector({ legacy: { nodes: chatNodes } }),
})).tree
triggerOf(activityTree).props.onClick()
await new Promise((resolve) => setImmediate(resolve))
assert.equal(contextFetchCalls.length, 1)
const contextBody = JSON.parse(contextFetchCalls[0].options.body)
assert.equal(contextBody.text, 'context draft')
assert.deepEqual(contextBody.chatSelection, { provider: 'alpha', model: 'alpha-1', reasoningEffort: 'high' })
assert.equal(contextBody.history.length, 10, 'the oldest two messages are excluded')
assert.deepEqual(contextBody.history.map((entry) => entry.role), ['user', 'assistant', 'user', 'assistant', 'user', 'assistant', 'user', 'assistant', 'user', 'assistant'])
assert.equal(contextBody.history[0].text, 'CTX_03 question')
assert.equal(contextBody.history[4].text, 'CTX_07 question', 'a steering message counts as a user message')
assert.equal(contextBody.history[9].text.startsWith('CTX_12 CTX_LONG_'), true)
assert.equal(contextBody.history[9].text.endsWith('...'), true)
assert.equal(contextBody.history[9].text.length, 500 + 3)
assert.equal(JSON.stringify(contextBody.history).includes('IGNORED_'), false, 'reasoning, tool calls, context and commands are omitted')
assert.equal(JSON.stringify(contextBody.history).includes('CTX_01'), false)
assert.deepEqual(setDraftCalls, ['Context-aware prompt.'])
assert.equal(inputState.attachmentIds.length, 1)

// ---- a surrogate pair at the 500-character boundary is dropped whole ----
const surrogateFetchCalls = []
globalThis.fetch = async (url, options) => {
  surrogateFetchCalls.push({ url, options })
  return {
    ok: true,
    status: 200,
    json: async () => ({ ok: true, enhancedText: 'Emoji-safe prompt.', model: { provider: 'alpha', model: 'alpha-1', name: 'Alpha One' } }),
  }
}
setDraftCalls.length = 0
inputState.draft = 'emoji boundary draft'
inputState.draftRev = 9
activityTree = render(activity.component, activityProps({
  useChat: (selector) => selector({ legacy: { nodes: [
    { kind: 'user', content: [{ type: 'text', text: `${'E'.repeat(499)}\u{1F600}tail` }] },
  ] } }),
})).tree
triggerOf(activityTree).props.onClick()
await new Promise((resolve) => setImmediate(resolve))
assert.equal(surrogateFetchCalls.length, 1)
const surrogateHistory = JSON.parse(surrogateFetchCalls[0].options.body).history
assert.deepEqual(surrogateHistory, [{ role: 'user', text: `${'E'.repeat(499)}...` }])
assert.equal(/[\uD800-\uDFFF]/.test(surrogateHistory[0].text), false, 'no lone surrogate is sent')
assert.deepEqual(setDraftCalls, ['Emoji-safe prompt.'])

// ---- DSH 0.4 ChatSnapshot: ordered keys, keyed node store, assistant-step rows ----
const modernFetchCalls = []
globalThis.fetch = async (url, options) => {
  modernFetchCalls.push({ url, options })
  return {
    ok: true,
    status: 200,
    json: async () => ({ ok: true, enhancedText: 'Modern prompt.', model: { provider: 'alpha', model: 'alpha-1', name: 'Alpha One' } }),
  }
}
setDraftCalls.length = 0
inputState.draft = 'modern draft'
inputState.draftRev = 10
const modernNodes = new Map([
  ['k-tail', { key: 'k-tail', kind: 'turn-tail', data: {} }],
  ['k-u1', { key: 'k-u1', kind: 'user', data: { kind: 'user', content: [{ type: 'text', text: 'MODERN_ question one ' }] } }],
  ['k-a1', {
    key: 'k-a1',
    kind: 'assistant-step',
    data: {
      status: 'settled',
      blocks: [
        { kind: 'reasoning', text: 'IGNORED_MODERN_REASONING' },
        { kind: 'text', text: 'MODERN_ answer one' },
        { kind: 'tool-call', callId: 'call-1', name: 'ignored-tool', argsRaw: '{}' },
      ],
    },
  }],
  ['k-s1', { key: 'k-s1', kind: 'steering', data: { kind: 'steering', content: [{ type: 'image' }, { type: 'text', text: 'MODERN_ steering two' }] } }],
  ['k-running', { key: 'k-running', kind: 'assistant-step', data: { status: 'running', blocks: [{ kind: 'text', text: 'IGNORED_RUNNING' }] } }],
  ['k-interrupted', { key: 'k-interrupted', kind: 'assistant-step', data: { status: 'interrupted', blocks: [{ kind: 'text', text: 'MODERN_ interrupted three' }] } }],
  ['k-hidden', { key: 'k-hidden', kind: 'assistant-step', visibility: 'hidden', data: { status: 'settled', blocks: [{ kind: 'text', text: 'IGNORED_HIDDEN' }] } }],
])
const modernSnapshot = {
  order: ['k-tail', 'k-u1', 'k-a1', 'k-s1', 'k-running', 'k-interrupted'],
  nodes: { get: (key) => modernNodes.get(key), values: () => [...modernNodes.values()] },
  locations: {},
  navigation: {},
  timeline: {},
}
activityTree = render(activity.component, activityProps({
  useChat: (selector) => selector(modernSnapshot),
})).tree
triggerOf(activityTree).props.onClick()
await new Promise((resolve) => setImmediate(resolve))
assert.equal(modernFetchCalls.length, 1)
const modernBody = JSON.parse(modernFetchCalls[0].options.body)
assert.equal(modernBody.text, 'modern draft')
assert.deepEqual(modernBody.history, [
  { role: 'user', text: 'MODERN_ question one' },
  { role: 'assistant', text: 'MODERN_ answer one' },
  { role: 'user', text: 'MODERN_ steering two' },
  { role: 'assistant', text: 'MODERN_ interrupted three' },
], 'DSH 0.4 user, steering and finalized assistant-step rows are read from node.data')
assert.equal(JSON.stringify(modernBody.history).includes('IGNORED_'), false, 'running, hidden, reasoning, tool and non-message rows are omitted')
assert.deepEqual(setDraftCalls, ['Modern prompt.'])

// ---- a reply that settles after render but before click is read live ----
const liveNodes = new Map([
  ['k-u', { key: 'k-u', kind: 'user', data: { content: [{ type: 'text', text: 'LIVE_ question' }] } }],
  ['k-a', { key: 'k-a', kind: 'assistant-step', data: { status: 'running', blocks: [{ kind: 'text', text: 'LIVE_ partial' }] } }],
])
const liveSnapshot = { order: ['k-u', 'k-a'], nodes: { get: (key) => liveNodes.get(key) } }
activityTree = render(activity.component, activityProps({
  useChat: (selector) => selector(liveSnapshot),
})).tree
liveNodes.set('k-a', { key: 'k-a', kind: 'assistant-step', data: { status: 'settled', blocks: [{ kind: 'text', text: 'LIVE_ final answer' }] } })
triggerOf(activityTree).props.onClick()
await new Promise((resolve) => setImmediate(resolve))
assert.deepEqual(JSON.parse(modernFetchCalls.at(-1).options.body).history, [
  { role: 'user', text: 'LIVE_ question' },
  { role: 'assistant', text: 'LIVE_ final answer' },
], 'the keyed store is read at click time, not frozen at render time')

// ---- snapshots without an order fall back to the store values, skipping hidden rows ----
const valuesSnapshot = {
  nodes: {
    get: () => undefined,
    values: () => [
      { kind: 'assistant-step', visibility: 'hidden', data: { status: 'settled', blocks: [{ kind: 'text', text: 'IGNORED_HIDDEN_VALUE' }] } },
      { kind: 'user', data: { content: [{ type: 'text', text: 'VALUES_ question' }] } },
      { kind: 'assistant-step', data: { status: 'settled', blocks: [{ kind: 'text', text: 'VALUES_ answer' }] } },
    ],
  },
}
activityTree = render(activity.component, activityProps({
  useChat: (selector) => selector(valuesSnapshot),
})).tree
triggerOf(activityTree).props.onClick()
await new Promise((resolve) => setImmediate(resolve))
assert.deepEqual(JSON.parse(modernFetchCalls.at(-1).options.body).history, [
  { role: 'user', text: 'VALUES_ question' },
  { role: 'assistant', text: 'VALUES_ answer' },
])

// ---- stale draft: result is discarded without calling setDraft ----
setDraftCalls.length = 0
activeCalls.length = 0
inputState.draft = 'original draft'
inputState.draftRev = 11
globalThis.fetch = (url, options) => {
  fetchCalls.push({ url, options })
  return new Promise((resolve) => { resolveFetch = resolve })
}
activityTree = render(activity.component, activityProps()).tree
triggerOf(activityTree).props.onClick()
await Promise.resolve()
inputState.draft = 'edited while enhancing'
inputState.draftRev = 12
resolveFetch({
  ok: true,
  status: 200,
  json: async () => ({ ok: true, enhancedText: 'Discarded result.', model: { provider: 'alpha', model: 'alpha-1', name: 'Alpha One' } }),
})
await new Promise((resolve) => setImmediate(resolve))
assert.deepEqual(setDraftCalls, [], 'a changed draft is never overwritten')
assert.deepEqual(activeCalls, [true, false])

// ---- request failure: draft is untouched and the activity is released ----
setDraftCalls.length = 0
activeCalls.length = 0
inputState.draft = 'failure draft'
inputState.draftRev = 15
globalThis.fetch = async () => ({
  ok: false,
  status: 409,
  json: async () => ({ ok: false, error: 'model-unavailable', message: 'The selected model is not available.' }),
})
activityTree = render(activity.component, activityProps()).tree
triggerOf(activityTree).props.onClick()
await new Promise((resolve) => setImmediate(resolve))
assert.deepEqual(setDraftCalls, [])
assert.deepEqual(activeCalls, [true, false])

// ---- unmount cleanup always releases the activity ----
activeCalls.length = 0
const mounted = render(activity.component, activityProps())
const cleanups = []
for (const effect of mounted.effects) {
  const cleanup = effect()
  if (typeof cleanup === 'function') cleanups.push(cleanup)
}
assert.equal(cleanups.length >= 1, true)
for (const cleanup of cleanups) cleanup()
assert.equal(activeCalls.includes(false), true, 'unmount calls onActiveChange(false)')

globalThis.fetch = originalFetch

console.log('prompt-enhancer client smoke test: all assertions passed')
