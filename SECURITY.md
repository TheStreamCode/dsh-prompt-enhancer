# Security policy

## Supported versions

Security fixes are provided for the latest release on the main branch.

## Reporting a vulnerability

Please report suspected security issues privately through the repository's **Security** tab using **Report a vulnerability**. Do not include real drafts, system prompts, credentials or private session data; use synthetic text and redact screenshots.

## Design boundary

Prompt Enhancer has no runtime dependencies and adds no telemetry or external request. It calls the selected model through DSH's `ctx.llm` service: the draft and the effective system prompt are sent to that model provider to produce the rewrite, just as chat content is. Drafts, enhanced results and provider responses are never written to session logs or settings; only the custom system prompt and optional pinned model are stored, unencrypted, in `$DSH_HOME/storages/dsh-prompt-enhancer.json`.

The page and its routes accept the authenticated owner principal only; non-owner Peers receive 403. They must not be exposed without the DSH Web server. Logs contain only generic failure categories: no draft, prompt, model output, endpoint or credential is logged. Error responses return safe messages without provider internals. Output is capped and streamed calls are aborted when the client disconnects or output exceeds the limit.

Users own their custom system prompt and may put anything in it; the draft is always a separate user message so the default prompt can treat it as untrusted data, but no prompt wording makes a language model immune to hostile text. Do not store credentials in the settings file. Changes that add telemetry, remote storage, dependency-based execution, draft or result persistence, non-owner access, or auto-submission of a draft are out of scope.
