# Contributing to Prompt Enhancer

Thanks for helping improve Prompt Enhancer. Bug reports, clearer default-prompt wording and focused page or composer fixes are welcome.

## Scope

Prompt Enhancer is a small, local DeepSeek Harness plugin. Changes should preserve that scope:

- rewrite a draft in place from the composer without sending it;
- keep the chat model as the default, with a pinned model that always wins and never changes the chat selection;
- keep the editable system prompt separate from the draft and optional recent chat context, which always travel in a user message;
- never persist drafts, recent chat context, enhanced results, session logs or telemetry;
- accept only the owner principal on the page's API routes;
- no runtime dependencies, build step or extra network request.

The default prompt, validation, settings store, page, composer activity, documentation and tests are in scope. Keep the page usable from the keyboard and keep failure messages safe and non-blocking. Do not add features that auto-submit a draft or store its contents.

## Development

Use Node.js 24. There is nothing to install.

```sh
node scripts/check.mjs
node --test
```

`npm run validate` runs both. Tests use temporary directories, synthetic drafts, synthetic chat history and mocked DSH services; never commit real drafts, prompts, credentials or session data. Please also check UI changes in a real DSH client, with the DSH version, operating system and window size in the pull request.

The client is plain browser code loaded through `window.__ModuleLoader__`; it must not import `@deepseek-ai/*` packages directly. The Host is plain ESM with no dependencies. DSH 0.3.0-rc.4 is the API target; verify hooks and service names against the installed documentation before changing them.

## Pull requests

- Open an issue before larger behaviour or prompt changes.
- Keep a pull request focused on one concern.
- Update `CHANGELOG.md` for user-facing changes.
- Screenshots and test data must use synthetic drafts and prompts, with no private paths, session titles or credentials.
- Do not weaken tests or validation to make a change pass.

## Releases

Releases are made from `main`. Update the package version and `CHANGELOG.md`, run `npm run validate`, commit, push, then push the matching `vX.Y.Z` tag. A pushed tag runs `.github/workflows/publish.yml`, which validates the tagged tree and publishes the package to npm through GitHub Actions OIDC trusted publishing. No npm token is stored in the repository. Configure the package's trusted publisher for workflow `publish.yml` in repository `TheStreamCode/dsh-prompt-enhancer`; use `npm trust github` or the package settings on npmjs.com if the workflow filename changes. Never move a published tag or reuse a published version. After npm accepts the version, create the GitHub release. DSH users installed from npm get the new version through the built-in **Versions** section.

## License

By contributing code or documentation, you agree that your contributions are licensed under the [MIT License](LICENSE).
