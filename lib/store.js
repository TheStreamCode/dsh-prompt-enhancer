/**
 * Prompt Enhancer settings store.
 *
 * One small JSON file under $DSH_HOME/storages keeps the custom system prompt
 * and the optional pinned model. The file is read once, cached in memory, and
 * replaced atomically on every write. Writes are serialized in-process.
 * An unreadable or invalid file is moved aside with a `.corrupt-<timestamp>.json`
 * suffix instead of being overwritten.
 */

import { existsSync, mkdirSync, readFileSync, renameSync } from 'node:fs'
import { mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { randomBytes } from 'node:crypto'
import { DEFAULT_MAX_PROMPT_CHARS } from './prompt.js'

export const SETTINGS_VERSION = 1

/** A settings validation or persistence failure with a safe, stable code. */
export class SettingsError extends Error {
  /**
   * @param {string} message - Safe explanation for the owner.
   * @param {'invalid-patch'|'unknown-field'|'invalid-prompt'|'prompt-too-long'|'invalid-model'|'model-unavailable'|'catalog-error'|'storage-error'} code
   */
  constructor(message, code = 'invalid-patch') {
    super(message)
    this.name = 'SettingsError'
    this.code = code
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function trimmedString(value) {
  return typeof value === 'string' ? value.trim() : ''
}

function validModel(value) {
  if (!isPlainObject(value)) return undefined
  for (const key of Object.keys(value)) {
    if (key !== 'provider' && key !== 'model') return undefined
  }
  const provider = trimmedString(value.provider)
  const model = trimmedString(value.model)
  if (provider.length === 0 || model.length === 0) return undefined
  return { provider, model }
}

/**
 * Validate a partial settings patch before it touches the stored state.
 * Only present fields are returned. Outer whitespace is trimmed from the
 * prompt and from the provider/model ids.
 * @param {unknown} patch - Candidate patch from a PUT body.
 * @param {number} [maxPromptChars] - Maximum custom system prompt characters.
 * @returns {{systemPrompt?: string|null, model?: {provider: string, model: string}|null}}
 * @throws {SettingsError} when a field is unknown or invalid.
 */
export function normalizeSettingsPatch(patch, maxPromptChars = DEFAULT_MAX_PROMPT_CHARS) {
  if (!isPlainObject(patch)) {
    throw new SettingsError('Send a JSON object.', 'invalid-patch')
  }
  for (const key of Object.keys(patch)) {
    if (key !== 'systemPrompt' && key !== 'model') {
      throw new SettingsError('Unknown setting field. Only "systemPrompt" and "model" can be changed.', 'unknown-field')
    }
  }
  const normalized = {}
  if (Object.prototype.hasOwnProperty.call(patch, 'systemPrompt')) {
    const value = patch.systemPrompt
    if (value === null) {
      normalized.systemPrompt = null
    } else if (typeof value === 'string') {
      const prompt = value.trim()
      if (prompt.length === 0) {
        throw new SettingsError('The system prompt cannot be empty. Use Restore default to clear it.', 'invalid-prompt')
      }
      if (prompt.length > maxPromptChars) {
        throw new SettingsError(`The system prompt is too long (max ${maxPromptChars} characters).`, 'prompt-too-long')
      }
      normalized.systemPrompt = prompt
    } else {
      throw new SettingsError('The system prompt must be a string or null.', 'invalid-prompt')
    }
  }
  if (Object.prototype.hasOwnProperty.call(patch, 'model')) {
    const value = patch.model
    if (value === null) {
      normalized.model = null
    } else {
      const model = validModel(value)
      if (model === undefined) {
        throw new SettingsError('The model must be null or an object with non-empty "provider" and "model" strings.', 'invalid-model')
      }
      normalized.model = model
    }
  }
  return normalized
}

/**
 * Validate one complete on-disk settings document.
 * Missing systemPrompt/model keys mean the default / follow-chat state.
 * @param {unknown} data - Parsed JSON.
 * @param {number} [maxPromptChars] - Maximum accepted custom prompt length.
 * @returns {{systemPrompt: string|null, model: {provider: string, model: string}|null}|undefined}
 */
export function validateStoredSettings(data, maxPromptChars = DEFAULT_MAX_PROMPT_CHARS) {
  if (!isPlainObject(data) || data.version !== SETTINGS_VERSION) return undefined
  for (const key of Object.keys(data)) {
    if (key !== 'version' && key !== 'systemPrompt' && key !== 'model') return undefined
  }
  let systemPrompt = null
  if (data.systemPrompt !== undefined && data.systemPrompt !== null) {
    if (typeof data.systemPrompt !== 'string') return undefined
    const prompt = data.systemPrompt.trim()
    if (prompt.length === 0 || prompt.length > maxPromptChars) return undefined
    systemPrompt = prompt
  }
  let model = null
  if (data.model !== undefined && data.model !== null) {
    model = validModel(data.model)
    if (model === undefined) return undefined
  }
  return { systemPrompt, model }
}

/**
 * Create the settings store for one Host process.
 * @param {object} options - file path, prompt limit, clock, and logger.
 */
export function createSettingsStore(options = {}) {
  const file = options.file
  if (typeof file !== 'string' || file.length === 0) throw new Error('createSettingsStore: file is required')
  const maxPromptChars = Number.isInteger(options.maxPromptChars) && options.maxPromptChars > 0
    ? options.maxPromptChars
    : DEFAULT_MAX_PROMPT_CHARS
  const now = typeof options.now === 'function' ? options.now : Date.now
  const logger = options.logger
  let state = load()
  let tail = Promise.resolve()

  function quarantine() {
    try {
      mkdirSync(dirname(file), { recursive: true })
      let stamp = Number(now())
      if (!Number.isFinite(stamp)) stamp = Date.now()
      let backup = `${file}.corrupt-${stamp}.json`
      while (existsSync(backup)) {
        stamp += 1
        backup = `${file}.corrupt-${stamp}.json`
      }
      renameSync(file, backup)
      try {
        logger?.warn?.('dsh-prompt-enhancer: settings file was unreadable; quarantined the corrupt copy and started with defaults')
      } catch {
        // Logging must never prevent recovery.
      }
    } catch {
      try {
        logger?.warn?.('dsh-prompt-enhancer: settings file was unreadable and could not be quarantined; started with defaults')
      } catch {
        // Logging must never prevent recovery.
      }
    }
  }

  function load() {
    let raw
    try {
      raw = readFileSync(file, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') return { systemPrompt: null, model: null }
      // The path exists but cannot be read (permissions, a directory, a lock).
      // Quarantine it when possible and start from defaults instead of failing
      // activation; quarantine reports the failure without logging its cause.
      quarantine()
      return { systemPrompt: null, model: null }
    }
    try {
      const parsed = validateStoredSettings(JSON.parse(raw), maxPromptChars)
      if (parsed === undefined) throw new Error('unsupported settings format')
      return parsed
    } catch {
      quarantine()
      return { systemPrompt: null, model: null }
    }
  }

  function snapshot() {
    return {
      systemPrompt: state.systemPrompt,
      model: state.model === null ? null : { provider: state.model.provider, model: state.model.model },
    }
  }

  async function persist(next) {
    await mkdir(dirname(file), { recursive: true })
    const temporary = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
    try {
      const body = { version: SETTINGS_VERSION, systemPrompt: next.systemPrompt, model: next.model }
      await writeFile(temporary, `${JSON.stringify(body, null, 2)}\n`, 'utf8')
      await rename(temporary, file)
    } catch (error) {
      await unlink(temporary).catch(() => {})
      throw error
    }
  }

  function enqueue(work) {
    const run = tail.then(work, work)
    tail = run.then(() => undefined, () => undefined)
    return run
  }

  /**
   * Apply a partial settings change. Validation runs first; the file is written
   * atomically before the in-memory snapshot changes. When a non-null model is
   * part of the patch, `options.verifyModel(provider, model)` must confirm it.
   * @param {object} patch - Partial {systemPrompt?, model?}.
   * @param {{verifyModel?: (provider: string, model: string) => Promise<boolean>|boolean}} [options]
   * @returns {Promise<{systemPrompt: string|null, model: {provider: string, model: string}|null}>}
   */
  async function update(patch, updateOptions = {}) {
    const normalized = normalizeSettingsPatch(patch, maxPromptChars)
    return enqueue(async () => {
      const next = {
        systemPrompt: Object.prototype.hasOwnProperty.call(normalized, 'systemPrompt') ? normalized.systemPrompt : state.systemPrompt,
        model: Object.prototype.hasOwnProperty.call(normalized, 'model') ? normalized.model : state.model,
      }
      if (normalized.model !== undefined && normalized.model !== null && typeof updateOptions.verifyModel === 'function') {
        let available = false
        try {
          available = (await updateOptions.verifyModel(normalized.model.provider, normalized.model.model)) === true
        } catch (error) {
          // A model-list failure is not proof that the model is unavailable.
          // Only an explicit verification error carries a more precise code.
          if (error instanceof SettingsError) throw error
          available = false
        }
        if (!available) {
          throw new SettingsError('That model is not available in the current model list. Choose another model.', 'model-unavailable')
        }
      }
      try {
        await persist(next)
      } catch {
        throw new SettingsError('Could not save the settings. Try again.', 'storage-error')
      }
      state = next
      return snapshot()
    })
  }

  return {
    file,
    snapshot,
    update,
  }
}
