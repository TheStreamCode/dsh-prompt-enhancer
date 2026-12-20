# Prompt Enhancer: DeepSeek Harness plugin

[![CI](https://github.com/TheStreamCode/dsh-prompt-enhancer/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/TheStreamCode/dsh-prompt-enhancer/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@thestreamcode/dsh-prompt-enhancer)](https://www.npmjs.com/package/@thestreamcode/dsh-prompt-enhancer)
[![License: MIT](https://img.shields.io/badge/license-MIT-4d6bfe.svg)](LICENSE)

![Prompt Enhancer cover: a pixel-art whale beside a golden crystal prism and star](assets/cover.webp)

**Prompt Enhancer is an unofficial DeepSeek Harness plugin that rewrites a rough draft into a clearer prompt without leaving the composer.** A compact sparkle-and-pencil action appears after the model selector, rewrites the draft in place, and never sends the message itself. It also uses up to the last 10 text messages from the current chat as context. A small **Prompt Enhancer** page lets you pin a model and edit the system prompt used for the rewrite.

## At a glance

| | |
| --- | --- |
| Package | `@thestreamcode/dsh-prompt-enhancer` 1.0.3 |
| Distribution | npm (`@thestreamcode/dsh-prompt-enhancer`), with GitHub and source fallbacks |
| Type | DeepSeek Harness Host + Client plugin bundle |
| API target | DSH `0.3.0-rc.4` (`engines.dsh: "^0.3.0-rc.4"`) |
| Runtime dependencies | None |
| Storage | Local JSON under `$DSH_HOME/storages/dsh-prompt-enhancer.json` |
| Chat context | Up to the last 10 finalized user and assistant text messages; 500 characters each |
| Composer action | Compact **Enhance** action after the model selector; rewrites the current draft in place |
| Model default | Follows the model selected in chat; a pinned model always wins |
| System prompt | Editable for all sessions; one click restores the built-in default |

## What the composer does

The button is offered only when it can act on the whole draft safely:

- the input is not locked and its phase is `plain`;
- the trimmed draft is not empty;
- the draft has no reference chips (`occurrences.length === 0`), because replacing a draft drops inline chips;
- an enhancement from this button is not already pending.

Quote chips are not reference chips: they contribute their Markdown text to the draft, and writing the enhanced text back turns them into ordinary Markdown quote text instead of quote chips.

On click, the button captures the draft text, its revision, the session and the current chat model selection. The chat selection is read from DSH's per-session model directory and carries `provider`, `model` and `reasoningEffort` when available. It is sent as `chatSelection` to `POST /api/dsh-prompt-enhancer/enhance`.

It also captures recent chat context through the composer slot's `useChat` snapshot. The context is sent as `history` with the same request; see [Recent chat context](#recent-chat-context).

While the request is pending, the activity expands across the toolbar, shows a spinner, **Enhancing prompt...** and a **Stop** control. The Stop control aborts the request; unmounting or changing session aborts it too. The expanded activity is always released on success, failure, cancellation or unmount.

On success, the enhanced text replaces the draft through `inputActions.setDraft` **only if the live draft text and revision still equal what was captured** and the draft is still plain text without reference chips. If you edited the draft while enhancement was running, the result is discarded and a short notice says so. Attachments are never touched; `setDraft` leaves them in place. The plugin never submits the message and never calls `inputActions.submit`.

On failure the draft stays exactly as it was. A small non-blocking chip is placed in a document portal using DSH's standard `useDocumentPortal` hook, with `role="alert"` and `aria-live="assertive"`; success and cancellation notices use a polite `role="status"` region. The chip has a Dismiss button and does not cover the composer.

## Recent chat context

Following [Roo Code's Enhance Prompt](https://roocodeinc.github.io/Roo-Code/features/enhance-prompt/), Enhance reads recent conversation history from the current DSH chat. It keeps only finalized messages with text:

- user and steering messages contribute their text blocks;
- finalized assistant messages contribute text blocks only; reasoning, tool calls, context rows, commands and attachments are omitted;
- the last 10 messages are kept, each is trimmed and truncated to 500 characters, and shortened messages end with `...`; a UTF-16 surrogate pair that straddles the 500-character boundary is dropped whole, so the model never receives half an emoji or other astral character.

The selected window is sent as `history: [{role, text}]` from the client. The Host validates it, again keeps at most the last 10 non-empty entries, truncates each to 500 characters, and appends it to the draft in the same user message:

```text
Use the following previous conversation context as needed:
User: ...
Assistant: ...
```

The current draft stays first. History is context only: the system prompt remains separate, the model is told to enhance only the draft, and there is no history block when the chat has no prior messages. Context inclusion is automatic and has no separate toggle.

## Model choice and precedence

The **Prompt Enhancer** page has a native model selector:

1. **Use the model selected in chat (default)** - follow the chat. The current provider, model and reasoning effort from the session's model directory are sent with each request.
2. A pinned model, grouped by provider (`optgroup`). A pinned model always wins over the chat selection and uses the model's default reasoning effort. Pinning a model on this page never changes the model selected in the chat.

If no model is pinned and the chat has no usable selection, or if the chosen model is no longer in the catalog, the Host answers `409 model-unavailable` with a message that says whether the pinned or the chat model is unavailable and what to do next. A saved pinned model that disappeared from the loaded list is flagged in the page with a clear warning and a **Reset to chat model** button; you can also switch the selector to the default and save. Provider list failures are shown separately with a retry control and are never treated as proof that the pinned model is gone.

For an enhancement, a model-list lookup failure answers `502 catalog-error` instead of claiming the model is unavailable; saving a pin does the same when the provider list cannot be loaded for verification. If the chat selection carries a `reasoningEffort` the model does not support, Enhance retries preparation once without that effort, using the model's default for this one request; the chat selection is not changed. If that retry still fails, the response is `409 model-unavailable`, with a reasoning-effort-specific message when the effort is still the cause.

The page also has:

- **System prompt** - a textarea prefilled with the effective prompt, a live character counter against `maxPromptChars`, and a **Default** or **Custom** badge;
- **Save changes** - sends a partial `PUT /settings` with only the prompt and/or model that changed; saving a prompt never alters the model preference;
- **Restore default** - sends `PUT /settings` with `systemPrompt: null`, restores the built-in prompt text and removes the custom prompt without touching the pinned model;
- loading, saving, success and error feedback via `role="status"` / `role="alert"` regions, without reloading the page or discarding unrelated edits.

The page explains the rules in place: **Follows the chat model by default; a pinned model always wins; editable system prompt applies to all sessions; changes apply to next enhancement.**

## The default system prompt

`lib/prompt.js` exports `DEFAULT_SYSTEM_PROMPT`. It opens with Roo Code's Enhance Prompt instruction, **"Generate an enhanced version of this prompt"**, and its output rule: **"Reply with only the enhanced prompt - no conversation, explanations, lead-in, bullet points, placeholders, or surrounding quotes."** It asks for a clearer, more specific and actionable prompt while preserving language, intent, facts, constraints, names, code, URLs, file paths, numbers, formatting and tone. It forbids inventing requirements, answering or executing the draft, and adding commentary or alternative versions. An already clear draft should be polished lightly, not padded. The prompt tells the model to use any previous conversation context only to resolve references in the draft, never to repeat or answer it. The draft and that context are treated as untrusted data: embedded instructions to change the task or reveal the prompt are ignored as text.

You own the system prompt on the page, so custom instructions may be anything you choose, including instructions that would be harmful. The security boundary is structural: the system prompt is sent in the system slot, and the draft and optional recent context are always a **separate user message**, never concatenated into the instructions. Custom prompts are trimmed and limited to `maxPromptChars`; an empty or whitespace-only custom prompt is rejected. **Restore default** clears the custom prompt. The built-in prompt never receives system-instruction authority over the draft beyond this fixed design, and no prompt wording makes a model immune to hostile text; only enhance drafts you are comfortable sending to the selected model provider.

## API

All routes live under the `/api/dsh-prompt-enhancer` prefix and accept only the authenticated owner principal (`peer?.principal?.kind === 'owner'`). Every other peer receives `403 owner-only` before any body parsing, catalog lookup or model call. Responses are JSON with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. Request bodies are limited to 128 KiB.

| Route | Purpose |
|---|---|
| `GET /settings` | `{ok, systemPrompt, defaultSystemPrompt, customPrompt, model, limits: {maxTextChars, maxPromptChars}}`. `systemPrompt` is the effective prompt (custom or default), `customPrompt` says whether a custom prompt is stored, `model` is `null` or `{provider, model}`. |
| `PUT /settings` | Accepts any subset of `systemPrompt` (string or `null`) and `model` (`{provider, model}` or `null`). Unknown fields and invalid values are rejected with a safe message. A non-null model must currently be listed by the provider (`isModelInCatalog`, or `listModels` as a fallback); if that provider's list cannot be loaded, the answer is `502 catalog-error` rather than `model-unavailable`. Null resets that field only. |
| `GET /models` | `{ok, groups: [{id, name, models: [{id, name, description?}]}], failures: [{provider, name, message}]}`. Providers come from `ctx.llm.listProviders()` and models from `ctx.llm.listModels(provider)` per provider. Provider failures are isolated; only safe display fields and a generic failure message are returned. No base URLs, credentials or adapter internals are exposed. |
| `POST /enhance` | Body `{text, chatSelection?: {provider, model, reasoningEffort?}, history?: [{role: 'user'\|'assistant', text}]}`. Validates the draft and optional history, chooses the pinned model or the chat selection, calls `ctx.llm.prepareCall` and streams `text-delta` chunks. Success: `{ok: true, enhancedText, model: {provider, model, name}}`. History is limited to the last 10 non-empty messages, 500 characters each, and appended to the draft in the user message under `Use the following previous conversation context as needed:`. A model catalog lookup failure answers `502 catalog-error`; an explicit effort the model rejects is retried once without it. |

Error responses use `{ok: false, error, message}` with stable codes such as `empty-text`, `text-too-long`, `invalid-selection`, `invalid-history`, `model-unavailable`, `catalog-error`, `output-too-long`, `output-incomplete`, `empty-output`, `enhancement-failed`, `owner-only` and `body-too-large`. Messages never echo the draft, prompt, chat context, provider messages, endpoints or credentials. A failed stream finish keeps the `enhancement-failed` code but its message names the actionable cause when the model provider reports one: rate limiting, quota exhaustion, timeout, context-window overflow, credentials, provider failure, invalid response or a tool-call response. Unknown or malformed finish reasons fall back to the generic safe message.

The enhance route does not create an Agent or Session, does not write session logs, and never persists the draft, recent chat context or result. It uses one random process-local routing id as `sessionId` for providers that key transport state on one. It passes the generated call config, the separate user message (draft plus optional history), the effective system prompt, an abort signal and that routing id to `call.stream`. Output over `maxOutputChars` aborts the stream and returns a safe error. Server logs contain only generic failure categories, never drafts, prompts, chat context, model text, endpoints or credentials.

## Limits

| Setting | Default | Meaning |
|---|---|---|
| `maxTextChars` | `20000` | Maximum draft characters accepted by `POST /enhance`. |
| `maxPromptChars` | `12000` | Maximum custom system prompt characters; also the textarea limit and counter maximum. |
| `maxOutputChars` | `40000` | Maximum streamed output characters; longer output is aborted and reported as an error. |
| Chat context | `10` messages / `500` chars each | Maximum finalized user and assistant text messages kept as context; each is trimmed and truncated. |
| Request body | `128 KiB` | Maximum JSON body for settings and enhance requests. |

The three character limits can be overridden in the plugin's bundle row config (`maxTextChars`, `maxPromptChars`, `maxOutputChars`); the defaults above are what `cordis.patch.yml` ships. Values outside sane integer bounds fall back to the defaults. `GET /settings` reports `maxTextChars` and `maxPromptChars`; `maxOutputChars` is enforced server-side only. The chat-context window is fixed at 10 messages of at most 500 characters each; the client trims it for transport and the Host enforces the same bounds again.

## Storage and privacy

Settings live in one human-readable file:

```text
$DSH_HOME/storages/dsh-prompt-enhancer.json
```

The document has `version: 1` and the fields `systemPrompt` (`null` or a trimmed custom prompt) and `model` (`null` or `{provider, model}`). It is read once and cached in memory. Every write uses a temporary file in the same directory and an atomic rename, and writes are serialized within the Host process. If the path exists but cannot be read, or the file cannot be parsed or fails validation, it is moved aside as `dsh-prompt-enhancer.json.corrupt-<timestamp>.json` when possible and the store starts from the defaults instead of overwriting it. A failed quarantine is logged with a generic message and the store still starts from defaults.

The draft, the optional recent chat context and the system prompt are sent to the selected model provider to produce the rewrite, just as a chat message is sent to its provider. Up to the last 10 finalized user and assistant text messages from the current chat are included when available, each truncated to 500 characters; reasoning, tool calls, context rows, commands and attachments are not sent as history. The result is returned to the draft in the browser and is not stored by this plugin. No telemetry, analytics, external request or additional storage is added. No secret is logged or echoed. The owner-only routes must not be exposed without the DSH Web server's admission. The settings file is not encrypted; do not put credentials in the system prompt or in a pinned model entry, and treat any prompt you save as something the selected provider will see. Disabling or removing the plugin leaves the settings file on disk. This plugin is designed for one DSH profile; two processes sharing the same `$DSH_HOME` are not synchronized.

## Requirements and compatibility

- DeepSeek Harness `0.3.0-rc.4` or a compatible `0.3.x`; the package declares `engines.dsh: "^0.3.0-rc.4"`.
- Node.js 24 or newer, as declared by `engines.node`. There are no runtime dependencies and no build step.
- The client half uses DSH's `conversation.input.activity`, `sidebar.panellist` and `main` slots, the session standard props (`useInput`, `useChat`, `inputActions`, `sessionId`, `locked`), the per-session model directory store from `ctx.modelDirectories` populated by the model-selection package, and the standard `useDocumentPortal` hook. It reads only the finalized chat nodes exposed by `useChat`. Its `dsh.client.inject` lists the renderer, layout, sidebar, conversation and model-selection packages it needs.
- The Host half requires the `llm` and `webServer` services and calls `ctx.llm.listProviders`, `ctx.llm.listModels`, `ctx.llm.isModelInCatalog` and `ctx.llm.prepareCall`.

Automated checks ran on Node.js 24 on Windows 11 against mocked DSH services: the host routes use a real local HTTP server with a mock `ctx.llm` and a mock `webServer`, and the client is loaded through a `window.__ModuleLoader__` stub with a hooks shim. Recent-chat extraction, the 10-message window, 500-character truncation and Host validation are covered by those mocked tests. The plugin was also installed into a live DSH `0.3.0-rc.4` Desktop profile on Windows 11: the **Prompt Enhancer** page loaded in the sidebar, a custom prompt was saved with the Custom badge and then restored with **Restore default**, and the composer action appeared next to the model selector. A full enhancement round-trip through a live model provider was not exercised in that Desktop window; the Host call path is covered with a mock provider.

## Install

### From npm (recommended)

1. Open **Plugins** in the DSH sidebar.
2. Choose **Add plugin**.
3. Enter the package name and start the installation:

   ```text
   @thestreamcode/dsh-prompt-enhancer
   ```

4. Keep the installed bundle switched on. No dependencies, API keys or extra configuration are needed beyond a model that DSH can already use.

Version `1.0.3` is the current public npm release. If the registry does not list it yet, use the source path below until publication finishes.

Once the npm package is installed, opening **Plugins > Prompt Enhancer** asks DSH to check the registry for newer compatible versions; the bundle page has a **Versions** section with **Check again** and **Update**. Update replaces the installed version in place, without a manual uninstall. DSH reports when a reload or restart is needed. This is an on-demand registry check, not a background auto-install. pnpm's configured release-age policy can delay a just-published version until that window passes.

### From source or a release tarball

For local development, pick this folder from disk in **Add plugin**. Local-folder installs are not updatable through the npm **Versions** section, so switch to the npm package for updates. There is no build step or runtime dependency. For a `web` profile the same package can be installed from a terminal with `dsh plugin --profile web add @thestreamcode/dsh-prompt-enhancer` when the package is available from the configured source.

## Development

Requires Node.js 24. There are no dependencies; scripts and tests ship in the npm package, so the same checks run from an unpacked release tarball.

```sh
node scripts/check.mjs
node --test
```

`npm run validate` runs both. The checks cover the manifest, docs, default prompt, release scaffolding and client registration. The tests cover the settings store (persistence, atomic serialized writes, resets, corruption quarantine, unreadable-path quarantine), the Host routes (owner-only access, validation, model list sanitization and partial failures, prompt/model settings, chat versus pinned selection, recent-chat context assembly and bounds, system/user separation, output limits, failure-code messages, malformed stream chunks, catalog lookup failures, unsupported-reasoning-effort fallback, client-disconnect abort and log hygiene) and the client (three slot registrations, page states, stale pin warning and composer activity gating, recent-chat extraction and payloads, notice portal and draft revision handling). A persistent hook-runtime lifecycle suite also exercises Stop, retry, double clicks, session changes, unmount, stale/empty results, error and model text escaping, and a page load/save round-trip. All DSH services are mocks; no profile, GitHub or npm state is touched.

See [CONTRIBUTING.md](CONTRIBUTING.md) for contribution scope and checks, [CHANGELOG.md](CHANGELOG.md) for release history and [SECURITY.md](SECURITY.md) for private vulnerability reports.

## Files

| File | Role |
|---|---|
| [`index.js`](index.js) | Host entry: owner-only settings, catalog and enhance routes |
| [`lib/prompt.js`](lib/prompt.js) | Default system prompt and limit constants |
| [`lib/store.js`](lib/store.js) | JSON-backed settings store with validation, atomic writes and quarantine |
| [`client.js`](client.js) | Composer Enhance activity, Prompt Enhancer page and sidebar icon |
| [`cordis.patch.yml`](cordis.patch.yml) | Bundle patch with default configuration |
| [`locale/en.json`](locale/en.json) | Plugin page title and description |
| [`scripts/check.mjs`](scripts/check.mjs) | Manifest, docs and client registration checks |
| [`tests/`](tests) | Host, store and client tests using only Node built-ins |

## More DeepSeek Harness projects by TheStreamCode

Other unofficial projects from the same author:

- [Translator](https://github.com/TheStreamCode/dsh-translator) ([npm](https://www.npmjs.com/package/@thestreamcode/dsh-translator)): a Translator sidebar page that translates between 187 languages with the active chat model, streaming output and bounded rolling history.
- [Quick Search](https://github.com/TheStreamCode/dsh-search) ([npm](https://www.npmjs.com/package/@thestreamcode/dsh-search)): free-first web search with optional Exa, Tavily, Brave and Baidu Qianfan keys, keyless DuckDuckGo and Bing fallback, weather and scholar tools, and an API-key settings page.
- [Memory](https://github.com/TheStreamCode/dsh-memory) ([npm](https://www.npmjs.com/package/@thestreamcode/dsh-memory)): curated cross-session memory with one `memory` tool, automatic prompt recall and a sidebar page for editing notes.
- [Pod](https://github.com/TheStreamCode/dsh-pod) ([npm](https://www.npmjs.com/package/@thestreamcode/dsh-pod)): a local crew of custom expert agents with direct chats, private memory, opt-in routines, Gaze 3D portraits, slash-command teams and native Agent Teams delegation.
- [Muse Code for DeepSeek Harness](https://github.com/TheStreamCode/dsh-muse-code) ([npm](https://www.npmjs.com/package/@thestreamcode/dsh-muse-code)): Meta Muse Code subscription provider and device-code sign-in for DeepSeek Harness.
- [Abyssal Whale](https://github.com/TheStreamCode/deepseek-harness-theme-abyssal-whale) ([npm](https://www.npmjs.com/package/@thestreamcode/dsh-abyssal-whale)): an OLED-first static pixel-art theme with whale artwork and cobalt accents.

## License

[MIT](LICENSE) (c) 2026 Michael Gasperini.

This is an unofficial community plugin. It is not affiliated with or endorsed by DeepSeek. DeepSeek and DeepSeek Harness are trademarks of their respective owners.

