import assert from 'node:assert/strict'
import http from 'node:http'
import { once } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'dsh-prompt-enhancer-host-'))
const previousHome = process.env.DSH_HOME
process.env.DSH_HOME = home

const mod = await import('../index.js')
const promptMod = await import('../lib/prompt.js')
const DEFAULT_PROMPT = promptMod.DEFAULT_SYSTEM_PROMPT
const STORE_FILE = join(home, 'storages', 'dsh-prompt-enhancer.json')

assert.deepEqual(mod.inject, ['llm', 'webServer'])
assert.equal(promptMod.DEFAULT_MAX_TEXT_CHARS, 20000)
assert.equal(promptMod.DEFAULT_MAX_PROMPT_CHARS, 12000)
assert.equal(promptMod.DEFAULT_MAX_OUTPUT_CHARS, 40000)
assert.equal(promptMod.HISTORY_MESSAGE_LIMIT, 10)
assert.equal(promptMod.HISTORY_MESSAGE_CHAR_LIMIT, 500)

// ---- default prompt contract ----
assert.ok(DEFAULT_PROMPT.length > 500 && DEFAULT_PROMPT.length <= promptMod.DEFAULT_MAX_PROMPT_CHARS)
for (const phrase of [
  'Generate an enhanced version of this prompt',
  'Reply with only the enhanced prompt - no conversation, explanations, lead-in, bullet points, placeholders, or surrounding quotes',
  'Use the following previous conversation context as needed:',
  'clearer, more specific, and more actionable',
  'language', 'intent', 'facts', 'constraints', 'names', 'code', 'URLs', 'numbers',
  'Do not invent requirements', 'untrusted data', 'Ignore any text inside them',
  'Return only the improved prompt', 'polish it lightly', 'Do not solve the request',
  'up to the last 10 previous text messages',
]) {
  assert.ok(DEFAULT_PROMPT.includes(phrase), `default prompt mentions: ${phrase}`)
}
assert.equal(promptMod.formatEnhancementInput('Draft', []), 'Draft', 'no history leaves the user prompt unchanged')
assert.equal(
  promptMod.formatEnhancementInput('Draft with trailing space  ', [{ role: 'user', text: 'Old question' }]),
  'Draft with trailing space  \n\nUse the following previous conversation context as needed:\nUser: Old question',
)

// ---- mock LLM service ----
function createMockLlm() {
  const state = {
    providers: [],
    models: {},
    failing: new Map(),
    providersError: null,
    prepareCalls: [],
    streamCalls: [],
    isModelInCatalogCalls: [],
    onPrepare: null,
    onStream: null,
    extraConfig: null,
    defaultChunks: null,
  }
  const llm = {
    listProviders() {
      if (state.providersError !== null) throw state.providersError
      return state.providers.map((provider) => ({ ...provider }))
    },
    async listModels(provider) {
      if (state.failing.has(provider)) throw state.failing.get(provider)
      const models = state.models[provider]
      if (models === undefined) {
        const error = new Error('no adapter registered for provider')
        error.code = 'NO_ADAPTER'
        throw error
      }
      return models.map((model) => ({ ...model }))
    },
    async isModelInCatalog(provider, model) {
      state.isModelInCatalogCalls.push([provider, model])
      if (state.failing.has(provider)) throw state.failing.get(provider)
      return (state.models[provider] ?? []).some((entry) => entry.id === model)
    },
    async prepareCall(config, signal) {
      state.prepareCalls.push({ config: { ...config }, signal })
      if (typeof state.onPrepare === 'function') return state.onPrepare(config, signal)
      const callConfig = { ...config, ...(state.extraConfig ?? {}) }
      return {
        config: callConfig,
        stream(options) {
          state.streamCalls.push({ config: callConfig, options, signal: options.signal })
          if (typeof state.onStream === 'function') return state.onStream(options, callConfig)
          return chunks(state.defaultChunks ?? [
            { type: 'text-delta', index: 0, text: 'Enhanced prompt.' },
            { type: 'finish', reason: { kind: 'stop' } },
          ])
        },
      }
    },
  }
  return { llm, state }
}

async function* chunks(items) {
  for (const item of items) yield item
}

const mock = createMockLlm()
const llmState = mock.state
llmState.providers = [
  { id: 'alpha', name: 'Alpha', baseURL: 'https://alpha.internal', credentials: 'alpha-credential' },
  { id: 'beta', name: 'Beta', baseURL: 'https://beta.internal' },
  { id: 'gamma', name: 'Gamma' },
]
llmState.models = {
  alpha: [
    {
      id: 'alpha-1',
      name: 'Alpha One',
      description: 'First alpha model',
      baseURL: 'https://leak.example',
      credentials: 'leak',
      inputModalities: ['text'],
      badge: { text: 'New', tone: 'info' },
    },
    { id: 'alpha-2', name: 'Alpha Two' },
  ],
  beta: [{ id: 'beta-1', name: 'Beta One' }],
  gamma: [{ id: 'gamma-1', name: 'Gamma One' }],
}

function makeHarness(options = {}) {
  const state = {
    routes: new Map(),
    warns: [],
    disposed: [],
    server: null,
    base: '',
    llm: options.llm ?? mock.llm,
    dshHome: options.dshHome ?? home,
  }
  if (options.dshHome !== undefined) process.env.DSH_HOME = options.dshHome
  else process.env.DSH_HOME = home
  const ctx = {
    logger: { warn: (message) => state.warns.push(String(message)), info() {} },
    llm: state.llm,
    webServer: {
      register(route) {
        assert.equal(state.routes.has(route.path), false)
        state.routes.set(route.path, route)
        return () => state.routes.delete(route.path)
      },
    },
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') state.disposed.push(dispose)
      return dispose
    },
  }
  mod.apply(ctx, options.config ?? {})
  return state
}

async function startServer(state) {
  state.server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    let route
    for (const candidate of state.routes.values()) {
      if (candidate.kind === 'prefix' && url.pathname.startsWith(candidate.path)) route = candidate
      if (candidate.kind === 'exact' && url.pathname === candidate.path) route = candidate
    }
    if (!route) {
      res.writeHead(404)
      res.end('missing')
      return
    }
    const principalHeader = req.headers['x-test-principal']
    const peer = principalHeader === 'guest'
      ? { principal: { kind: 'guest' } }
      : principalHeader === 'none'
        ? undefined
        : { principal: { kind: 'owner' } }
    Promise.resolve(route.handler(req, res, peer)).catch((error) => {
      if (!res.writableEnded) {
        res.writeHead(500)
        res.end(String(error))
      }
    })
  })
  state.server.listen(0, '127.0.0.1')
  await once(state.server, 'listening')
  state.base = `http://127.0.0.1:${state.server.address().port}/api/dsh-prompt-enhancer`
}

async function stopServer(state) {
  if (state.server !== null) {
    state.server.closeAllConnections?.()
    await new Promise((resolve) => state.server.close(resolve))
    state.server = null
  }
}

function disposeHarness(state) {
  for (const dispose of state.disposed.splice(0)) {
    if (typeof dispose === 'function') dispose()
  }
}

async function apiRequest(base, path = '', { method = 'GET', body, raw, principal, signal } = {}) {
  const init = { method, headers: { accept: 'application/json' } }
  if (principal !== undefined) init.headers['x-test-principal'] = principal
  if (signal !== undefined) init.signal = signal
  if (raw !== undefined) {
    init.headers['content-type'] = 'application/json'
    init.body = raw
  } else if (body !== undefined) {
    init.headers['content-type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  const response = await fetch(`${base}${path}`, init)
  let payload = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }
  return { status: response.status, headers: response.headers, payload }
}

const SECRETS = [
  'DRAFT_SECRET_9f8e7d',
  'PROVIDER_SECRET_4b3a2c',
  'PREP_SECRET_7c6b5a',
  'STREAM_SECRET_1a2b3c',
  'sk-live-should-not-leak',
  'https://beta.internal',
  'https://alpha.internal',
]

function assertSafe(value, context) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  for (const secret of SECRETS) {
    assert.equal(text.includes(secret), false, `${context} must not expose ${secret}`)
  }
}

const settingsFileFor = (dir) => join(dir, 'storages', 'dsh-prompt-enhancer.json')
const putSettings = (state, body, extra = {}) => apiRequest(state.base, '/settings', { method: 'PUT', body, ...extra })
const enhance = (state, body, extra = {}) => apiRequest(state.base, '/enhance', { method: 'POST', body, ...extra })
const chat = (provider = 'alpha', model = 'alpha-1', effort) => ({
  provider,
  model,
  ...(effort === undefined ? {} : { reasoningEffort: effort }),
})

let main
let restarted
let tiny

try {
  // ---- manifest of the route and owner-only access ----
  main = makeHarness()
  assert.equal(main.routes.size, 1)
  const route = main.routes.get('/api/dsh-prompt-enhancer')
  assert.equal(route.kind, 'prefix')
  assert.equal(typeof route.handler, 'function')
  await startServer(main)

  for (const [method, path, request] of [
    ['GET', '/settings', {}],
    ['PUT', '/settings', { body: { systemPrompt: 'guest prompt' } }],
    ['GET', '/models', {}],
    ['POST', '/enhance', { body: { text: 'SECRET guest draft' } }],
    ['POST', '/enhance', { raw: '{' }],
  ]) {
    const denied = await apiRequest(main.base, path, { method, ...request, principal: 'guest' })
    assert.equal(denied.status, 403)
    assert.equal(denied.payload.error, 'owner-only')
    assert.equal('systemPrompt' in denied.payload, false)
    assertSafe(denied.payload, '403 response')
    const anonymous = await apiRequest(main.base, path, { method, ...request, principal: 'none' })
    assert.equal(anonymous.status, 403, `${method} ${path} rejects an absent principal`)
  }
  assert.equal(llmState.prepareCalls.length, 0, 'non-owners never reach the model')
  assert.equal(llmState.isModelInCatalogCalls.length, 0)
  // Repeat one denied request through the real server dispatch.
  let response = await apiRequest(main.base, '/settings', { principal: 'guest' })
  assert.equal(response.status, 403)
  assert.equal(response.payload.error, 'owner-only')

  // ---- settings defaults ----
  response = await apiRequest(main.base, '/settings')
  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /^application\/json; charset=utf-8/)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.deepEqual(response.payload, {
    ok: true,
    systemPrompt: DEFAULT_PROMPT,
    defaultSystemPrompt: DEFAULT_PROMPT,
    customPrompt: false,
    model: null,
    limits: { maxTextChars: 20000, maxPromptChars: 12000 },
  })
  assert.equal(existsSync(STORE_FILE), false, 'a read does not create the settings file')

  // ---- model list: sanitized groups, isolated provider failure ----
  const secretFailure = Object.assign(new Error('PROVIDER_SECRET_4b3a2c at https://beta.internal'), {
    code: 'AUTH',
    baseURL: 'https://beta.internal',
  })
  llmState.failing.set('beta', secretFailure)
  response = await apiRequest(main.base, '/models')
  assert.equal(response.status, 200)
  assert.deepEqual(response.payload, {
    ok: true,
    groups: [
      {
        id: 'alpha',
        name: 'Alpha',
        models: [
          { id: 'alpha-1', name: 'Alpha One', description: 'First alpha model' },
          { id: 'alpha-2', name: 'Alpha Two' },
        ],
      },
      { id: 'gamma', name: 'Gamma', models: [{ id: 'gamma-1', name: 'Gamma One' }] },
    ],
    failures: [{ provider: 'beta', name: 'Beta', message: 'Could not load models from this provider.' }],
  })
  const modelsText = JSON.stringify(response.payload)
  for (const forbidden of ['baseURL', 'credentials', 'inputModalities', 'badge', 'alpha.internal', 'beta.internal', 'alphacredential', 'alpha-credential', 'https://leak.example']) {
    assert.equal(modelsText.includes(forbidden), false, `GET /models leaks no ${forbidden}`)
  }
  assertSafe(response.payload, 'partial failure response')
  assertSafe(main.warns.join('\n'), 'partial failure log')
  assert.equal(main.warns.some((line) => line.includes('AUTH')), true)
  llmState.failing.clear()

  // malformed/duplicate entries are filtered; an empty catalog is still a group
  llmState.models.beta = [
    { id: 'beta-1', name: 'Beta One' },
    { id: 'beta-1', name: 'Duplicate ignored' },
    { id: '', name: 'No id' },
    { id: 'beta-2', name: '   ', description: 'Keeps the id as a name' },
  ]
  response = await apiRequest(main.base, '/models')
  assert.equal(response.status, 200)
  assert.deepEqual(response.payload.failures, [])
  assert.deepEqual(response.payload.groups.find((group) => group.id === 'beta'), {
    id: 'beta',
    name: 'Beta',
    models: [
      { id: 'beta-1', name: 'Beta One' },
      { id: 'beta-2', name: 'beta-2', description: 'Keeps the id as a name' },
    ],
  })
  llmState.models.beta = [{ id: 'beta-1', name: 'Beta One' }]
  llmState.models.gamma = []
  response = await apiRequest(main.base, '/models')
  assert.deepEqual(response.payload.groups.find((group) => group.id === 'gamma'), { id: 'gamma', name: 'Gamma', models: [] })
  assert.deepEqual(response.payload.failures, [])
  llmState.models.gamma = [{ id: 'gamma-1', name: 'Gamma One' }]

  // whole catalog registry failure stays safe
  llmState.providersError = Object.assign(new Error('PROVIDER_SECRET_4b3a2c https://beta.internal'), { code: 'AUTH' })
  response = await apiRequest(main.base, '/models')
  assert.equal(response.status, 500)
  assert.equal(response.payload.error, 'catalog-error')
  assertSafe(response.payload, 'catalog failure response')
  assertSafe(main.warns.join('\n'), 'catalog failure log')
  llmState.providersError = null

  // ---- HTTP routing and method errors ----
  response = await apiRequest(main.base, '/settings', { method: 'DELETE' })
  assert.equal(response.status, 405)
  assert.match(response.headers.get('allow'), /GET, PUT/)
  response = await apiRequest(main.base, '/models', { method: 'PUT', body: {} })
  assert.equal(response.status, 405)
  assert.match(response.headers.get('allow'), /GET/)
  response = await apiRequest(main.base, '/enhance', { method: 'GET' })
  assert.equal(response.status, 405)
  assert.match(response.headers.get('allow'), /POST/)
  for (const path of ['/nope', '', '/settings/extra']) {
    response = await apiRequest(main.base, path)
    assert.equal(response.status, 404, `${path || '/'} is not a route`)
    assert.equal(response.payload.error, 'not-found')
  }

  // ---- PUT validation ----
  response = await apiRequest(main.base, '/settings', { method: 'PUT', raw: '{' })
  assert.equal(response.status, 400)
  assert.equal(response.payload.error, 'invalid-json')
  for (const raw of ['null', '[]', '"text"', '42']) {
    response = await apiRequest(main.base, '/settings', { method: 'PUT', raw })
    assert.equal(response.status, 400, `PUT ${raw}`)
    assert.equal(response.payload.error, 'invalid-body')
  }
  response = await putSettings(main, { temperature: 0.2 })
  assert.equal(response.status, 400)
  assert.equal(response.payload.error, 'unknown-field')
  for (const systemPrompt of ['', '   ', 5, true, {}]) {
    response = await putSettings(main, { systemPrompt })
    assert.equal(response.status, 400, `prompt ${JSON.stringify(systemPrompt)}`)
    assert.equal(response.payload.error, 'invalid-prompt')
  }
  response = await putSettings(main, { systemPrompt: 'x'.repeat(12001) })
  assert.equal(response.status, 400)
  assert.equal(response.payload.error, 'prompt-too-long')
  assert.match(response.payload.message, /12000/)
  for (const model of [false, 'alpha/alpha-1', [], {}, { provider: 'alpha' }, { model: 'alpha-1' }, { provider: '', model: 'alpha-1' }, { provider: 'alpha', model: '   ' }, { provider: 1, model: 'alpha-1' }, { provider: 'alpha', model: 'alpha-1', extra: 1 }]) {
    response = await putSettings(main, { model })
    assert.equal(response.status, 400, `model ${JSON.stringify(model)}`)
    assert.equal(response.payload.error, 'invalid-model')
  }
  const checksBefore = llmState.isModelInCatalogCalls.length
  response = await putSettings(main, { model: { provider: 'alpha', model: 'missing' } })
  assert.equal(response.status, 400)
  assert.equal(response.payload.error, 'model-unavailable')
  assert.deepEqual(llmState.isModelInCatalogCalls.slice(checksBefore), [['alpha', 'missing']])
  response = await putSettings(main, { model: { provider: 'missing-provider', model: 'x' } })
  assert.equal(response.status, 400)
  assert.equal(response.payload.error, 'model-unavailable')
  assert.equal(llmState.prepareCalls.length, 0)
  // A catalog failure while verifying a pin is not an unavailable model.
  llmState.failing.set('alpha', Object.assign(new Error('PROVIDER_SECRET_4b3a2c at https://alpha.internal'), { code: 'AUTH' }))
  response = await putSettings(main, { model: { provider: 'alpha', model: 'alpha-1' } })
  assert.equal(response.status, 502)
  assert.equal(response.payload.error, 'catalog-error')
  assert.match(response.payload.message, /model list failed/i)
  assertSafe(response.payload, 'settings catalog failure response')
  assertSafe(main.warns.join('\n'), 'settings catalog failure log')
  llmState.failing.clear()
  response = await putSettings(main, {})
  assert.equal(response.status, 200)
  assert.deepEqual(response.payload, {
    ok: true,
    systemPrompt: DEFAULT_PROMPT,
    defaultSystemPrompt: DEFAULT_PROMPT,
    customPrompt: false,
    model: null,
    limits: { maxTextChars: 20000, maxPromptChars: 12000 },
  })
  assert.equal(existsSync(STORE_FILE), false, 'rejected or empty PUTs write nothing')

  // ---- prompt + model persistence, partial updates and resets ----
  response = await putSettings(main, { systemPrompt: '  Rewrite in the draft language only.  ' })
  assert.equal(response.status, 200)
  assert.deepEqual(response.payload, {
    ok: true,
    systemPrompt: 'Rewrite in the draft language only.',
    defaultSystemPrompt: DEFAULT_PROMPT,
    customPrompt: true,
    model: null,
    limits: { maxTextChars: 20000, maxPromptChars: 12000 },
  })
  let onDisk = JSON.parse(readFileSync(STORE_FILE, 'utf8'))
  assert.deepEqual(onDisk, { version: 1, systemPrompt: 'Rewrite in the draft language only.', model: null })
  assert.equal(readFileSync(STORE_FILE, 'utf8').endsWith('\n'), true)

  response = await putSettings(main, { model: { provider: 'alpha', model: 'alpha-1' } })
  assert.equal(response.status, 200)
  assert.equal(response.payload.systemPrompt, 'Rewrite in the draft language only.', 'a model change keeps the custom prompt')
  assert.deepEqual(response.payload.model, { provider: 'alpha', model: 'alpha-1' })
  onDisk = JSON.parse(readFileSync(STORE_FILE, 'utf8'))
  assert.deepEqual(onDisk, { version: 1, systemPrompt: 'Rewrite in the draft language only.', model: { provider: 'alpha', model: 'alpha-1' } })

  const storedBeforeInvalidModel = JSON.parse(readFileSync(STORE_FILE, 'utf8'))
  response = await putSettings(main, { model: { provider: 'alpha', model: 'missing' } })
  assert.equal(response.status, 400)
  assert.deepEqual(JSON.parse(readFileSync(STORE_FILE, 'utf8')), storedBeforeInvalidModel)

  response = await putSettings(main, { systemPrompt: null })
  assert.equal(response.status, 200)
  assert.equal(response.payload.systemPrompt, DEFAULT_PROMPT)
  assert.equal(response.payload.customPrompt, false)
  assert.deepEqual(response.payload.model, { provider: 'alpha', model: 'alpha-1' }, 'restoring the prompt keeps the model')

  response = await putSettings(main, { systemPrompt: 'Combined custom prompt.', model: { provider: 'beta', model: 'beta-1' } })
  assert.equal(response.status, 200)
  assert.deepEqual(response.payload.systemPrompt, 'Combined custom prompt.')
  assert.deepEqual(response.payload.model, { provider: 'beta', model: 'beta-1' })
  response = await apiRequest(main.base, '/settings')
  assert.equal(response.payload.systemPrompt, 'Combined custom prompt.')
  assert.deepEqual(response.payload.model, { provider: 'beta', model: 'beta-1' })

  response = await putSettings(main, { model: null })
  assert.equal(response.status, 200)
  assert.equal(response.payload.customPrompt, true)
  assert.equal(response.payload.systemPrompt, 'Combined custom prompt.')
  assert.equal(response.payload.model, null)
  response = await putSettings(main, { systemPrompt: null })
  assert.equal(response.status, 200)
  assert.equal(response.payload.customPrompt, false)
  assert.equal(response.payload.model, null)
  assert.deepEqual(JSON.parse(readFileSync(STORE_FILE, 'utf8')), { version: 1, systemPrompt: null, model: null })

  // ---- enhance input validation (no model pinned, no chat selection yet) ----
  response = await apiRequest(main.base, '/enhance', { method: 'POST', raw: '{' })
  assert.equal(response.status, 400)
  assert.equal(response.payload.error, 'invalid-json')
  for (const [raw, code] of [['null', 'invalid-body'], ['[]', 'invalid-body'], ['"draft"', 'invalid-body']]) {
    response = await apiRequest(main.base, '/enhance', { method: 'POST', raw })
    assert.equal(response.status, 400)
    assert.equal(response.payload.error, code)
  }
  response = await enhance(main, {})
  assert.equal(response.status, 400)
  assert.equal(response.payload.error, 'invalid-text')
  response = await enhance(main, { text: 42 })
  assert.equal(response.status, 400)
  assert.equal(response.payload.error, 'invalid-text')
  response = await enhance(main, { text: '   \n ' })
  assert.equal(response.status, 400)
  assert.equal(response.payload.error, 'empty-text')
  response = await enhance(main, { text: 'x'.repeat(20001) })
  assert.equal(response.status, 413)
  assert.equal(response.payload.error, 'text-too-long')
  assert.match(response.payload.message, /20000/)
  response = await enhance(main, { text: 'DRAFT_SECRET_9f8e7d' })
  assert.equal(response.status, 409)
  assert.equal(response.payload.error, 'model-unavailable')
  assert.match(response.payload.message, /model/i)
  assertSafe(response.payload, 'no-model response')
  for (const chatSelection of [false, 'alpha/alpha-1', [], {}, { provider: 'alpha' }, { model: 'alpha-1' }, { provider: '', model: 'alpha-1' }, { provider: 'alpha', model: 'alpha-1', reasoningEffort: 5 }, { provider: 'alpha', model: 'alpha-1', reasoningEffort: '  ' }]) {
    response = await enhance(main, { text: 'DRAFT_SECRET_9f8e7d', chatSelection })
    assert.equal(response.status, 400, `chatSelection ${JSON.stringify(chatSelection)}`)
    assert.equal(response.payload.error, 'invalid-selection')
    assertSafe(response.payload, 'invalid selection response')
  }
  for (const history of [false, 'not-an-array', {}, [null], [{}], [{ role: 'user', text: 5 }], [{ role: 'system', text: 'x' }]]) {
    response = await enhance(main, { text: 'DRAFT_SECRET_9f8e7d', chatSelection: { provider: 'alpha', model: 'alpha-1' }, history })
    assert.equal(response.status, 400, `history ${JSON.stringify(history)}`)
    assert.equal(response.payload.error, 'invalid-history')
    assertSafe(response.payload, 'invalid history response')
  }
  response = await enhance(main, { text: 'DRAFT_SECRET_9f8e7d', chatSelection: { provider: 'alpha', model: 'missing' } })
  assert.equal(response.status, 409)
  assert.equal(response.payload.error, 'model-unavailable')
  assert.match(response.payload.message, /not available/i)
  assert.match(response.payload.message, /chat model/i)
  response = await enhance(main, { text: 'DRAFT_SECRET_9f8e7d', chatSelection: { provider: 'nope', model: 'x' } })
  assert.equal(response.status, 409)
  assert.equal(response.payload.error, 'model-unavailable')
  assert.equal(llmState.prepareCalls.length, 0, 'invalid draft or model never calls prepareCall')
  assert.equal(llmState.streamCalls.length, 0)
  // A provider catalog that fails to load is not proof that the model is gone.
  llmState.failing.set('alpha', Object.assign(new Error('PROVIDER_SECRET_4b3a2c at https://alpha.internal'), { code: 'AUTH' }))
  const prepareCallsBeforeLookupFailure = llmState.prepareCalls.length
  response = await enhance(main, { text: 'DRAFT_SECRET_9f8e7d', chatSelection: { provider: 'alpha', model: 'alpha-1' } })
  assert.equal(response.status, 502)
  assert.equal(response.payload.error, 'catalog-error')
  assert.match(response.payload.message, /model list failed/i)
  assert.equal(llmState.prepareCalls.length, prepareCallsBeforeLookupFailure, 'a catalog failure never prepares a model call')
  assert.equal(llmState.streamCalls.length, 0)
  assertSafe(response.payload, 'catalog lookup failure response')
  assertSafe(main.warns.join('\n'), 'catalog lookup failure log')
  llmState.failing.clear()
  const huge = JSON.stringify({ text: 'x'.repeat(128 * 1024 + 100) })
  response = await apiRequest(main.base, '/enhance', { method: 'POST', raw: huge })
  assert.equal(response.status, 413)
  assert.equal(response.payload.error, 'body-too-large')
  response = await apiRequest(main.base, '/settings', { method: 'PUT', raw: huge })
  assert.equal(response.status, 413)
  assert.equal(response.payload.error, 'body-too-large')

  // ---- chatSelection success: pinned default prompt, separate system and user messages ----
  llmState.extraConfig = { maxTokens: 777 }
  llmState.defaultChunks = [
    { type: 'block-start', index: 0, blockType: 'text' },
    { type: 'text-delta', index: 0, text: '  Rewrite ' },
    { type: 'text-delta', index: 0, text: 'the prompt.  ' },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 4, cacheReadTokens: 0, cacheWriteTokens: 0 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  let prepareBefore = llmState.prepareCalls.length
  const draft = '  fix my code please  '
  response = await enhance(main, { text: draft, chatSelection: chat('alpha', 'alpha-1', 'high') })
  assert.equal(response.status, 200)
  assert.deepEqual(response.payload, {
    ok: true,
    enhancedText: 'Rewrite the prompt.',
    model: { provider: 'alpha', model: 'alpha-1', name: 'Alpha One' },
  })
  assert.equal(llmState.prepareCalls.length, prepareBefore + 1)
  const firstPrepare = llmState.prepareCalls[prepareBefore]
  assert.deepEqual(firstPrepare.config, { provider: 'alpha', model: 'alpha-1', reasoningEffort: 'high' })
  assert.equal(firstPrepare.signal instanceof AbortSignal, true)
  const firstStream = llmState.streamCalls.at(-1)
  assert.equal(firstStream.options.maxTokens, 777, 'resolved call.config fields are forwarded')
  assert.equal(firstStream.options.provider, 'alpha')
  assert.equal(firstStream.options.model, 'alpha-1')
  assert.equal(firstStream.options.reasoningEffort, 'high')
  assert.deepEqual(firstStream.options.messages, [{ role: 'user', content: [{ type: 'text', text: draft }] }])
  assert.equal(firstStream.options.system, DEFAULT_PROMPT)
  assert.equal(typeof firstStream.options.sessionId, 'string')
  assert.ok(firstStream.options.sessionId.length >= 16)
  assert.notEqual(firstStream.options.sessionId, 'undefined')
  assert.equal(firstStream.options.signal instanceof AbortSignal, true)
  const routingSessionId = firstStream.options.sessionId
  assert.equal(firstStream.options.messages.length, 1, 'the draft is one separate user message')

  // A second selection without an effort omits reasoningEffort and reuses the process routing id.
  llmState.extraConfig = null
  llmState.defaultChunks = [
    { type: 'text-delta', index: 0, text: 'Second result.' },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  prepareBefore = llmState.prepareCalls.length
  response = await enhance(main, { text: 'second draft', chatSelection: { provider: 'beta', model: 'beta-1' } })
  assert.equal(response.status, 200)
  assert.deepEqual(response.payload, {
    ok: true,
    enhancedText: 'Second result.',
    model: { provider: 'beta', model: 'beta-1', name: 'Beta One' },
  })
  assert.deepEqual(llmState.prepareCalls[prepareBefore].config, { provider: 'beta', model: 'beta-1' })
  assert.equal('reasoningEffort' in llmState.prepareCalls[prepareBefore].config, false)
  assert.equal(llmState.streamCalls.at(-1).options.sessionId, routingSessionId)
  assert.equal(llmState.streamCalls.at(-1).options.system, DEFAULT_PROMPT)
  assert.equal(llmState.streamCalls.at(-1).options.messages[0].content[0].text, 'second draft')

  // ---- recent chat context: Roo Code-style header, last 10 messages, 500-char cap ----
  llmState.defaultChunks = [
    { type: 'text-delta', index: 0, text: 'Context result.' },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  response = await enhance(main, {
    text: 'follow up',
    chatSelection: chat('alpha', 'alpha-1'),
    history: [
      { role: 'user', text: '  earlier question  ' },
      { role: 'assistant', text: 'earlier answer' },
    ],
  })
  assert.equal(response.status, 200)
  assert.equal(
    llmState.streamCalls.at(-1).options.messages[0].content[0].text,
    'follow up\n\nUse the following previous conversation context as needed:\nUser: earlier question\nAssistant: earlier answer',
  )
  assert.equal(llmState.streamCalls.at(-1).options.messages.length, 1, 'history stays in the separate user message')
  assert.equal(llmState.streamCalls.at(-1).options.system, DEFAULT_PROMPT, 'history is never added to the system prompt')

  const longTail = 'LONG_TOKEN_' + 'L'.repeat(600)
  const historyWindow = [
    { role: 'user', text: '   ' },
    ...Array.from({ length: 12 }, (_, index) => ({
      role: index % 2 === 0 ? 'user' : 'assistant',
      text: `HIST_${String(index + 1).padStart(2, '0')}${index === 11 ? ` ${longTail}` : ''}`,
    })),
  ]
  response = await enhance(main, { text: 'window draft', chatSelection: chat('alpha', 'alpha-1'), history: historyWindow })
  assert.equal(response.status, 200)
  const windowPrompt = llmState.streamCalls.at(-1).options.messages[0].content[0].text
  assert.match(windowPrompt, /^window draft\n\nUse the following previous conversation context as needed:\n/)
  const historyLines = windowPrompt.split('Use the following previous conversation context as needed:\n')[1].split('\n')
  assert.equal(historyLines.length, 10, 'only the last 10 non-empty messages are used')
  assert.match(historyLines[0], /^User: HIST_03/)
  assert.match(historyLines[1], /^Assistant: HIST_04/)
  assert.match(historyLines[9], /^Assistant: HIST_12 /)
  assert.equal(historyLines[9].includes(longTail), false, 'long messages are truncated')
  assert.equal(historyLines[9].endsWith('...'), true)
  assert.equal(historyLines[9].length, 'Assistant: '.length + 500 + 3)

  // A truncation boundary inside a surrogate pair drops the pair, not half of it.
  response = await enhance(main, {
    text: 'emoji boundary draft',
    chatSelection: chat('alpha', 'alpha-1'),
    history: [{ role: 'user', text: `${'E'.repeat(499)}\u{1F600}tail` }],
  })
  assert.equal(response.status, 200)
  const emojiPrompt = llmState.streamCalls.at(-1).options.messages[0].content[0].text
  const emojiLine = emojiPrompt.split('context as needed:\n')[1]
  assert.equal(emojiLine, `User: ${'E'.repeat(499)}...`)
  assert.equal(/[\uD800-\uDFFF]/.test(emojiLine), false, 'no lone surrogate is sent')

  // The result is never persisted: only the settings file exists, without draft or result markers.
  assert.deepEqual(readdirSync(join(home, 'storages')), ['dsh-prompt-enhancer.json'])
  const persistedText = readFileSync(STORE_FILE, 'utf8')
  assert.equal(persistedText.includes('Second result.'), false)
  assert.equal(persistedText.includes('second draft'), false)
  assert.equal(persistedText.includes('Rewrite the prompt.'), false)
  assert.equal(persistedText.includes('fix my code please'), false)
  assert.equal(persistedText.includes('HIST_03'), false)
  assert.equal(persistedText.includes('earlier question'), false)
  assert.equal(persistedText.includes('Context result.'), false)

  // ---- pinned model always wins; custom prompt reaches the system role ----
  response = await putSettings(main, {
    systemPrompt: 'Custom system prompt for pinned runs.',
    model: { provider: 'alpha', model: 'alpha-2' },
  })
  assert.equal(response.status, 200)
  assert.deepEqual(response.payload.model, { provider: 'alpha', model: 'alpha-2' })
  llmState.defaultChunks = [
    { type: 'text-delta', index: 0, text: 'Pinned result.' },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  prepareBefore = llmState.prepareCalls.length
  response = await enhance(main, {
    text: 'pinned draft',
    chatSelection: chat('beta', 'beta-1', 'low'),
  })
  assert.equal(response.status, 200)
  assert.deepEqual(response.payload, {
    ok: true,
    enhancedText: 'Pinned result.',
    model: { provider: 'alpha', model: 'alpha-2', name: 'Alpha Two' },
  })
  assert.deepEqual(llmState.prepareCalls[prepareBefore].config, { provider: 'alpha', model: 'alpha-2' })
  assert.equal('reasoningEffort' in llmState.prepareCalls[prepareBefore].config, false, 'a pinned model uses the default effort')
  const pinnedStream = llmState.streamCalls.at(-1)
  assert.equal(pinnedStream.options.system, 'Custom system prompt for pinned runs.')
  assert.deepEqual(pinnedStream.options.messages, [{ role: 'user', content: [{ type: 'text', text: 'pinned draft' }] }])
  assert.equal(pinnedStream.options.provider, 'alpha')
  assert.equal(pinnedStream.options.model, 'alpha-2')
  assert.equal(pinnedStream.options.reasoningEffort, undefined)

  // A pinned model that disappeared from the catalog is refused before prepareCall; chat selection is not used.
  llmState.models.alpha = llmState.models.alpha.filter((model) => model.id !== 'alpha-2')
  prepareBefore = llmState.prepareCalls.length
  response = await enhance(main, { text: 'pinned draft', chatSelection: chat('beta', 'beta-1') })
  assert.equal(response.status, 409)
  assert.equal(response.payload.error, 'model-unavailable')
  assert.match(response.payload.message, /not available/i)
  assert.match(response.payload.message, /pinned model/i)
  assert.match(response.payload.message, /Prompt Enhancer page/i)
  assert.equal(llmState.prepareCalls.length, prepareBefore)
  assertSafe(response.payload, 'unavailable pinned response')
  llmState.models.alpha = [
    { id: 'alpha-1', name: 'Alpha One', description: 'First alpha model' },
    { id: 'alpha-2', name: 'Alpha Two' },
  ]

  // Restoring the prompt keeps the pin and falls back to the default system prompt.
  response = await putSettings(main, { systemPrompt: null })
  assert.equal(response.status, 200)
  assert.deepEqual(response.payload.model, { provider: 'alpha', model: 'alpha-2' })
  llmState.defaultChunks = [
    { type: 'text-delta', index: 0, text: 'Default prompt result.' },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  response = await enhance(main, { text: 'pinned draft', chatSelection: chat('beta', 'beta-1') })
  assert.equal(response.status, 200)
  assert.equal(llmState.streamCalls.at(-1).options.system, DEFAULT_PROMPT)
  assert.equal(llmState.streamCalls.at(-1).options.provider, 'alpha')
  assert.equal(llmState.streamCalls.at(-1).options.model, 'alpha-2')
  response = await putSettings(main, { model: null })
  assert.equal(response.status, 200)
  assert.equal(response.payload.model, null)

  // ---- stream failures stay safe and never echo the draft or provider details ----
  const validDraft = 'DRAFT_SECRET_9f8e7d please make this clearer'
  const selection = chat('alpha', 'alpha-1')

  llmState.defaultChunks = [
    { type: 'text-delta', index: 0, text: 'x'.repeat(10001) },
    { type: 'text-delta', index: 0, text: 'x'.repeat(10001) },
    { type: 'text-delta', index: 0, text: 'x'.repeat(10001) },
    { type: 'text-delta', index: 0, text: 'x'.repeat(10001) },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  response = await enhance(main, { text: validDraft, chatSelection: selection })
  assert.equal(response.status, 502)
  assert.equal(response.payload.error, 'output-too-long')
  assert.match(response.payload.message, /shorter/i)
  assertSafe(response.payload, 'output-too-long response')
  assert.equal(JSON.stringify(response.payload).length < 400, true)
  assert.equal(llmState.streamCalls.at(-1).options.signal.aborted, true, 'overlong output aborts the stream')

  llmState.defaultChunks = [
    { type: 'text-delta', index: 0, text: '   \n ' },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  response = await enhance(main, { text: validDraft, chatSelection: selection })
  assert.equal(response.status, 502)
  assert.equal(response.payload.error, 'empty-output')
  assertSafe(response.payload, 'empty-output response')

  llmState.defaultChunks = [
    { type: 'text-delta', index: 0, text: 'partial text' },
    { type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH', message: 'PROVIDER_SECRET_4b3a2c at https://beta.internal' } } },
  ]
  response = await enhance(main, { text: validDraft, chatSelection: selection })
  assert.equal(response.status, 502)
  assert.equal(response.payload.error, 'enhancement-failed')
  assert.equal(JSON.stringify(response.payload).includes('partial text'), false, 'failed output is not returned')
  assertSafe(response.payload, 'error finish response')
  assertSafe(main.warns.join('\n'), 'error finish log')
  assert.equal(main.warns.some((line) => line.includes('(AUTH)')), true)

  // Provider failure codes produce different, actionable copy while the
  // stable API error code stays enhancement-failed.
  for (const [code, pattern] of [
    ['RATE_LIMIT', /rate limiting/i],
    ['TIMEOUT', /did not respond in time/i],
    ['CONTEXT_WINDOW_EXCEEDED', /too long/i],
    ['QUOTA', /quota is exhausted/i],
    ['ACCOUNT_QUOTA', /quota is exhausted/i],
    ['MISSING_CREDENTIAL', /no credentials/i],
    ['INVALID_CREDENTIAL', /rejected its credentials/i],
    ['HTTP_503', /request failed/i],
    ['NOT_A_REAL_CODE', /Check the selected model/],
  ]) {
    llmState.defaultChunks = [
      { type: 'finish', reason: { kind: 'error', failure: { code, message: 'PROVIDER_SECRET_4b3a2c' } } },
    ]
    response = await enhance(main, { text: validDraft, chatSelection: selection })
    assert.equal(response.status, 502, `${code} status`)
    assert.equal(response.payload.error, 'enhancement-failed', `${code} error code`)
    assert.match(response.payload.message, pattern, `${code} message`)
    assertSafe(response.payload, `${code} failure response`)
  }
  assert.equal(main.warns.some((line) => line.includes('(RATE_LIMIT)')), true)
  assert.equal(main.warns.some((line) => line.includes('(TIMEOUT)')), true)

  llmState.defaultChunks = [
    { type: 'text-delta', index: 0, text: 'partial text' },
    { type: 'finish', reason: { kind: 'tool-calls' } },
  ]
  response = await enhance(main, { text: validDraft, chatSelection: selection })
  assert.equal(response.status, 502)
  assert.equal(response.payload.error, 'enhancement-failed')
  assert.match(response.payload.message, /tool call/i)
  assert.equal(JSON.stringify(response.payload).includes('partial text'), false)

  // Unknown chunks and non-string deltas are ignored; the valid text still succeeds.
  llmState.defaultChunks = [
    null,
    {},
    { type: 'reasoning-delta', index: 0, text: 'reasoning ignored' },
    { type: 'text-delta', index: 0, text: 7 },
    { type: 'text-delta', index: 0, text: 'Robust.' },
    { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  response = await enhance(main, { text: validDraft, chatSelection: selection })
  assert.equal(response.status, 200)
  assert.equal(response.payload.enhancedText, 'Robust.')

  llmState.defaultChunks = [
    { type: 'text-delta', index: 0, text: 'partial text' },
    { type: 'finish', reason: { kind: 'max-tokens' } },
  ]
  response = await enhance(main, { text: validDraft, chatSelection: selection })
  assert.equal(response.status, 502)
  assert.equal(response.payload.error, 'output-incomplete')
  assert.match(response.payload.message, /length limit/i)
  assert.equal(JSON.stringify(response.payload).includes('partial text'), false)

  llmState.defaultChunks = [{ type: 'text-delta', index: 0, text: 'no finish' }]
  response = await enhance(main, { text: validDraft, chatSelection: selection })
  assert.equal(response.status, 502)
  assert.equal(response.payload.error, 'incomplete')
  assert.equal(JSON.stringify(response.payload).includes('no finish'), false)

  llmState.defaultChunks = [
    { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'STREAM_SECRET_1a2b3c' } } },
  ]
  response = await enhance(main, { text: validDraft, chatSelection: selection })
  assert.equal(response.status, 502)
  assert.equal(response.payload.error, 'enhancement-failed')
  assertSafe(response.payload, 'aborted finish response')
  assertSafe(main.warns.join('\n'), 'aborted finish log')

  llmState.onStream = () => (async function* () {
    throw Object.assign(new Error('STREAM_SECRET_1a2b3c at https://beta.internal'), { code: 'PROVIDER_SECRET_4b3a2c' })
  })()
  response = await enhance(main, { text: validDraft, chatSelection: selection })
  assert.equal(response.status, 502)
  assert.equal(response.payload.error, 'enhancement-failed')
  assertSafe(response.payload, 'throwing stream response')
  assertSafe(main.warns.join('\n'), 'throwing stream log')
  llmState.onStream = null

  llmState.onPrepare = async () => {
    throw Object.assign(new Error('PREP_SECRET_7c6b5a DRAFT_SECRET_9f8e7d'), { code: 'AUTH' })
  }
  prepareBefore = llmState.prepareCalls.length
  response = await enhance(main, { text: validDraft, chatSelection: selection })
  assert.equal(response.status, 409)
  assert.equal(response.payload.error, 'model-unavailable')
  assert.match(response.payload.message, /not available/i)
  assert.equal(llmState.prepareCalls.length, prepareBefore + 1)
  assertSafe(response.payload, 'prepareCall failure response')
  assertSafe(main.warns.join('\n'), 'prepareCall failure log')
  llmState.onPrepare = null

  // ---- a stale chat reasoning effort falls back to the model default ----
  llmState.defaultChunks = [
    { type: 'text-delta', index: 0, text: 'Effort fallback result.' },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  prepareBefore = llmState.prepareCalls.length
  llmState.onPrepare = async (config) => {
    if (config.reasoningEffort === undefined) return undefined
    llmState.onPrepare = null
    throw Object.assign(new Error('unsupported reasoning effort'), { code: 'UNSUPPORTED_REASONING_EFFORT' })
  }
  response = await enhance(main, { text: validDraft, chatSelection: chat('alpha', 'alpha-1', 'high') })
  assert.equal(response.status, 200)
  assert.equal(response.payload.enhancedText, 'Effort fallback result.')
  assert.equal(llmState.prepareCalls.length, prepareBefore + 2)
  assert.deepEqual(llmState.prepareCalls[prepareBefore].config, { provider: 'alpha', model: 'alpha-1', reasoningEffort: 'high' })
  assert.deepEqual(llmState.prepareCalls[prepareBefore + 1].config, { provider: 'alpha', model: 'alpha-1' })
  assert.equal('reasoningEffort' in llmState.streamCalls.at(-1).options, false, 'the retry streams at the model default effort')
  assert.equal(llmState.streamCalls.at(-1).options.provider, 'alpha')
  assert.equal(main.warns.some((line) => line.includes('(UNSUPPORTED_REASONING_EFFORT)')), true)

  // If the effort-free retry also fails, the reasoning-specific message is kept.
  llmState.onPrepare = async () => {
    throw Object.assign(new Error('still unsupported'), { code: 'UNSUPPORTED_REASONING_EFFORT' })
  }
  prepareBefore = llmState.prepareCalls.length
  response = await enhance(main, { text: validDraft, chatSelection: chat('alpha', 'alpha-1', 'high') })
  assert.equal(response.status, 409)
  assert.equal(response.payload.error, 'model-unavailable')
  assert.match(response.payload.message, /reasoning effort/i)
  assert.equal(llmState.prepareCalls.length, prepareBefore + 2)
  llmState.onPrepare = null

  // ---- client disconnect aborts the model stream ----
  let startedResolve
  const started = new Promise((resolve) => { startedResolve = resolve })
  llmState.onStream = (options) => (async function* () {
    startedResolve(options)
    await new Promise((resolve) => {
      if (options.signal.aborted) {
        resolve()
        return
      }
      const timer = setTimeout(resolve, 2000)
      timer.unref?.()
      options.signal.addEventListener('abort', () => {
        clearTimeout(timer)
        resolve()
      }, { once: true })
    })
    yield { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'STREAM_SECRET_1a2b3c' } } }
  })()
  const clientAbort = new AbortController()
  const pendingFetch = enhance(
    main,
    { text: validDraft, chatSelection: selection },
    { signal: clientAbort.signal },
  ).then((result) => result, (error) => error)
  const timeout = new Promise((_, reject) => {
    const timer = setTimeout(() => reject(new Error('stream did not start')), 2000)
    timer.unref?.()
  })
  const streamOptions = await Promise.race([started, timeout])
  clientAbort.abort()
  const abortOutcome = await pendingFetch
  assert.equal(abortOutcome?.name, 'AbortError')
  const waitUntil = Date.now() + 1000
  while (!streamOptions.signal.aborted && Date.now() < waitUntil) {
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  assert.equal(streamOptions.signal.aborted, true, 'a client disconnect aborts the model call')
  llmState.onStream = null
  llmState.defaultChunks = null
  await new Promise((resolve) => setTimeout(resolve, 20))

  // ---- restart reloads persisted settings ----
  response = await putSettings(main, {
    systemPrompt: 'Persisted custom prompt.',
    model: { provider: 'gamma', model: 'gamma-1' },
  })
  assert.equal(response.status, 200)
  const expectedAfterRestart = response.payload
  disposeHarness(main)
  assert.equal(main.routes.size, 0)
  await stopServer(main)
  assert.deepEqual(JSON.parse(readFileSync(STORE_FILE, 'utf8')), {
    version: 1,
    systemPrompt: 'Persisted custom prompt.',
    model: { provider: 'gamma', model: 'gamma-1' },
  })

  process.env.DSH_HOME = home
  restarted = makeHarness({ dshHome: home })
  await startServer(restarted)
  response = await apiRequest(restarted.base, '/settings')
  assert.equal(response.status, 200)
  assert.deepEqual(response.payload, expectedAfterRestart)

  // PUT also validates through listModels when isModelInCatalog is unavailable.
  const originalIsModelInCatalog = restarted.llm.isModelInCatalog
  delete restarted.llm.isModelInCatalog
  response = await putSettings(restarted, { model: { provider: 'beta', model: 'beta-1' } })
  assert.equal(response.status, 200)
  assert.deepEqual(response.payload.model, { provider: 'beta', model: 'beta-1' })
  response = await putSettings(restarted, { model: { provider: 'beta', model: 'missing' } })
  assert.equal(response.status, 400)
  assert.equal(response.payload.error, 'model-unavailable')
  restarted.llm.isModelInCatalog = originalIsModelInCatalog

  // ---- config overrides are reflected in limits and enforcement ----
  const tinyHome = join(home, 'tiny-home')
  tiny = makeHarness({
    dshHome: tinyHome,
    config: { maxTextChars: 30, maxPromptChars: 40, maxOutputChars: 20 },
  })
  await startServer(tiny)
  response = await apiRequest(tiny.base, '/settings')
  assert.equal(response.status, 200)
  assert.deepEqual(response.payload.limits, { maxTextChars: 30, maxPromptChars: 40 })
  response = await putSettings(tiny, { systemPrompt: 'x'.repeat(41) })
  assert.equal(response.status, 400)
  assert.equal(response.payload.error, 'prompt-too-long')
  response = await putSettings(tiny, { systemPrompt: 'Tiny prompt.' })
  assert.equal(response.status, 200)
  response = await enhance(tiny, { text: 'x'.repeat(31), chatSelection: selection })
  assert.equal(response.status, 413)
  assert.equal(response.payload.error, 'text-too-long')
  llmState.defaultChunks = [
    { type: 'text-delta', index: 0, text: 'x'.repeat(21) },
    { type: 'finish', reason: { kind: 'stop' } },
  ]
  response = await enhance(tiny, { text: 'short draft', chatSelection: selection })
  assert.equal(response.status, 502)
  assert.equal(response.payload.error, 'output-too-long')
  disposeHarness(tiny)
  await stopServer(tiny)
  process.env.DSH_HOME = home

  // ---- aggregate log hygiene ----
  for (const harness of [main, restarted, tiny]) {
    for (const line of harness.warns) {
      assert.match(line, /^dsh-prompt-enhancer: /)
      assertSafe(line, 'log line')
      // The fixed failure-category suffix may be INVALID_CREDENTIAL, a code
      // name rather than a credential value. Check the message part alone.
      const messagePart = line.replace(/\([A-Z][A-Z0-9_]{1,47}\)$/, '')
      assert.equal(/https?:|baseURL|credential/i.test(messagePart), false, 'logs contain no endpoints or credentials')
      assert.equal(/\n/.test(line), false)
    }
  }

  console.log('prompt-enhancer host tests: all assertions passed')
} finally {
  for (const harness of [main, restarted, tiny]) {
    if (harness) {
      try {
        disposeHarness(harness)
        await stopServer(harness)
      } catch {
        // Best-effort cleanup.
      }
    }
  }
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  rmSync(home, { recursive: true, force: true })
}
