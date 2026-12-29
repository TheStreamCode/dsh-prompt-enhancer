# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and this project uses [Semantic Versioning](https://semver.org/).

## [1.1.2] - 2026-12-29

### Changed

- `dsh.client.inject` now explicitly includes `@deepseek-ai/dsh-client-ui-chat`, which provides the `useChat` standard prop the composer activity reads.
- Removed the unnecessary `dsh.client.immediately` stage-one prefetch so the client bundle can run under DSH script isolation.
- Added `AGENTS.md`, `CODE_OF_CONDUCT.md`, `SUPPORT.md`, `TRADEMARKS.md` and `.editorconfig` to the npm package, so `npm run validate` passes from the unpacked tarball.
- README and reference note that `conversation.input.activity` is a single-occupant slot shared with the experimental voice-input plugin.

## [1.1.1] - 2026-12-29

### Fixed

- Recent-chat context now reads DSH `0.4`'s `ChatSnapshot` instead of the removed `legacy.nodes` field. User and steering rows are read from `data.content`, finalized or interrupted `assistant-step` rows contribute their text blocks, and running or hidden assistant rows are ignored. Nodes are read live at Enhance time so a reply that settles after render is included. The DSH `0.3` `legacy.nodes` shape remains supported.

## [1.1.0] - 2026-12-28

### Changed

- DSH `0.4.0-rc.1` compatibility: `engines.dsh` is now `^0.4.0-rc.1`; the Host LLM/model-selection calls and composer activity contract were revalidated against DSH 0.4. Documentation targets DSH 0.4.
- CI workflows use `actions/checkout@v7` and `actions/setup-node@v7`.

## [1.0.5] - 2026-12-20

### Changed

- The README link to the Abyssal Whale theme now points to its scoped npm package (`@thestreamcode/dsh-abyssal-whale`).

## [1.0.4] - 2026-12-20

### Fixed

- Enhance retries once at the model's default reasoning effort when the chat selection carries an effort that the model does not support, instead of answering `model-unavailable`.
- Failed streams now use actionable messages for provider rate limits, quota exhaustion, timeouts, context-window overflow, credential failures, provider failures, invalid responses and tool-call responses, while keeping the `enhancement-failed` error code. A failed model catalog lookup during Enhance or pinned-model verification answers `502 catalog-error` instead of claiming the model is unavailable; model-unavailable messages now say whether the pinned or chat model is at fault.
- An unreadable settings path is quarantined when possible and the store starts from defaults instead of failing plugin activation.
- Truncating a recent chat message to 500 characters no longer splits a UTF-16 surrogate pair, so an emoji or other astral character at the boundary is dropped whole instead of sending a lone surrogate. The client and the Host apply the same rule.

### Changed

- Documentation covers the catalog lookup failure, the reasoning-effort fallback, the failure messages, and that replacing a draft flattens quote chips to their Markdown text.
- Added a persistent hook-runtime client lifecycle suite for Stop, retry, double clicks, session changes, unmount, stale results, text escaping and a page load/save round trip.
- The disabled Enhance button exposes its reason to assistive technology, the locked title no longer claims a message is being handled, and the system prompt textarea describes its hint and character counter and disables autocomplete.

## [1.0.3] - 2026-12-20

### Added

- Recent chat context for Enhance. Following Roo Code's Enhance Prompt, the composer sends up to the last 10 finalized user and assistant text messages from the current chat, each trimmed and truncated to 500 characters. The Host validates the window again and appends it to the draft in the user message under `Use the following previous conversation context as needed:`. Reasoning, tool calls, context rows, commands and attachments are omitted; history is not stored.

### Changed

- Default system prompt now opens with Roo Code's output-only instruction: reply with only the enhanced prompt, with no conversation, explanations, lead-in, bullet points, placeholders or surrounding quotes. It adds rules for using previous-chat context only as context for the draft and treating it as untrusted data.

## [1.0.2] - 2026-12-19

### Added

- Original pixel-art cover artwork at the top of the README (`assets/cover.webp`), included in the npm package.

## [1.0.1] - 2026-12-19

### Changed

- Published from the `v1.0.1` tag by the GitHub Actions trusted-publishing workflow with npm provenance. This release refreshes the packaged README install instructions; no functional changes from 1.0.0.

## [1.0.0] - 2026-12-19

### Added

- Composer **Enhance** action after the model selector. It rewrites the current draft in place through `POST /api/dsh-prompt-enhancer/enhance`, never submits, keeps attachments, expands to a spinner and Stop control while pending, aborts on Stop, unmount or session change, and only applies the result when the live draft text and revision still match.
- **Prompt Enhancer** sidebar page with a native provider-grouped model selector (chat model by default or a pinned model), stale-pin warning and reset, editable system prompt with character counter and Default/Custom badge, **Save changes** and **Restore default**, and status/alert feedback without reloading.
- Owner-only Host API under `/api/dsh-prompt-enhancer`: `GET/PUT /settings`, `GET /models` with isolated provider failures and sanitized output, and `POST /enhance` for one-shot streaming rewrites.
- Default system prompt that preserves language, intent, facts, constraints, names, code, URLs and numbers, forbids invented requirements and answering the draft, treats the draft as untrusted data, and returns only the improved prompt. The prompt is editable and restorable.
- Local settings store at `$DSH_HOME/storages/dsh-prompt-enhancer.json` with partial updates, serialized atomic writes and corrupt-file quarantine.
- Limits: 20,000 draft characters, 12,000 custom prompt characters, 40,000 output characters and a 128 KiB request body cap.
- Release scaffolding: CI and npm trusted-publishing workflows, issue and pull request templates, README, contribution and security guides, MIT license and an icon.
- Node tests for the settings store, Host routes and client registration/rendering, using only built-in modules and mocked DSH services.
