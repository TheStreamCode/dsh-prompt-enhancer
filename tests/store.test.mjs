import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'

const storeMod = await import('../lib/store.js')
const promptMod = await import('../lib/prompt.js')

assert.equal(storeMod.SETTINGS_VERSION, 1)
assert.equal(promptMod.DEFAULT_MAX_TEXT_CHARS, 20000)
assert.equal(promptMod.DEFAULT_MAX_PROMPT_CHARS, 12000)
assert.equal(promptMod.DEFAULT_MAX_OUTPUT_CHARS, 40000)
assert.equal(promptMod.MAX_BODY_BYTES, 128 * 1024)

const dir = mkdtempSync(join(tmpdir(), 'dsh-prompt-enhancer-store-'))
const file = join(dir, 'nested', 'dsh-prompt-enhancer.json')
const maxPromptChars = 60
let clock = 1_700_000_000_000
const now = () => clock++

const isCode = (code) => (error) => error instanceof storeMod.SettingsError && error.code === code

try {
  // ---- defaults, snapshot isolation, prompt persistence ----
  const store = storeMod.createSettingsStore({ file, maxPromptChars, now })
  assert.deepEqual(store.snapshot(), { systemPrompt: null, model: null })
  assert.equal(existsSync(file), false, 'reading defaults does not create a file')

  const first = await store.update({ systemPrompt: '  Be concise and clear.  ' })
  assert.deepEqual(first, { systemPrompt: 'Be concise and clear.', model: null })
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {
    version: 1,
    systemPrompt: 'Be concise and clear.',
    model: null,
  })
  assert.equal(first.model, null)
  first.systemPrompt = 'mutated copy'
  assert.equal(store.snapshot().systemPrompt, 'Be concise and clear.', 'snapshots are copies')

  // ---- model patch is checked before it is stored ----
  const checks = []
  const withModel = await store.update(
    { model: { provider: ' alpha ', model: ' one ' } },
    { verifyModel: async (provider, model) => { checks.push([provider, model]); return true } },
  )
  assert.deepEqual(checks, [['alpha', 'one']])
  assert.deepEqual(withModel, {
    systemPrompt: 'Be concise and clear.',
    model: { provider: 'alpha', model: 'one' },
  })
  assert.deepEqual(store.snapshot().model, { provider: 'alpha', model: 'one' })

  await assert.rejects(
    store.update({ model: { provider: 'alpha', model: 'two' } }, { verifyModel: () => false }),
    isCode('model-unavailable'),
  )
  await assert.rejects(
    store.update({ model: { provider: 'alpha', model: 'two' } }, { verifyModel: () => { throw new Error('catalog failed') } }),
    isCode('model-unavailable'),
  )
  await assert.rejects(
    store.update({ model: { provider: 'alpha', model: 'two' } }, {
      verifyModel: () => { throw new storeMod.SettingsError('catalog unavailable', 'catalog-error') },
    }),
    isCode('catalog-error'),
    'a SettingsError from verification keeps its precise catalog code',
  )
  assert.deepEqual(store.snapshot(), withModel, 'a rejected model leaves the store unchanged')
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).model, { provider: 'alpha', model: 'one' })

  // ---- partial resets keep the other field ----
  const resetPrompt = await store.update({ systemPrompt: null })
  assert.deepEqual(resetPrompt, { systemPrompt: null, model: { provider: 'alpha', model: 'one' } })
  await store.update({ systemPrompt: 'Custom again.' })
  const resetModel = await store.update({ model: null })
  assert.deepEqual(resetModel, { systemPrompt: 'Custom again.', model: null })
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).model, null)
  const unchanged = await store.update({})
  assert.deepEqual(unchanged, resetModel)
  const both = await store.update(
    { systemPrompt: 'Both fields.', model: { provider: 'beta', model: 'two' } },
    { verifyModel: () => true },
  )
  assert.deepEqual(both, {
    systemPrompt: 'Both fields.',
    model: { provider: 'beta', model: 'two' },
  })

  // ---- invalid patches are rejected before any write ----
  const beforeInvalid = store.snapshot()
  for (const patch of [null, [], 'text', 7]) {
    await assert.rejects(store.update(patch), isCode('invalid-patch'))
  }
  await assert.rejects(store.update({ temperature: 0.2 }), isCode('unknown-field'))
  await assert.rejects(store.update({ systemPrompt: '   ' }), isCode('invalid-prompt'))
  await assert.rejects(store.update({ systemPrompt: '' }), isCode('invalid-prompt'))
  await assert.rejects(store.update({ systemPrompt: 5 }), isCode('invalid-prompt'))
  await assert.rejects(store.update({ systemPrompt: 'x'.repeat(maxPromptChars + 1) }), isCode('prompt-too-long'))
  for (const model of [false, 'alpha/one', [], {}, { provider: 'alpha' }, { model: 'one' }, { provider: '', model: 'one' }, { provider: 'alpha', model: '   ' }, { provider: 1, model: 'one' }, { provider: 'alpha', model: 'one', extra: true }]) {
    await assert.rejects(store.update({ model }), isCode('invalid-model'))
  }
  assert.deepEqual(store.snapshot(), beforeInvalid, 'invalid patches never change the snapshot')
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { version: 1, ...beforeInvalid })

  // ---- reload from disk ----
  const reloaded = storeMod.createSettingsStore({ file, maxPromptChars, now })
  assert.deepEqual(reloaded.snapshot(), beforeInvalid)

  // ---- concurrent writes are serialized and apply to the latest state ----
  const concurrentFile = join(dir, 'concurrent.json')
  const concurrent = storeMod.createSettingsStore({ file: concurrentFile, maxPromptChars, now })
  await Promise.all([
    concurrent.update({ systemPrompt: 'Concurrent prompt.' }),
    concurrent.update(
      { model: { provider: 'p', model: 'm' } },
      { verifyModel: async () => { await new Promise((resolve) => setTimeout(resolve, 5)); return true } },
    ),
  ])
  assert.deepEqual(concurrent.snapshot(), {
    systemPrompt: 'Concurrent prompt.',
    model: { provider: 'p', model: 'm' },
  })
  await Promise.all([
    concurrent.update({ systemPrompt: 'A' }),
    concurrent.update({ systemPrompt: 'B' }),
    concurrent.update({ systemPrompt: 'C' }),
  ])
  assert.deepEqual(JSON.parse(readFileSync(concurrentFile, 'utf8')), {
    version: 1,
    systemPrompt: 'C',
    model: { provider: 'p', model: 'm' },
  })
  assert.equal(readdirSync(dir).some((name) => name.endsWith('.tmp')), false, 'temporary files are cleaned up')

  // ---- valid minimal and complete files ----
  const minimalFile = join(dir, 'minimal.json')
  writeFileSync(minimalFile, JSON.stringify({ version: 1 }), 'utf8')
  const minimal = storeMod.createSettingsStore({ file: minimalFile, maxPromptChars, now })
  assert.deepEqual(minimal.snapshot(), { systemPrompt: null, model: null })
  assert.equal(existsSync(minimalFile), true, 'a valid minimal file is kept')

  const loadedFile = join(dir, 'loaded.json')
  writeFileSync(loadedFile, JSON.stringify({
    version: 1,
    systemPrompt: '  Loaded prompt.  ',
    model: { provider: 'p', model: 'm' },
  }), 'utf8')
  const loaded = storeMod.createSettingsStore({ file: loadedFile, maxPromptChars, now })
  assert.deepEqual(loaded.snapshot(), { systemPrompt: 'Loaded prompt.', model: { provider: 'p', model: 'm' } })

  // ---- corrupt files are quarantined and never rewritten in place ----
  const badFile = join(dir, 'bad.json')
  const badRaw = '{"version":1,"systemPrompt":"CORRUPT-SECRET-MARKER",'
  writeFileSync(badFile, badRaw, 'utf8')
  const warnings = []
  const recovered = storeMod.createSettingsStore({
    file: badFile,
    maxPromptChars,
    now,
    logger: { warn: (message) => warnings.push(String(message)) },
  })
  assert.deepEqual(recovered.snapshot(), { systemPrompt: null, model: null })
  assert.equal(existsSync(badFile), false)
  const backups = readdirSync(dir).filter((name) => name.startsWith('bad.json.corrupt-'))
  assert.equal(backups.length, 1)
  assert.match(backups[0], /^bad\.json\.corrupt-\d+\.json$/)
  assert.equal(readFileSync(join(dir, backups[0]), 'utf8'), badRaw)
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /^dsh-prompt-enhancer: /)
  assert.equal(warnings[0].includes('CORRUPT-SECRET-MARKER'), false, 'corrupt content is never logged')
  await recovered.update({ systemPrompt: 'Fresh start.' })
  assert.deepEqual(JSON.parse(readFileSync(badFile, 'utf8')), {
    version: 1,
    systemPrompt: 'Fresh start.',
    model: null,
  })

  const invalidFiles = {
    'wrong-version.json': JSON.stringify({ version: 2, systemPrompt: null, model: null }),
    'empty-prompt.json': JSON.stringify({ version: 1, systemPrompt: '   ', model: null }),
    'long-prompt.json': JSON.stringify({ version: 1, systemPrompt: 'x'.repeat(maxPromptChars + 1), model: null }),
    'bad-model.json': JSON.stringify({ version: 1, systemPrompt: 'LEAK-ME-NOT', model: { provider: 'x' } }),
    'extra-key.json': JSON.stringify({ version: 1, systemPrompt: null, model: null, extra: true }),
    'not-json.txt': 'not json at all',
  }
  for (const [name, raw] of Object.entries(invalidFiles)) {
    const brokenFile = join(dir, name)
    writeFileSync(brokenFile, raw, 'utf8')
    const lines = []
    const broken = storeMod.createSettingsStore({
      file: brokenFile,
      maxPromptChars,
      now,
      logger: { warn: (message) => lines.push(String(message)) },
    })
    assert.deepEqual(broken.snapshot(), { systemPrompt: null, model: null }, `${name} falls back to defaults`)
    assert.equal(existsSync(brokenFile), false, `${name} is moved aside`)
    assert.ok(readdirSync(dir).some((entry) => entry.startsWith(`${name}.corrupt-`)), `${name} has a quarantine copy`)
    assert.equal(lines.some((line) => line.includes('LEAK-ME-NOT')), false, `${name} does not log file contents`)
  }

  // ---- a path that exists but cannot be read is quarantined, not fatal ----
  const unreadableFile = join(dir, 'unreadable.json')
  mkdirSync(unreadableFile)
  const unreadableWarnings = []
  const recoveredUnreadable = storeMod.createSettingsStore({
    file: unreadableFile,
    maxPromptChars,
    now,
    logger: { warn: (message) => unreadableWarnings.push(String(message)) },
  })
  assert.deepEqual(recoveredUnreadable.snapshot(), { systemPrompt: null, model: null })
  assert.equal(existsSync(unreadableFile), false, 'the unreadable path is moved aside')
  const unreadableBackups = readdirSync(dir).filter((name) => name.startsWith('unreadable.json.corrupt-'))
  assert.equal(unreadableBackups.length, 1)
  assert.equal(statSync(join(dir, unreadableBackups[0])).isDirectory(), true)
  assert.equal(unreadableWarnings.length, 1)
  assert.match(unreadableWarnings[0], /^dsh-prompt-enhancer: /)
  assert.match(unreadableWarnings[0], /settings file was unreadable/i)
  await recoveredUnreadable.update({ systemPrompt: 'Fresh after unreadable.' })
  assert.deepEqual(JSON.parse(readFileSync(unreadableFile, 'utf8')), {
    version: 1,
    systemPrompt: 'Fresh after unreadable.',
    model: null,
  })

  // ---- a same-millisecond quarantine collision picks a fresh suffix ----
  const fixed = 1_800_000_000_000
  const collideFile = join(dir, 'collide.json')
  const firstBackup = join(dir, `collide.json.corrupt-${fixed}.json`)
  writeFileSync(firstBackup, 'earlier backup', 'utf8')
  writeFileSync(collideFile, '{', 'utf8')
  storeMod.createSettingsStore({ file: collideFile, maxPromptChars, now: () => fixed })
  assert.equal(readFileSync(firstBackup, 'utf8'), 'earlier backup', 'an existing quarantine file is not overwritten')
  assert.equal(existsSync(join(dir, `collide.json.corrupt-${fixed + 1}.json`)), true)
  assert.equal(existsSync(collideFile), false)

  // ---- interface errors ----
  assert.throws(() => storeMod.createSettingsStore({}), /file is required/)
  assert.throws(() => storeMod.normalizeSettingsPatch(null), isCode('invalid-patch'))
  assert.equal(basename(file), 'dsh-prompt-enhancer.json')
  assert.equal(basename(dirname(file)), 'nested')

  console.log('prompt-enhancer store tests: all assertions passed')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
