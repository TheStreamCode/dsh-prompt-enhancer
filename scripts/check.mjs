import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n')
const pkg = JSON.parse(read('package.json'))
const REPO = 'TheStreamCode/dsh-prompt-enhancer'

assert.equal(pkg.name, '@thestreamcode/dsh-prompt-enhancer')
assert.match(pkg.version, /^\d+\.\d+\.\d+$/, 'package version is semver')
assert.ok(read('CHANGELOG.md').includes(`## [${pkg.version}]`), 'the changelog documents this version')
assert.equal(pkg.type, 'module')
assert.equal(pkg.license, 'MIT')
assert.equal(pkg.author, 'Michael Gasperini')
assert.equal('private' in pkg, false, 'publishable package')
assert.equal(pkg.engines?.dsh, '^0.4.0-rc.1')
assert.equal(pkg.engines?.node, '>=24')
assert.equal(pkg.publishConfig?.access, 'public')
assert.equal(pkg.repository?.url, `git+https://github.com/${REPO}.git`)
assert.equal(pkg.bugs?.url, `https://github.com/${REPO}/issues`)
assert.equal(pkg.homepage, `https://github.com/${REPO}#readme`)
assert.equal(pkg.scripts?.test, 'node --test')
assert.equal(pkg.scripts?.check, 'node scripts/check.mjs')
assert.equal(pkg.scripts?.validate, 'node scripts/check.mjs && node --test')
assert.equal('dependencies' in pkg, false, 'no runtime dependencies')
assert.equal('optionalDependencies' in pkg, false)
assert.equal(pkg.keywords?.includes('dsh-plugin'), true)
assert.equal(pkg.keywords?.includes('prompt-enhancer'), true)

assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
assert.equal(pkg.dsh?.client?.platform, 'web')
assert.equal(pkg.dsh?.client?.immediately, undefined, 'client bundle is not stage-one prefetched')
for (const dependency of [
  '@deepseek-ai/dsh-client-ui-renderer',
  '@deepseek-ai/dsh-client-ui-layout',
  '@deepseek-ai/dsh-client-ui-sidebar',
  '@deepseek-ai/dsh-client-ui-conversation',
  '@deepseek-ai/dsh-client-ui-chat',
  '@deepseek-ai/dsh-client-ui-model-selection',
]) {
  assert.ok(pkg.dsh.client.inject.includes(dependency), `client inject includes ${dependency}`)
}

for (const [subpath, target] of Object.entries({
  '.': './index.js',
  './client': './client.js',
  './locale/*.json': './locale/*.json',
  './icon': './icon.svg',
  './package.json': './package.json',
})) {
  assert.equal(pkg.exports?.[subpath], target, `export ${subpath}`)
}
for (const [subpath, target] of Object.entries(pkg.exports)) {
  if (subpath.includes('*')) {
    const dir = path.dirname(target)
    assert.ok(existsSync(path.join(ROOT, dir)), `export directory ${dir}`)
    assert.ok(readdirSync(path.join(ROOT, dir)).some((name) => name.endsWith(path.extname(target))), `export files for ${subpath}`)
  } else {
    assert.ok(existsSync(path.join(ROOT, target)), `export ${subpath} -> ${target}`)
  }
}

const requiredFiles = [
  'index.js', 'client.js', 'lib/prompt.js', 'lib/store.js', 'cordis.patch.yml', 'icon.svg', 'locale/en.json',
  'README.md', 'LICENSE', 'CONTRIBUTING.md', 'SECURITY.md', 'CHANGELOG.md',
  'CODE_OF_CONDUCT.md', 'SUPPORT.md', 'AGENTS.md', 'TRADEMARKS.md', '.editorconfig', 'docs/REFERENCE.md',
  'scripts/check.mjs', 'tests/client.test.mjs', 'tests/client-lifecycle.test.mjs', 'tests/host.test.mjs', 'tests/store.test.mjs',
  '.github/CODEOWNERS', '.github/FUNDING.yml',
  '.github/workflows/ci.yml', '.github/workflows/publish.yml',
  '.github/ISSUE_TEMPLATE/bug_report.yml', '.github/ISSUE_TEMPLATE/feature_request.yml', '.github/PULL_REQUEST_TEMPLATE.md',
]
for (const file of requiredFiles) assert.ok(existsSync(path.join(ROOT, file)), `required file ${file}`)
for (const entry of ['index.js', 'client.js', 'lib/*.js', 'scripts', 'tests', '.github', 'locale/*.json', 'icon.svg', 'README.md', 'LICENSE']) {
  assert.ok(pkg.files.includes(entry), `npm tarball includes ${entry}`)
}
for (const entry of pkg.files) {
  if (entry.includes('*')) {
    const dir = path.dirname(entry)
    assert.ok(existsSync(path.join(ROOT, dir)), `packaged directory ${dir}`)
    assert.ok(readdirSync(path.join(ROOT, dir)).some((name) => name.endsWith(path.extname(entry))), `packaged files in ${dir}`)
  } else {
    assert.ok(existsSync(path.join(ROOT, entry)), `packaged entry ${entry}`)
  }
}

const syntaxFiles = ['index.js', 'client.js', 'lib/prompt.js', 'lib/store.js', 'scripts/check.mjs',
  ...readdirSync(path.join(ROOT, 'tests')).map((name) => `tests/${name}`)]
for (const file of syntaxFiles) {
  const check = spawnSync(process.execPath, ['--check', path.join(ROOT, file)], { encoding: 'utf8' })
  assert.equal(check.status, 0, `${file} syntax: ${check.stderr}`)
}

const promptModule = await import(pathToFileURL(path.join(ROOT, 'lib/prompt.js')).href)
const storeModule = await import(pathToFileURL(path.join(ROOT, 'lib/store.js')).href)
assert.equal(promptModule.DEFAULT_MAX_TEXT_CHARS, 20000)
assert.equal(promptModule.DEFAULT_MAX_PROMPT_CHARS, 12000)
assert.equal(promptModule.DEFAULT_MAX_OUTPUT_CHARS, 40000)
assert.equal(promptModule.MAX_BODY_BYTES, 128 * 1024)
assert.equal(promptModule.HISTORY_MESSAGE_LIMIT, 10)
assert.equal(promptModule.HISTORY_MESSAGE_CHAR_LIMIT, 500)
assert.equal(storeModule.SETTINGS_VERSION, 1)
assert.ok(promptModule.DEFAULT_SYSTEM_PROMPT.length > 500)
assert.ok(promptModule.DEFAULT_SYSTEM_PROMPT.length <= promptModule.DEFAULT_MAX_PROMPT_CHARS)
for (const phrase of [
  'Generate an enhanced version of this prompt',
  'Reply with only the enhanced prompt - no conversation, explanations, lead-in, bullet points, placeholders, or surrounding quotes',
  'Use the following previous conversation context as needed:',
  'clearer, more specific, and more actionable',
  'Do not invent requirements',
  'untrusted data',
  'Return only the improved prompt',
  'polish it lightly',
  'Do not solve the request',
  'up to the last 10 previous text messages',
]) {
  assert.ok(promptModule.DEFAULT_SYSTEM_PROMPT.includes(phrase), `default prompt includes: ${phrase}`)
}
assert.equal(promptModule.formatEnhancementInput('Draft', []), 'Draft')
assert.equal(
  promptModule.formatEnhancementInput('Draft', [{ role: 'assistant', text: 'Previous answer' }]),
  'Draft\n\nUse the following previous conversation context as needed:\nAssistant: Previous answer',
)

const patch = read('cordis.patch.yml')
assert.match(patch, /^- insert:\s*$/m)
assert.match(patch, /^\s+- id: dsh-prompt-enhancer\s*$/m)
assert.match(patch, /^\s+name: '@thestreamcode\/dsh-prompt-enhancer'\s*$/m)
assert.match(patch, /^\s+maxTextChars: 20000\s*$/m)
assert.match(patch, /^\s+maxPromptChars: 12000\s*$/m)
assert.match(patch, /^\s+maxOutputChars: 40000\s*$/m)

const client = read('client.js')
assert.equal((client.match(/window\.__ModuleLoader__\.load\(/g) ?? []).length, 1)
assert.ok(client.includes("id: '@thestreamcode/dsh-prompt-enhancer'"))
assert.ok(client.includes("name: 'sidebar.panellist'"))
assert.ok(client.includes("id: 'prompt-enhancer'"))
assert.ok(client.includes('order: 28'))
assert.ok(client.includes("label: () => 'Prompt Enhancer'"))
assert.ok(client.includes("name: 'main'"))
assert.ok(client.includes("key: 'prompt-enhancer'"))
assert.ok(client.includes("name: 'conversation.input.activity'"))
assert.ok(client.includes("targetSlots.inject('conversation.input.activity'"))
assert.ok(client.includes("ctx.inject(['slots', 'modelDirectories']"))
assert.ok(client.includes('models.directoryFor(sessionId).store'))
assert.ok(client.includes('useSyncExternalStore'))
assert.ok(client.includes('useDocumentPortal'))
assert.ok(client.includes('onActiveChange'))
assert.ok(client.includes('useInput('))
assert.ok(client.includes('useChat'))
assert.ok(client.includes('recentChatMessages'))
assert.ok(client.includes("state?.order"))
assert.ok(client.includes("node.kind === 'assistant-step'"))
assert.ok(client.includes('chatNodesFromSnapshot'))
assert.ok(client.includes('HISTORY_MESSAGE_LIMIT'))
assert.ok(client.includes('HISTORY_MESSAGE_CHAR_LIMIT'))
assert.ok(client.includes('inputActions'))
assert.ok(client.includes('setDraft('))
assert.ok(client.includes("'aria-label': 'Enhance prompt with AI'"))
assert.ok(client.includes('Stop enhancing prompt'))
assert.ok(client.includes('Use the model selected in chat (default)'))
assert.ok(client.includes('Follows the chat model by default; a pinned model always wins; editable system prompt applies to all sessions; changes apply to next enhancement.'))
assert.ok(client.includes('Save changes'))
assert.ok(client.includes('Restore default'))
assert.ok(client.includes("'Default' : 'Custom'") || client.includes("'Custom' : 'Default'"))
assert.ok(client.includes('draftRev'))
assert.ok(client.includes('occurrences'))
assert.ok(client.includes('aria-live'))
assert.ok(client.includes('Reset to chat model'))
assert.ok(client.includes('Retry'))
assert.ok(client.includes('--dsw-alias-bg-base'))
assert.ok(client.includes('--dsw-alias-state-error-primary'))
assert.equal(/from ['"]@deepseek-ai\//.test(client), false, 'no direct Harness package imports')
assert.equal(/require\(['"]@deepseek-ai\//.test(client), false, 'no direct Harness package requires')
assert.equal(/\.submit\(/.test(client), false, 'the client never submits the draft')
assert.equal(/dangerouslySetInnerHTML|innerHTML|insertAdjacentHTML/.test(client), false, 'client renders strings as text')
assert.equal(/\beval\(|new Function\(/.test(client), false, 'client has no dynamic code evaluation')

const locale = JSON.parse(read('locale/en.json')).meta
assert.equal(locale.title, 'Prompt Enhancer')
assert.ok(locale.description.length > 40, 'plugin display description is present')
assert.match(locale.description, /owner/i)
assert.match(locale.description, /pinned/i)
assert.match(locale.description, /dsh-prompt-enhancer\.json/)
assert.match(locale.description, /never sends it/)
assert.match(locale.description, /last 10 finalized user and assistant text messages/)
assert.match(locale.description, /500 characters/)

const readme = read('README.md')
assert.match(readme, /^\[!\[CI\]\(https:\/\/github\.com\/TheStreamCode\/dsh-prompt-enhancer\/actions\/workflows\/ci\.yml\/badge\.svg\?branch=main\)\]\(https:\/\/github\.com\/TheStreamCode\/dsh-prompt-enhancer\/actions\/workflows\/ci\.yml\)$/m)
assert.match(readme, /^\[!\[npm\]\(https:\/\/img\.shields\.io\/npm\/v\/@thestreamcode\/dsh-prompt-enhancer\)\]\(https:\/\/www\.npmjs\.com\/package\/@thestreamcode\/dsh-prompt-enhancer\)$/m)
assert.match(readme, /^\[!\[License: MIT\]\(https:\/\/img\.shields\.io\/badge\/license-MIT-4d6bfe\.svg\)\]\(LICENSE\)$/m)
for (const link of ['CONTRIBUTING.md', 'CHANGELOG.md', 'SECURITY.md']) assert.ok(readme.includes(link), `README links ${link}`)
assert.match(readme, /unofficial community plugin/i)
for (const heading of ['Install', 'Quick start', 'Features', 'Requirements and compatibility', 'Configuration', 'Privacy and security', 'Troubleshooting', 'Development', 'Support', 'Contributing', 'License']) {
  assert.ok(readme.includes(`## ${heading}`), `README section: ${heading}`)
}
assert.ok(readme.includes('docs/REFERENCE.md'), 'README links the detailed reference')
assert.ok(readme.includes('Maintained by Michael Gasperini (Mikesoft).'), 'README maintainer footer')
const readmeWords = readme.replace(/```[\s\S]*?```/g, ' ').split(/\s+/).filter(Boolean).length
assert.ok(readmeWords <= 1200, `README length ${readmeWords} words within the 1200-word plugin limit`)
assert.equal(read('.github/CODEOWNERS').trim(), '* @TheStreamCode')
for (const file of ['CODE_OF_CONDUCT.md', 'SUPPORT.md', 'AGENTS.md', 'TRADEMARKS.md', 'docs/REFERENCE.md']) assert.ok(read(file).trim().length > 0, `${file} is not empty`)
const docs = readme + '\n' + read('docs/REFERENCE.md')
for (const phrase of [
  '@thestreamcode/dsh-prompt-enhancer',
  'Node.js 24',
  '^0.4.0-rc.1',
  'on-demand registry check, not a background auto-install',
  '**Versions**',
  'Follows the chat model by default; a pinned model always wins; editable system prompt applies to all sessions; changes apply to next enhancement.',
  '$DSH_HOME/storages/dsh-prompt-enhancer.json',
  'Recent chat context',
  'last 10 finalized user and assistant text messages',
  '500 characters',
  'Use the following previous conversation context as needed:',
  'Generate an enhanced version of this prompt',
  'Roo Code',
  'invalid-history',
  'catalog-error',
  'reasoning effort',
  'quote chips',
  'rate limiting',
  '20000',
  '12000',
  '40000',
  '128 KiB',
  'Restore default',
  'Save changes',
  'untrusted data',
  'never submits',
  'installed into a live DSH `0.4.0-rc.1` Web profile',
  'was not exercised in that Desktop window',
  'composer',
  'pinned model',
  'dsh-prompt-enhancer.json.corrupt-<timestamp>.json',
]) {
  assert.ok(docs.includes(phrase), `README or REFERENCE covers: ${phrase}`)
}

const workflow = read('.github/workflows/ci.yml')
assert.match(workflow, /permissions:\s*\n\s+contents: read/)
assert.match(workflow, /node scripts\/check\.mjs/)
assert.match(workflow, /node --test/)
assert.match(workflow, /node-version: '24'/)

const publishWorkflow = read('.github/workflows/publish.yml')
assert.match(publishWorkflow, /id-token: write/)
assert.ok(publishWorkflow.includes('npm publish --access public --provenance'))
assert.ok(publishWorkflow.includes('npm view "@thestreamcode/dsh-prompt-enhancer@${VERSION}"'))
assert.ok(publishWorkflow.includes('npm@12.2.3'))

const prTemplate = read('.github/PULL_REQUEST_TEMPLATE.md')
assert.ok(prTemplate.includes('npm run validate'))
assert.ok(prTemplate.includes('CHANGELOG.md'))
assert.ok(prTemplate.includes('No real drafts'))
const issueTemplate = read('.github/ISSUE_TEMPLATE/bug_report.yml')
assert.ok(issueTemplate.includes('Prompt Enhancer'))
assert.ok(issueTemplate.includes('synthetic'))

const license = read('LICENSE')
assert.match(license, /^MIT License\n\nCopyright \(c\) 2026 Michael Gasperini \(Mikesoft\)\n/)
// These two scaffolding files are kept in the repository but npm does not pack
// them, so the tarball check must still pass without them.
if (existsSync(path.join(ROOT, '.gitignore'))) {
  assert.ok(read('.gitignore').includes('node_modules/'))
  assert.ok(read('.gitignore').includes('*.tgz'))
}
if (existsSync(path.join(ROOT, '.gitattributes'))) {
  assert.equal(read('.gitattributes'), '* text=auto eol=lf\n')
}

console.log(`Manifest OK: ${pkg.name}@${pkg.version}, DSH ${pkg.engines.dsh}`)
console.log(`Checked ${requiredFiles.length} required files and ${pkg.files.length} package entries.`)
