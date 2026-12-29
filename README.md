# Prompt Enhancer: DeepSeek Harness plugin

[![CI](https://github.com/TheStreamCode/dsh-prompt-enhancer/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/TheStreamCode/dsh-prompt-enhancer/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/@thestreamcode/dsh-prompt-enhancer)](https://www.npmjs.com/package/@thestreamcode/dsh-prompt-enhancer)
[![License: MIT](https://img.shields.io/badge/license-MIT-4d6bfe.svg)](LICENSE)

![Prompt Enhancer cover: a pixel-art whale beside a golden crystal prism and star](assets/cover.webp)

**Prompt Enhancer is an unofficial DeepSeek Harness plugin that rewrites a rough draft into a clearer prompt without leaving the composer.** A compact sparkle-and-pencil action appears after the model selector, rewrites the draft in place, and never sends the message itself. It also uses up to the last 10 text messages from the current chat as context. A small **Prompt Enhancer** page lets you pin a model and edit the system prompt used for the rewrite.

It is not affiliated with or endorsed by DeepSeek or Roo Code; see [TRADEMARKS.md](TRADEMARKS.md).

## Install

### From npm (recommended)

1. Open **Plugins** in the DSH sidebar.
2. Choose **Add plugin**.
3. Enter the package name and start the installation:

   ```text
   @thestreamcode/dsh-prompt-enhancer
   ```

4. Keep the installed bundle switched on. No dependencies, API keys or extra configuration are needed beyond a model that DSH can already use.

Opening **Plugins > Prompt Enhancer** asks DSH to check the registry for newer compatible versions; the bundle page has a **Versions** section with **Check again** and **Update**. Update replaces the installed version in place. This is an on-demand registry check, not a background auto-install. pnpm's configured release-age policy can delay a just-published version; it becomes available when that window passes.

### From source or a release tarball

For local development, pick this folder from disk in **Add plugin**. Local-folder installs are not updatable through the **Versions** section. There is no build step or runtime dependency. For a `web` profile the package can be installed with `dsh plugin --profile web add @thestreamcode/dsh-prompt-enhancer`.

## Quick start

1. Write a draft in the composer. The **Enhance** action appears after the model selector when the draft is plain text, non-empty and has no reference chips.
2. Click **Enhance**. The draft is captured, recent chat context is collected automatically, and the enhanced prompt replaces the draft only if you did not edit it while the request was running.
3. Open **Prompt Enhancer** in the sidebar to pin a model or edit the system prompt. **Save changes** stores your edit; **Restore default** returns to the built-in prompt.
4. Check the result and send the message yourself; the plugin never submits the draft.

The full reference for composer behaviour, chat context, model precedence, prompt design, API and limits is in [docs/REFERENCE.md](docs/REFERENCE.md).

## Features

- A compact **Enhance** activity in the composer toolbar with a spinner, **Enhancing prompt...** label and **Stop** control.
- Safe in-place replacement: the result is applied only when the draft text and revision are unchanged and still plain text without reference chips.
- Recent chat context from up to the last 10 finalized user and assistant text messages, truncated to 500 characters each; attachments are never touched.
- Model choice that follows the chat model with its reasoning effort by default, or a pinned model that always wins without changing the chat selection.
- An editable system prompt for all sessions with a character counter, **Default** or **Custom** badge and one-click restore.
- Structured error handling with stable codes and actionable messages for rate limits, quota, timeouts, context overflow, credentials and catalog failures.
- Non-blocking notices announced through status and alert regions; failures never alter the draft.
- Owner-only Host routes, no runtime dependencies, no telemetry and no persistent drafts or chat history.

## Requirements and compatibility

- DeepSeek Harness `0.4.0-rc.1` or a compatible `0.4.x`; the package declares `engines.dsh: "^0.4.0-rc.1"`.
- Node.js 24 or newer; there are no runtime dependencies and no build step.
- Verified in DSH `0.4.0-rc.1` Web on Windows 11. Other hosts and platforms have not been verified.
- A configured default chat model or a model in the DSH catalog is required; the manual page and settings store work without one.
- The composer action occupies DSH's single `conversation.input.activity` slot, shared with the experimental voice-input plugin; enabling both at once hides one of them.

## Configuration

The three character limits can be overridden in the plugin's bundle row config; other values fall back to the defaults.

| Setting | Default | Meaning |
| --- | --- | --- |
| `maxTextChars` | `20000` | Maximum draft characters accepted by the enhance route. |
| `maxPromptChars` | `12000` | Maximum custom system prompt characters; also the textarea limit and counter maximum. |
| `maxOutputChars` | `40000` | Maximum streamed output characters; longer output is aborted and reported as an error. |
| Chat context | `10` messages / `500` chars each | Fixed window of finalized user and assistant text messages; each is trimmed and truncated. |
| Request body | `128 KiB` | Maximum JSON body for settings and enhance requests. |

The page also stores an optional pinned model and custom system prompt in `$DSH_HOME/storages/dsh-prompt-enhancer.json`. See [docs/REFERENCE.md](docs/REFERENCE.md) for the settings file format and validation rules.

## Privacy and security

Settings are stored unencrypted in `$DSH_HOME/storages/dsh-prompt-enhancer.json`; a file that cannot be read or parsed is moved aside as `dsh-prompt-enhancer.json.corrupt-<timestamp>.json` and defaults are used. The draft, optional recent chat context and system prompt are sent to the selected model provider as normal model traffic; reasoning, tool calls, context rows, commands and attachments are not sent as history. The plugin does not create Agents or Sessions, does not write session logs and never persists drafts, context or results. Routes under `/api/dsh-prompt-enhancer` are owner-only, and request bodies are limited to 128 KiB. See [SECURITY.md](SECURITY.md) for private vulnerability reporting.

## Troubleshooting

- **Enhance is not offered.** The draft may be empty, locked, not plain text, contain reference chips, or already have an enhancement pending. Quote chips are replaced by their Markdown quote text.
- **The result was discarded.** If you edited the draft while the request was running, the result is not applied and a short notice says so; retry on the current draft.
- **The page reports the model is unavailable.** Re-select a model in the current chat or reset a stale pin to the chat model; a catalog lookup failure answers `catalog-error` instead of claiming the model is gone.
- **A provider rejects the reasoning effort.** Enhance retries once without it using the model's default for that request, without changing the chat selection.
- **The request fails.** The draft stays as it was and a non-blocking alert names the cause, such as rate limiting, quota exhaustion, timeout or context overflow.

## Development

Requires Node.js 24. There are no dependencies; scripts and tests ship in the npm package.

```sh
node scripts/check.mjs
node --test
```

`npm run validate` runs both. The checks cover the manifest, documentation, default prompt and client registration. The tests cover the settings store, Host routes, model selection and catalog failures, recent-chat context bounds, output limits, stream errors and the client lifecycle with mocked DSH services. See [CONTRIBUTING.md](CONTRIBUTING.md) for scope and checks, and [CHANGELOG.md](CHANGELOG.md) for release history.

## Support

Usage questions belong in GitHub Discussions; defects belong in GitHub Issues. See [SUPPORT.md](SUPPORT.md).

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) for scope and checks. Release history is in [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE) © 2026 Michael Gasperini. This is an unofficial community plugin; see [TRADEMARKS.md](TRADEMARKS.md).

Maintained by Michael Gasperini (Mikesoft).
