/**
 * Prompt Enhancer, Host half.
 *
 * Serves the owner-only API under /api/dsh-prompt-enhancer:
 *   GET  /settings   effective prompt, default prompt, custom flag, pinned model, limits
 *   PUT  /settings   partial prompt/model changes, or reset either with null
 *   GET  /models     provider-grouped model list, with isolated provider failures
 *   POST /enhance    rewrite one draft into an improved prompt using optional recent-chat context
 *                    (never sends or stores the draft, context or result)
 *
 * Settings live in $DSH_HOME/storages/dsh-prompt-enhancer.json. The enhance
 * route calls ctx.llm directly; it never creates an Agent or Session, never
 * writes conversation history, and never logs drafts, prompts, or credentials.
 */

import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_MAX_OUTPUT_CHARS,
  DEFAULT_MAX_PROMPT_CHARS,
  DEFAULT_MAX_TEXT_CHARS,
  DEFAULT_SYSTEM_PROMPT,
  formatEnhancementInput,
  MAX_BODY_BYTES,
} from './lib/prompt.js'
import { SettingsError, createSettingsStore } from './lib/store.js'

const ROUTE_PREFIX = '/api/dsh-prompt-enhancer'
// Opaque per-process routing id for providers that key transport state on a
// session id. It is not a DSH Session and nothing is persisted or logged.
const ROUTING_SESSION_ID = randomUUID()

export const inject = ['llm', 'webServer']

/** Clamp an integer setting, falling back to the default when invalid. */
function boundedInt(value, fallback, min, max) {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(number) || number < min || number > max) return fallback
  return number
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function sendJson(res, status, payload, extraHeaders = {}) {
  if (res.writableEnded) return
  const body = JSON.stringify(payload)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extraHeaders,
  })
  res.end(body)
}

/** Read a bounded JSON request body without destroying the socket on overflow. */
function readJsonBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0
    let tooLarge = false
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        tooLarge = true
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (tooLarge) {
        const error = new Error('body-too-large')
        error.code = 'body-too-large'
        reject(error)
        return
      }
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'))
      } catch (error) {
        error.code = 'invalid-json'
        reject(error)
      }
    })
    req.on('error', reject)
  })
}

const OWN_CODES = new Set([
  'invalid-patch',
  'unknown-field',
  'invalid-prompt',
  'prompt-too-long',
  'invalid-model',
  'model-unavailable',
  'storage-error',
  'catalog-error',
])

/**
 * Log a bounded, generic failure category. Never pass messages, drafts,
 * prompts, provider names, URLs, or credentials here; error codes are only
 * accepted when they are our own fixed codes or an uppercase LLM failure code.
 */
function logGeneric(ctx, what, error) {
  let code = 'error'
  const raw = typeof error?.code === 'string' ? error.code : ''
  if (OWN_CODES.has(raw) || /^[A-Z][A-Z0-9_]{1,47}$/.test(raw)) code = raw
  try {
    ctx.logger?.warn?.(`dsh-prompt-enhancer: ${what} (${code})`)
  } catch {
    // Logging must never affect a response.
  }
}

/** Keep only safe display fields from a provider's model list. */
function sanitizeModels(models) {
  if (!Array.isArray(models)) return []
  const out = []
  const seen = new Set()
  for (const model of models) {
    if (!isRecord(model)) continue
    if (typeof model.id !== 'string' || model.id.trim().length === 0 || seen.has(model.id)) continue
    seen.add(model.id)
    const name = typeof model.name === 'string' && model.name.trim().length > 0 ? model.name : model.id
    const entry = { id: model.id, name }
    if (typeof model.description === 'string' && model.description.trim().length > 0) {
      entry.description = model.description
    }
    out.push(entry)
  }
  return out
}

/**
 * Validate an optional chatSelection payload from the client.
 * @returns {{selection: object|undefined}|{error: true}}
 */
function parseChatSelection(raw) {
  if (raw === undefined || raw === null) return { selection: undefined }
  if (!isRecord(raw)) return { error: true }
  const provider = typeof raw.provider === 'string' ? raw.provider.trim() : ''
  const model = typeof raw.model === 'string' ? raw.model.trim() : ''
  if (provider.length === 0 || model.length === 0) return { error: true }
  let reasoningEffort
  if (raw.reasoningEffort !== undefined && raw.reasoningEffort !== null) {
    if (typeof raw.reasoningEffort !== 'string' || raw.reasoningEffort.trim().length === 0) return { error: true }
    reasoningEffort = raw.reasoningEffort.trim()
  }
  return { selection: { provider, model, ...(reasoningEffort === undefined ? {} : { reasoningEffort }) } }
}

/**
 * Validate optional recent conversation context from the client.
 * Entries are formatted and bounded by formatEnhancementInput.
 * @returns {{history: Array<{role: 'user'|'assistant', text: string}>}|{error: true}}
 */
function parseHistory(raw) {
  if (raw === undefined || raw === null) return { history: [] }
  if (!Array.isArray(raw)) return { error: true }
  const history = []
  for (const entry of raw) {
    if (!isRecord(entry)) return { error: true }
    if (entry.role !== 'user' && entry.role !== 'assistant') return { error: true }
    if (typeof entry.text !== 'string') return { error: true }
    history.push({ role: entry.role, text: entry.text })
  }
  return { history }
}

const DEFAULT_ENHANCE_FAILED = 'The enhancement failed. Check the selected model and try again.'

// Provider failures carry stable uppercase codes. Map the codes a user can act
// on to a message that says what happened and what to do next instead of
// blaming the selected model for every failure.
const FAILURE_MESSAGES = new Map([
  ['RATE_LIMIT', 'The model provider is rate limiting requests. Wait a moment and try again.'],
  ['QUOTA', 'The selected model provider quota is exhausted. Choose another model or replenish the account, then try again.'],
  ['ACCOUNT_QUOTA', 'The selected model provider quota is exhausted. Choose another model or replenish the account, then try again.'],
  ['TIMEOUT', 'The model provider did not respond in time. Try again.'],
  ['CONTEXT_WINDOW_EXCEEDED', 'The draft and recent chat context are too long for the selected model. Shorten the draft or choose a model with a larger context window.'],
  ['AUTH', 'The selected model provider rejected its credentials. Check the provider sign-in or credentials, then try again.'],
  ['INVALID_CREDENTIAL', 'The selected model provider rejected its credentials. Check the provider sign-in or credentials, then try again.'],
  ['MISSING_CREDENTIAL', 'The selected model provider has no credentials. Sign in or configure the provider, then try again.'],
  ['ACCOUNT_SIGN_IN_REQUIRED', 'Sign in to the selected model provider, then try again.'],
  ['ACCOUNT_TOKEN_INVALID', 'The selected model provider sign-in is no longer valid. Sign in again, then try again.'],
  ['NO_ADAPTER', 'The selected model is no longer available. Choose another model and try again.'],
  ['UNKNOWN_MODEL', 'The selected model is no longer available. Choose another model and try again.'],
  ['MODEL_UNSUPPORTED', 'The selected model is no longer available. Choose another model and try again.'],
  ['SERVER', 'The model provider request failed. Try again.'],
  ['TRANSPORT', 'The model provider request failed. Try again.'],
  ['STREAM_CLOSED', 'The model provider request failed. Try again.'],
  ['EMPTY_RESPONSE', 'The model provider returned an empty response. Try again.'],
  ['MALFORMED_RESPONSE', 'The model provider returned an invalid response. Try again.'],
  ['INVALID_RESPONSE', 'The model provider returned an invalid response. Try again.'],
  ['PI_AI_ERROR', 'The model provider request failed. Try again.'],
  ['UNKNOWN', 'The model provider request failed. Try again.'],
  ['INVALID_REQUEST', 'The selected model could not process this request. Choose another model and try again.'],
  ['UNSUPPORTED_OPTION', 'The selected model could not process this request. Choose another model and try again.'],
  ['UNSUPPORTED_CONTENT', 'The selected model could not process this request. Choose another model and try again.'],
  ['CONTENT_REFUSED', 'The model provider refused this request. Try again or change the draft.'],
])

/** @param {unknown} code - An LlmFailure code from a terminal finish chunk. */
function enhancementFailureMessage(code) {
  if (typeof code !== 'string') return undefined
  const known = FAILURE_MESSAGES.get(code)
  if (known !== undefined) return known
  if (/^HTTP_5\d\d$/.test(code)) return 'The model provider request failed. Try again.'
  return undefined
}

/**
 * Register the Prompt Enhancer routes and settings store.
 * @param ctx - Host context exposing llm and webServer.
 * @param config - optional maxTextChars, maxPromptChars and maxOutputChars overrides.
 */
export function apply(ctx, config = {}) {
  const maxTextChars = boundedInt(config?.maxTextChars, DEFAULT_MAX_TEXT_CHARS, 1, 200000)
  const maxPromptChars = boundedInt(config?.maxPromptChars, DEFAULT_MAX_PROMPT_CHARS, 1, 60000)
  const maxOutputChars = boundedInt(config?.maxOutputChars, DEFAULT_MAX_OUTPUT_CHARS, 1, 200000)

  const dshHome = typeof process.env.DSH_HOME === 'string' && process.env.DSH_HOME.trim()
    ? process.env.DSH_HOME.trim()
    : join(homedir(), '.dsh')
  const store = createSettingsStore({
    file: join(dshHome, 'storages', 'dsh-prompt-enhancer.json'),
    maxPromptChars,
    logger: ctx.logger,
  })

  function settingsPayload() {
    const current = store.snapshot()
    return {
      ok: true,
      systemPrompt: current.systemPrompt ?? DEFAULT_SYSTEM_PROMPT,
      defaultSystemPrompt: DEFAULT_SYSTEM_PROMPT,
      customPrompt: current.systemPrompt !== null,
      model: current.model,
      limits: { maxTextChars, maxPromptChars },
    }
  }

  /** Confirm a pinned model is currently listed, using isModelInCatalog when present. */
  async function verifyModel(provider, model) {
    try {
      if (typeof ctx.llm.isModelInCatalog === 'function') {
        return (await ctx.llm.isModelInCatalog(provider, model)) === true
      }
      if (typeof ctx.llm.listModels === 'function') {
        const listed = await ctx.llm.listModels(provider)
        return Array.isArray(listed) && listed.some((entry) => isRecord(entry) && entry.id === model)
      }
    } catch (error) {
      logGeneric(ctx, 'model availability check failed', error)
      throw new SettingsError(
        'Could not verify the model because its provider\'s model list failed to load. Try again.',
        'catalog-error',
      )
    }
    // Without either catalog API there is nothing to verify against.
    throw new SettingsError(
      'Could not verify the model because its provider\'s model list is unavailable. Try again.',
      'catalog-error',
    )
  }

  /**
   * Confirm a model for an enhancement and resolve its display name.
   * One catalog read supplies both membership and name.
   * @returns {Promise<{status: 'ok', name: string}|{status: 'missing'}|{status: 'error'}>}
   */
  async function lookupModel(provider, model) {
    try {
      if (typeof ctx.llm.listModels === 'function') {
        const listed = await ctx.llm.listModels(provider)
        if (!Array.isArray(listed)) return { status: 'error' }
        const found = listed.find((entry) => isRecord(entry) && entry.id === model)
        if (found === undefined) return { status: 'missing' }
        return {
          status: 'ok',
          name: typeof found.name === 'string' && found.name.trim().length > 0 ? found.name : model,
        }
      }
      if (typeof ctx.llm.isModelInCatalog === 'function') {
        return (await ctx.llm.isModelInCatalog(provider, model)) === true
          ? { status: 'ok', name: model }
          : { status: 'missing' }
      }
    } catch (error) {
      logGeneric(ctx, 'model lookup failed', error)
      if (error?.code === 'NO_ADAPTER' || error?.code === 'UNKNOWN_MODEL') return { status: 'missing' }
      return { status: 'error' }
    }
    return { status: 'error' }
  }

  async function handleSettings(req, res) {
    if (req.method === 'GET') {
      sendJson(res, 200, settingsPayload())
      return
    }
    if (req.method !== 'PUT') {
      sendJson(res, 405, { ok: false, error: 'method-not-allowed' }, { Allow: 'GET, PUT' })
      return
    }
    const body = await readJsonBody(req, MAX_BODY_BYTES)
    if (!isRecord(body)) {
      sendJson(res, 400, { ok: false, error: 'invalid-body', message: 'Send a JSON object.' })
      return
    }
    for (const key of Object.keys(body)) {
      if (key !== 'systemPrompt' && key !== 'model') {
        sendJson(res, 400, {
          ok: false,
          error: 'unknown-field',
          message: 'Unknown setting field. Only "systemPrompt" and "model" can be changed.',
        })
        return
      }
    }
    const patch = {}
    if (Object.prototype.hasOwnProperty.call(body, 'systemPrompt')) patch.systemPrompt = body.systemPrompt
    if (Object.prototype.hasOwnProperty.call(body, 'model')) patch.model = body.model
    if (Object.keys(patch).length > 0) {
      await store.update(patch, { verifyModel })
    }
    sendJson(res, 200, settingsPayload())
  }

  async function handleModels(req, res) {
    if (req.method !== 'GET') {
      sendJson(res, 405, { ok: false, error: 'method-not-allowed' }, { Allow: 'GET' })
      return
    }
    let providers
    try {
      providers = ctx.llm.listProviders()
    } catch (error) {
      logGeneric(ctx, 'model catalog listing failed', error)
      sendJson(res, 500, { ok: false, error: 'catalog-error', message: 'Could not load the model list. Try again.' })
      return
    }
    if (!Array.isArray(providers)) providers = []
    const groups = []
    const failures = []
    const seenProviders = new Set()
    for (const provider of providers) {
      if (!isRecord(provider) || typeof provider.id !== 'string' || provider.id.length === 0) continue
      if (seenProviders.has(provider.id)) continue
      seenProviders.add(provider.id)
      const id = provider.id
      const name = typeof provider.name === 'string' && provider.name.trim().length > 0 ? provider.name : id
      try {
        const models = await ctx.llm.listModels(id)
        if (!Array.isArray(models)) throw new Error('invalid model list')
        groups.push({ id, name, models: sanitizeModels(models) })
      } catch (error) {
        logGeneric(ctx, 'provider model list failed', error)
        failures.push({ provider: id, name, message: 'Could not load models from this provider.' })
      }
    }
    sendJson(res, 200, { ok: true, groups, failures })
  }

  async function handleEnhance(req, res) {
    if (req.method !== 'POST') {
      sendJson(res, 405, { ok: false, error: 'method-not-allowed' }, { Allow: 'POST' })
      return
    }
    const body = await readJsonBody(req, MAX_BODY_BYTES)
    if (!isRecord(body)) {
      sendJson(res, 400, { ok: false, error: 'invalid-body', message: 'Send a JSON object.' })
      return
    }
    if (typeof body.text !== 'string') {
      sendJson(res, 400, { ok: false, error: 'invalid-text', message: 'The draft must be text.' })
      return
    }
    const draft = body.text
    if (draft.trim().length === 0) {
      sendJson(res, 400, { ok: false, error: 'empty-text', message: 'Type a draft to enhance first.' })
      return
    }
    if (draft.length > maxTextChars) {
      sendJson(res, 413, {
        ok: false,
        error: 'text-too-long',
        message: `The draft is too long (max ${maxTextChars} characters).`,
      })
      return
    }
    const parsedSelection = parseChatSelection(body.chatSelection)
    if ('error' in parsedSelection) {
      sendJson(res, 400, {
        ok: false,
        error: 'invalid-selection',
        message: 'The chat model selection is invalid. Try again from the chat composer.',
      })
      return
    }
    const parsedHistory = parseHistory(body.history)
    if ('error' in parsedHistory) {
      sendJson(res, 400, {
        ok: false,
        error: 'invalid-history',
        message: 'The recent chat context is invalid. Try again from the chat composer.',
      })
      return
    }

    const pinned = store.snapshot().model
    const chosen = pinned !== null
      ? { provider: pinned.provider, model: pinned.model }
      : parsedSelection.selection
    if (chosen === undefined) {
      sendJson(res, 409, {
        ok: false,
        error: 'model-unavailable',
        message: 'No model is selected. Choose a model in the chat, or pin one on the Prompt Enhancer page.',
      })
      return
    }
    let callConfig = {
      provider: chosen.provider,
      model: chosen.model,
      ...(chosen.reasoningEffort === undefined ? {} : { reasoningEffort: chosen.reasoningEffort }),
    }
    const pinnedChosen = pinned !== null
    const unavailableMessage = pinnedChosen
      ? 'The pinned model is not available in the current model list. Choose another model on the Prompt Enhancer page or reset it to the chat model, then try again.'
      : 'The chat model is not available in the current model list. Choose another model in the chat, then try again.'
    const reasoningMessage = 'The reasoning effort chosen in chat is not supported by that model. Choose another reasoning effort or model in the chat, then try again.'

    // A response close before it ends means the client went away. (A request's
    // own `close` fires after its body is received even on a normal call, so it
    // cannot be used for cancellation; `aborted` covers premature request ends.)
    const controller = new AbortController()
    let clientGone = false
    const cancel = () => {
      if (res.writableEnded || clientGone) return
      clientGone = true
      controller.abort(new Error('client disconnected'))
    }
    const onResponseClose = () => cancel()
    const onRequestAborted = () => cancel()
    res.on('close', onResponseClose)
    req.on('aborted', onRequestAborted)

    try {
      const found = await lookupModel(callConfig.provider, callConfig.model)
      if (clientGone || controller.signal.aborted) return
      if (found.status === 'error') {
        sendJson(res, 502, {
          ok: false,
          error: 'catalog-error',
          message: 'Could not verify the selected model because its provider\'s model list failed to load. Try again.',
        })
        return
      }
      if (found.status === 'missing') {
        sendJson(res, 409, { ok: false, error: 'model-unavailable', message: unavailableMessage })
        return
      }

      let call
      try {
        call = await ctx.llm.prepareCall(callConfig, controller.signal)
      } catch (error) {
        if (clientGone || controller.signal.aborted) return
        logGeneric(ctx, 'model preparation failed', error)
        if (error?.code !== 'UNSUPPORTED_REASONING_EFFORT' || callConfig.reasoningEffort === undefined) {
          sendJson(res, 409, { ok: false, error: 'model-unavailable', message: unavailableMessage })
          return
        }
        // The chat selection can retain an effort that the current model no
        // longer advertises. The rewrite does not need it: retry once at the
        // model's own default instead of failing the whole enhancement.
        logGeneric(ctx, 'reasoning effort unsupported; retrying with the model default', error)
        callConfig = { provider: callConfig.provider, model: callConfig.model }
        try {
          call = await ctx.llm.prepareCall(callConfig, controller.signal)
        } catch (retryError) {
          if (clientGone || controller.signal.aborted) return
          logGeneric(ctx, 'model preparation failed', retryError)
          sendJson(res, 409, {
            ok: false,
            error: 'model-unavailable',
            message: retryError?.code === 'UNSUPPORTED_REASONING_EFFORT' ? reasoningMessage : unavailableMessage,
          })
          return
        }
      }
      if (clientGone || controller.signal.aborted) return

      const effectivePrompt = store.snapshot().systemPrompt ?? DEFAULT_SYSTEM_PROMPT
      const promptInput = formatEnhancementInput(draft, parsedHistory.history)
      const messages = [{ role: 'user', content: [{ type: 'text', text: promptInput }] }]
      let raw = ''
      let finishReason
      let tooLong = false
      let streamFailed = false
      let streamFailureCode
      try {
        for await (const chunk of call.stream({
          ...call.config,
          messages,
          system: effectivePrompt,
          signal: controller.signal,
          sessionId: ROUTING_SESSION_ID,
        })) {
          if (clientGone) break
          if (chunk?.type === 'text-delta' && typeof chunk.text === 'string') {
            raw += chunk.text
            if (raw.length > maxOutputChars) {
              tooLong = true
              controller.abort()
              break
            }
          } else if (chunk?.type === 'finish') {
            finishReason = chunk.reason
          }
        }
      } catch (error) {
        if (!clientGone && !tooLong) {
          logGeneric(ctx, 'enhancement stream failed', error)
          streamFailed = true
          streamFailureCode = error?.code
        }
      }
      if (clientGone) return
      if (tooLong) {
        sendJson(res, 502, {
          ok: false,
          error: 'output-too-long',
          message: 'The enhanced prompt is too long. Try a shorter draft.',
        })
        return
      }
      if (streamFailed) {
        sendJson(res, 502, {
          ok: false,
          error: 'enhancement-failed',
          message: enhancementFailureMessage(streamFailureCode) ?? DEFAULT_ENHANCE_FAILED,
        })
        return
      }
      if (finishReason === undefined) {
        sendJson(res, 502, { ok: false, error: 'incomplete', message: 'The enhancement ended unexpectedly. Try again.' })
        return
      }
      if (finishReason.kind !== 'stop') {
        if (finishReason.kind === 'error' || finishReason.kind === 'aborted') {
          logGeneric(ctx, 'enhancement finished with an error', finishReason.failure)
        }
        if (finishReason.kind === 'max-tokens') {
          sendJson(res, 502, {
            ok: false,
            error: 'output-incomplete',
            message: 'The enhanced prompt was cut off at the model\'s length limit. Try again or shorten the draft.',
          })
        } else if (finishReason.kind === 'tool-calls') {
          sendJson(res, 502, {
            ok: false,
            error: 'enhancement-failed',
            message: 'The model returned a tool call instead of an enhanced prompt. Try again or choose another model.',
          })
        } else {
          sendJson(res, 502, {
            ok: false,
            error: 'enhancement-failed',
            message: enhancementFailureMessage(finishReason.failure?.code) ?? DEFAULT_ENHANCE_FAILED,
          })
        }
        return
      }
      const enhancedText = raw.trim()
      if (enhancedText.length === 0) {
        sendJson(res, 502, { ok: false, error: 'empty-output', message: 'The model returned an empty prompt. Try again.' })
        return
      }
      sendJson(res, 200, {
        ok: true,
        enhancedText,
        model: { provider: callConfig.provider, model: callConfig.model, name: found.name },
      })
    } finally {
      res.off('close', onResponseClose)
      req.off('aborted', onRequestAborted)
    }
  }

  async function route(req, res) {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (!url.pathname.startsWith(ROUTE_PREFIX)) {
      sendJson(res, 404, { ok: false, error: 'not-found', message: 'Not found.' })
      return
    }
    const rest = url.pathname.slice(ROUTE_PREFIX.length).replace(/^\/+|\/+$/g, '')
    if (rest === 'settings') {
      await handleSettings(req, res)
      return
    }
    if (rest === 'models') {
      await handleModels(req, res)
      return
    }
    if (rest === 'enhance') {
      await handleEnhance(req, res)
      return
    }
    sendJson(res, 404, { ok: false, error: 'not-found', message: 'Not found.' })
  }

  async function handle(req, res, peer) {
    if (peer?.principal?.kind !== 'owner') {
      sendJson(res, 403, {
        ok: false,
        error: 'owner-only',
        message: 'Prompt Enhancer and its API are available only to the owner of this DSH Host.',
      })
      return
    }
    try {
      await route(req, res)
    } catch (error) {
      if (res.writableEnded) return
      if (error?.code === 'body-too-large') {
        sendJson(res, 413, { ok: false, error: 'body-too-large', message: 'The request is too large.' })
        return
      }
      if (error?.code === 'invalid-json') {
        sendJson(res, 400, { ok: false, error: 'invalid-json', message: 'The request body must be JSON.' })
        return
      }
      if (error instanceof SettingsError) {
        if (error.code === 'storage-error') {
          logGeneric(ctx, 'settings update failed', error)
          sendJson(res, 500, { ok: false, error: 'storage-error', message: 'Could not save the settings. Try again.' })
          return
        }
        if (error.code === 'catalog-error') {
          sendJson(res, 502, { ok: false, error: 'catalog-error', message: error.message })
          return
        }
        sendJson(res, 400, { ok: false, error: error.code, message: error.message })
        return
      }
      logGeneric(ctx, 'request failed', error)
      sendJson(res, 500, { ok: false, error: 'server-error', message: 'Something went wrong. Try again.' })
    }
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: ROUTE_PREFIX,
    handler: handle,
  }), 'dsh-prompt-enhancer: API routes')
}
