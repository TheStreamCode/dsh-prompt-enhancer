# Agent instructions

Repository: dsh-prompt-enhancer
Maintainer: Michael Gasperini (Mikesoft)

Prompt Enhancer is an unofficial DeepSeek Harness plugin that rewrites a rough composer draft into a
clearer prompt without sending it. It adds a composer action, recent-chat context, a sidebar page
for a pinned model and an editable system prompt, and owner-only Host routes.

## Layout

- `index.js` - Host entry: settings, model catalog and enhance routes.
- `lib/` - default system prompt, limit constants and JSON-backed settings store with quarantine.
- `client.js` - composer Enhance activity, Prompt Enhancer page, sidebar icon and dictionaries.
- `docs/REFERENCE.md` - detailed reference: composer behaviour, context, model precedence, API, limits.
- `scripts/check.mjs` - manifest, documentation, default prompt and registration checks.
- `tests/` - `node:test` suite; new behavior needs a test.
- `.github/workflows/` - CI and trusted publishing; do not weaken checks or permissions.

## Commands

```sh
node scripts/check.mjs
node --test
```

`npm run validate` runs both. Requires Node.js 24; there are no dependencies to install.

## Constraints

- Keep changes focused; no drive-by refactors and no runtime dependencies.
- The plugin never submits the message and never calls `inputActions.submit`; it only replaces the
  draft when the live text and revision still match what was captured.
- The draft and optional recent context stay a separate user message, never concatenated into the
  system prompt. System prompt, draft and context are untrusted/owned data with fixed slots.
- Routes under `/api/dsh-prompt-enhancer` are owner-only; non-owner Peers receive 403 before body
  parsing, catalog lookup or model calls. Errors never echo drafts, prompts, context or credentials.
- The enhance route does not create Agents or Sessions, does not write session logs and never
  persists drafts, context or results.
- Tests use mocked DSH services and a stub module loader; never commit real drafts or credentials.
- Public documentation, comments and commit messages are in English (US). Releases are tag-driven;
  do not create tags or publish packages. Update `CHANGELOG.md` for user-facing changes.
- Run the checks above before proposing a change.
