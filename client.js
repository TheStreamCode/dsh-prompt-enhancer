window.__ModuleLoader__.load({
  id: '@thestreamcode/dsh-prompt-enhancer',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } = React
    const h = React.createElement

    const API_BASE = 'api/dsh-prompt-enhancer'
    const EMPTY_MODEL_STATE = Object.freeze({ current: null })

    function apiUrl(endpoint) {
      try {
        return new URL(`${API_BASE}/${endpoint}`, document.baseURI).toString()
      } catch {
        return `/${API_BASE}/${endpoint}`
      }
    }

    async function apiRequest(endpoint, options = {}) {
      const headers = { Accept: 'application/json', ...(options.headers ?? {}) }
      if (options.body !== undefined) headers['Content-Type'] = 'application/json'
      let response
      try {
        response = await fetch(apiUrl(endpoint), { ...options, headers })
      } catch {
        if (options.signal?.aborted) {
          const aborted = new Error('The enhancement was cancelled.')
          aborted.code = 'aborted'
          throw aborted
        }
        throw new Error('Could not reach the Prompt Enhancer service. Check that the plugin is enabled and try again.')
      }
      let payload = null
      try {
        payload = await response.json()
      } catch {
        if (options.signal?.aborted) {
          const aborted = new Error('The enhancement was cancelled.')
          aborted.code = 'aborted'
          throw aborted
        }
        // Keep the status-based message below when the body is not JSON.
      }
      if (!response.ok || !payload || payload.ok !== true) {
        const failure = new Error(payload?.message || `The request failed (HTTP ${response.status}).`)
        failure.status = response.status
        throw failure
      }
      return payload
    }

    function encodeModelChoice(provider, model) {
      return JSON.stringify([provider, model])
    }

    function decodeModelChoice(value) {
      if (typeof value !== 'string' || value === 'none') return null
      try {
        const parsed = JSON.parse(value)
        if (Array.isArray(parsed) && parsed.length === 2
          && typeof parsed[0] === 'string' && typeof parsed[1] === 'string') {
          return { provider: parsed[0], model: parsed[1] }
        }
      } catch {
        // A malformed option value means the chat model choice.
      }
      return null
    }

    function choiceForModel(model) {
      return model && typeof model.provider === 'string' && typeof model.model === 'string'
        ? encodeModelChoice(model.provider, model.model)
        : 'none'
    }

    function readSettingsPayload(payload) {
      const validModel = payload?.model === null
        || (payload?.model && typeof payload.model.provider === 'string' && typeof payload.model.model === 'string')
      if (!payload || typeof payload !== 'object'
        || typeof payload.systemPrompt !== 'string'
        || typeof payload.defaultSystemPrompt !== 'string'
        || typeof payload.customPrompt !== 'boolean'
        || !validModel
        || !payload.limits
        || !Number.isInteger(payload.limits.maxTextChars)
        || !Number.isInteger(payload.limits.maxPromptChars)) {
        throw new Error('The Prompt Enhancer service returned an unexpected settings response.')
      }
      return {
        systemPrompt: payload.systemPrompt,
        defaultSystemPrompt: payload.defaultSystemPrompt,
        customPrompt: payload.customPrompt,
        model: payload.model === null ? null : { provider: payload.model.provider, model: payload.model.model },
        limits: { maxTextChars: payload.limits.maxTextChars, maxPromptChars: payload.limits.maxPromptChars },
      }
    }

    function readCatalogPayload(payload) {
      if (!payload || !Array.isArray(payload.groups) || !Array.isArray(payload.failures)) {
        throw new Error('The Prompt Enhancer service returned an unexpected model list.')
      }
      const groups = []
      for (const group of payload.groups) {
        if (!group || typeof group.id !== 'string' || group.id.length === 0
          || typeof group.name !== 'string' || !Array.isArray(group.models)) continue
        const models = []
        for (const model of group.models) {
          if (!model || typeof model.id !== 'string' || model.id.length === 0
            || typeof model.name !== 'string' || model.name.length === 0) continue
          models.push({
            id: model.id,
            name: model.name,
            ...(typeof model.description === 'string' && model.description.length > 0
              ? { description: model.description }
              : {}),
          })
        }
        groups.push({ id: group.id, name: group.name, models })
      }
      const failures = []
      for (const failure of payload.failures) {
        if (!failure || typeof failure.provider !== 'string'
          || typeof failure.name !== 'string' || typeof failure.message !== 'string') continue
        failures.push({ provider: failure.provider, name: failure.name, message: failure.message })
      }
      return { groups, failures }
    }

    /** Prompt text that would be sent by Save changes, or null when the prompt is unchanged. */
    function promptPatchFor(settings, promptText) {
      const trimmed = promptText.trim()
      const current = settings.systemPrompt.trim()
      if (trimmed === current) return undefined
      const defaultPrompt = settings.defaultSystemPrompt.trim()
      return trimmed === defaultPrompt ? null : trimmed
    }

    function settingsPatchFor(settings, promptText, modelChoice) {
      const body = {}
      const promptPatch = promptPatchFor(settings, promptText)
      if (promptPatch !== undefined) body.systemPrompt = promptPatch
      const saved = settings.model === null ? null : { provider: settings.model.provider, model: settings.model.model }
      const chosen = decodeModelChoice(modelChoice)
      if (JSON.stringify(chosen) !== JSON.stringify(saved)) body.model = chosen
      return body
    }

    function promptProblem(promptText, maxPromptChars) {
      const trimmed = promptText.trim()
      if (trimmed.length === 0) {
        return 'The system prompt cannot be empty. Use Restore default to go back to the built-in prompt.'
      }
      if (trimmed.length > maxPromptChars || promptText.length > maxPromptChars) {
        return `The system prompt is too long (max ${maxPromptChars} characters).`
      }
      return ''
    }

    function canEnhanceDraft(input, locked, pending, hasActions) {
      if (!hasActions || !input || locked === true || pending === true) return false
      if (typeof input.draft !== 'string' || input.draft.trim().length === 0) return false
      if (input.phase !== 'plain') return false
      if (Array.isArray(input.occurrences) && input.occurrences.length > 0) return false
      return true
    }

    function disabledReason(input, locked, pending) {
      if (locked === true) return 'The prompt is locked.'
      if (!input) return 'Prompt input is not available.'
      if (pending === true) return 'The prompt is already being enhanced.'
      if (input.phase !== 'plain') return 'Wait for the current message to finish before enhancing.'
      if (Array.isArray(input.occurrences) && input.occurrences.length > 0) return 'Remove reference chips from the draft to enhance it.'
      if (typeof input.draft !== 'string' || input.draft.trim().length === 0) return 'Type a draft to enhance.'
      return 'Enhance prompt with AI'
    }

    const HISTORY_MESSAGE_LIMIT = 10
    const HISTORY_MESSAGE_CHAR_LIMIT = 500
    let nextActivityReasonId = 0

    function textFromUserContent(content) {
      if (!Array.isArray(content)) return ''
      return content
        .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('\n')
        .trim()
    }

    function textFromAssistantBlocks(blocks) {
      if (!Array.isArray(blocks)) return ''
      return blocks
        .filter((block) => block && block.kind === 'text' && typeof block.text === 'string')
        .map((block) => block.text)
        .join('\n')
        .trim()
    }

    // Match Roo Code's Enhance Prompt context window: keep the last 10
    // finalized user/assistant text messages, trim each to 500 characters,
    // and ignore tool calls, reasoning, commands and system context.
    function truncateContextText(text) {
      if (text.length <= HISTORY_MESSAGE_CHAR_LIMIT) return text
      let end = HISTORY_MESSAGE_CHAR_LIMIT
      const last = text.charCodeAt(end - 1)
      if (last >= 0xd800 && last <= 0xdbff) end -= 1
      return `${text.slice(0, end)}...`
    }

    // DSH 0.3 exposed chat nodes through `snapshot.legacy.nodes`. DSH 0.4
    // publishes a ChatSnapshot with an immutable `order` and a keyed
    // ChatNodeStore (`nodes.get(key)`), whose renderer nodes carry their
    // payload under `data`: user/steering rows hold `data.content`, and
    // assistant rows are `assistant-step` nodes with `data.status` and
    // `data.blocks`. Read both shapes so recent-chat context works on 0.4.
    function chatNodesFromSnapshot(snapshot) {
      if (Array.isArray(snapshot)) return snapshot
      if (!snapshot || typeof snapshot !== 'object') return []
      if (Array.isArray(snapshot.legacy?.nodes)) return snapshot.legacy.nodes
      const store = snapshot.nodes
      if (!store || typeof store.get !== 'function') return []
      if (Array.isArray(snapshot.order)) {
        const nodes = []
        for (const key of snapshot.order) {
          const node = store.get(key)
          if (node && typeof node === 'object') nodes.push(node)
        }
        return nodes
      }
      if (typeof store.values === 'function') {
        return store.values().filter((node) => node && typeof node === 'object' && node.visibility !== 'hidden')
      }
      return []
    }

    function messageFromChatNode(node) {
      if (!node || typeof node !== 'object') return undefined
      if (node.kind === 'user' || node.kind === 'steering') {
        const payload = node.data && typeof node.data === 'object' ? node.data : node
        const text = textFromUserContent(payload.content)
        return text.length === 0 ? undefined : { role: 'user', text }
      }
      if (node.kind === 'assistant') {
        const text = textFromAssistantBlocks(node.blocks)
        return text.length === 0 ? undefined : { role: 'assistant', text }
      }
      if (node.kind === 'assistant-step') {
        const data = node.data
        if (!data || typeof data !== 'object' || data.status === 'running') return undefined
        const text = textFromAssistantBlocks(data.blocks)
        return text.length === 0 ? undefined : { role: 'assistant', text }
      }
      return undefined
    }

    function recentChatMessages(snapshot) {
      const messages = []
      for (const node of chatNodesFromSnapshot(snapshot)) {
        const message = messageFromChatNode(node)
        if (message !== undefined) messages.push(message)
      }
      return messages.slice(-HISTORY_MESSAGE_LIMIT).map((message) => ({
        role: message.role,
        text: truncateContextText(message.text),
      }))
    }

    function useModelDirectory(store) {
      const subscribe = useCallback((onStoreChange) => {
        if (store && typeof store.subscribe === 'function') return store.subscribe(onStoreChange)
        return () => {}
      }, [store])
      const getSnapshot = useCallback(() => {
        if (store && typeof store.getSnapshot === 'function') {
          const snapshot = store.getSnapshot()
          return snapshot && typeof snapshot === 'object' ? snapshot : EMPTY_MODEL_STATE
        }
        return EMPTY_MODEL_STATE
      }, [store])
      return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
    }

    const PAGE_CSS = `
.dpe-page {
  --dpe-serif: Georgia, 'Iowan Old Style', 'Palatino Linotype', 'Book Antiqua', serif;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  font-family: inherit;
  font-size: 14px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
}
.dpe-page * { box-sizing: border-box; }
.dpe-scroll { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; }
.dpe-column { width: 100%; max-width: 840px; margin: 0 auto; padding: 44px 32px 88px; }
.dpe-header {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 24px;
  padding-bottom: 22px;
  margin-bottom: 22px;
  border-bottom: 1px solid var(--dsw-alias-border-l1);
}
.dpe-title {
  margin: 0 0 7px;
  font-family: var(--dpe-serif);
  font-size: 32px;
  font-weight: 500;
  line-height: 1.08;
  letter-spacing: -0.015em;
}
.dpe-lede { margin: 0; max-width: 570px; color: var(--dsw-alias-label-secondary); font-size: 13.5px; line-height: 1.55; }
.dpe-rules {
  margin: 0 0 24px;
  padding: 11px 14px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
  line-height: 1.55;
}
.dpe-loading { padding: 60px 24px; text-align: center; color: var(--dsw-alias-label-secondary); font-size: 14px; }
.dpe-load-error {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 12px;
  padding: 12px 16px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
}
.dpe-load-error p { margin: 0; color: var(--dsw-alias-label-primary); font-size: 13.5px; }
.dpe-status {
  margin: 0 0 14px;
  padding: 8px 12px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 9px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-size: 12.5px;
  line-height: 1.5;
}
.dpe-status:empty { display: none; }
.dpe-status-success { border-color: var(--dsw-alias-state-success-primary); }
.dpe-status-error { border-color: var(--dsw-alias-state-error-primary); }
.dpe-card {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin-bottom: 22px;
  padding: 18px 20px 16px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 14px;
  background: var(--dsw-alias-bg-layer-1);
}
.dpe-card-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 16px; }
.dpe-section-title {
  margin: 0 0 5px;
  font-family: var(--dpe-serif);
  font-size: 20px;
  font-weight: 500;
  line-height: 1.25;
  letter-spacing: -0.005em;
}
.dpe-section-note { margin: 0; max-width: 590px; color: var(--dsw-alias-label-secondary); font-size: 12.5px; line-height: 1.55; }
.dpe-badge {
  flex: none;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  padding: 2px 9px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  line-height: 1.35;
  text-transform: uppercase;
  white-space: nowrap;
}
.dpe-badge-custom { border-color: var(--dsw-alias-state-business-primary); color: var(--dsw-alias-state-business-primary); }
.dpe-field { display: flex; flex-direction: column; gap: 7px; }
.dpe-label { color: var(--dsw-alias-label-secondary); font-size: 12px; font-weight: 600; line-height: 1.4; }
.dpe-select, .dpe-textarea {
  width: 100%;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 10px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
}
.dpe-select { padding: 8px 10px; font-size: 13px; line-height: 1.4; }
.dpe-textarea { min-height: 260px; padding: 12px 14px; font-size: 13px; line-height: 1.65; resize: vertical; }
.dpe-textarea::placeholder { color: var(--dsw-alias-label-secondary); }
.dpe-under { display: flex; align-items: flex-start; flex-wrap: wrap; gap: 4px 12px; }
.dpe-hint { margin: 0; flex: 1 1 320px; color: var(--dsw-alias-label-secondary); font-size: 12px; line-height: 1.5; }
.dpe-counter { margin-left: auto; color: var(--dsw-alias-label-secondary); font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.dpe-field-error { margin: 0; color: var(--dsw-alias-state-error-primary); font-size: 12.5px; line-height: 1.5; }
.dpe-warning {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-state-warn-primary, var(--dsw-alias-border-l2));
  border-radius: 10px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-size: 12.5px;
  line-height: 1.5;
}
.dpe-warning-body { flex: 1; min-width: 0; display: flex; flex-direction: column; align-items: flex-start; gap: 8px; }
.dpe-warning-body p { margin: 0; }
.dpe-warning-list { margin: 0; padding-left: 18px; }
.dpe-warning-list li { margin: 0 0 2px; }
.dpe-warning-glyph { flex: none; margin-top: 1px; color: var(--dsw-alias-state-warn-primary, var(--dsw-alias-state-error-primary)); }
.dpe-warning-strong { font-weight: 600; }
.dpe-actions { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 8px; }
.dpe-page button { font-family: inherit; }
.dpe-primary, .dpe-secondary { cursor: pointer; transition: background-color .15s ease; }
.dpe-primary {
  border: none;
  border-radius: 999px;
  padding: 8px 16px;
  background: var(--dsw-alias-button-info-fill);
  color: var(--dsw-alias-label-on-color);
  font-size: 13px;
  font-weight: 600;
  line-height: 1.3;
}
.dpe-primary:hover:not(:disabled) { background: var(--dsw-alias-button-info-hover); }
.dpe-primary:disabled { opacity: .45; cursor: default; }
.dpe-secondary {
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  padding: 6px 12px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 12.5px;
  line-height: 1.3;
}
.dpe-secondary:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover); }
.dpe-secondary:disabled { opacity: .45; cursor: default; }
.dpe-page button:focus-visible, .dpe-page select:focus-visible, .dpe-page textarea:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.dpe-sr { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
@media (max-width: 640px) {
  .dpe-column { padding: 28px 20px 64px; }
  .dpe-title { font-size: 28px; }
  .dpe-card { padding: 16px 14px 14px; }
  .dpe-card-head { flex-wrap: wrap; }
  .dpe-textarea { min-height: 220px; }
  .dpe-counter { margin-left: 0; }
  .dpe-actions { justify-content: stretch; }
  .dpe-actions .dpe-primary, .dpe-actions .dpe-secondary { flex: 1 1 auto; }
}
@media (prefers-reduced-motion: reduce) {
  .dpe-page * { transition: none !important; animation: none !important; }
}
@media (pointer: coarse) {
  .dpe-primary, .dpe-secondary { min-height: 40px; }
  .dpe-select { min-height: 36px; }
}
`

    const ACTIVITY_CSS = `
.dpe-activity { display: flex; align-items: center; gap: 6px; min-width: 0; flex: none; }
.dpe-activity button { font-family: inherit; }
.dpe-trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
  transition: color .15s ease, background-color .15s ease;
}
.dpe-trigger:hover:not(:disabled) { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-hover); }
.dpe-trigger:disabled { opacity: .38; cursor: default; }
.dpe-trigger:focus-visible, .dpe-stop:focus-visible, .dpe-toast-dismiss:focus-visible {
  outline: 2px solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}
.dpe-running {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 1;
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
  line-height: 1.4;
}
.dpe-running-label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.dpe-stop {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  margin-left: auto;
  flex: none;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  padding: 4px 10px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 1.3;
  cursor: pointer;
}
.dpe-stop:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dpe-spinner { flex: none; animation: dpe-spin .8s linear infinite; }
@keyframes dpe-spin { to { transform: rotate(360deg); } }
.dpe-toast {
  position: fixed;
  left: 50%;
  bottom: 104px;
  transform: translateX(-50%);
  z-index: 2147483000;
  display: flex;
  align-items: center;
  gap: 10px;
  max-width: min(440px, calc(100vw - 32px));
  padding: 9px 12px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 12px;
  background: var(--dsw-alias-toast-bg, var(--dsw-alias-bg-layer-2));
  color: var(--dsw-alias-toast-label, var(--dsw-alias-label-primary));
  box-shadow: 0 10px 30px rgb(0 0 0 / .18);
  font-size: 12.5px;
  line-height: 1.45;
  pointer-events: auto;
}
.dpe-toast-error { border-color: var(--dsw-alias-state-error-primary); }
.dpe-toast-text { min-width: 0; overflow-wrap: anywhere; }
.dpe-toast-dismiss {
  flex: none;
  border: none;
  border-radius: 7px;
  padding: 3px 6px;
  background: transparent;
  color: inherit;
  font-size: 12px;
  text-decoration: underline;
  cursor: pointer;
}
.dpe-toast-dismiss:hover { background: var(--dsw-alias-interactive-bg-hover); }
.dpe-sr { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }
@media (prefers-reduced-motion: reduce) {
  .dpe-activity * { transition: none !important; animation: none !important; }
  .dpe-spinner { animation: none !important; }
}
@media (pointer: coarse) {
  .dpe-trigger { width: 38px; height: 38px; }
  .dpe-stop { min-height: 34px; }
}
`

    function PromptEnhancerIcon({ size = 18, strokeWidth = 1.8 }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        h('path', { d: 'M4 20l1.15-4.65L15.55 4.95a1.7 1.7 0 0 1 2.4 0l1.1 1.1a1.7 1.7 0 0 1 0 2.4L8.65 18.85 4 20Z' }),
        h('path', { d: 'M13.9 6.6l3.5 3.5' }),
        h('path', { d: 'M18.6 15.4c.25 1.3.95 2 2.25 2.25-1.3.25-2 .95-2.25 2.25-.25-1.3-.95-2-2.25-2.25 1.3-.25 2-.95 2.25-2.25Z' }),
      )
    }

    function StopGlyph() {
      return h('svg', { width: 11, height: 11, viewBox: '0 0 16 16', 'aria-hidden': true },
        h('rect', { x: 3, y: 3, width: 10, height: 10, rx: 2.5, fill: 'currentColor' }),
      )
    }

    function SpinnerGlyph() {
      return h('svg', { className: 'dpe-spinner', width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true },
        h('circle', { cx: 8, cy: 8, r: 6, fill: 'none', stroke: 'currentColor', strokeOpacity: 0.3, strokeWidth: 2 }),
        h('path', { d: 'M8 2a6 6 0 0 1 6 6', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round' }),
      )
    }

    function WarningGlyph() {
      return h('svg', {
        className: 'dpe-warning-glyph',
        width: 16,
        height: 16,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.9,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
      },
        h('path', { d: 'M12 4.5L21 20H3L12 4.5Z' }),
        h('path', { d: 'M12 10v4.5' }),
        h('path', { d: 'M12 17.2v.1' }),
      )
    }

    function LoadError({ message, onRetry }) {
      return h('div', { className: 'dpe-load-error', role: 'alert' },
        h('p', null, message || 'The Prompt Enhancer page could not load its settings.'),
        h('button', { type: 'button', className: 'dpe-secondary', onClick: onRetry }, 'Retry'),
      )
    }

    function ModelWarning({ model, providerName, failed, busy, onReset }) {
      const message = failed
        ? `The pinned model \u201C${model.model}\u201D could not be verified because the ${providerName} model list failed to load. It stays pinned until you change it.`
        : `The pinned model \u201C${model.model}\u201D from ${providerName} is no longer available in the model list. Enhancements will fail while it stays pinned. Switch to the chat model or choose another model below.`
      return h('div', { className: 'dpe-warning', role: 'alert' },
        h(WarningGlyph),
        h('div', { className: 'dpe-warning-body' },
          h('p', null, message),
          h('button', {
            type: 'button',
            className: 'dpe-secondary',
            onClick: onReset,
            disabled: busy !== '',
            title: 'Clear the pinned model. The system prompt is not changed.',
          }, busy === 'reset' ? 'Resetting\u2026' : 'Reset to chat model'),
        ),
      )
    }

    function ProviderFailures({ failures, busy, onRetry }) {
      return h('div', { className: 'dpe-warning', role: 'status' },
        h(WarningGlyph),
        h('div', { className: 'dpe-warning-body' },
          h('p', { className: 'dpe-warning-strong' }, 'Some providers did not report their models.'),
          h('ul', { className: 'dpe-warning-list' },
            failures.map((failure) => h('li', { key: failure.provider }, `${failure.name}: ${failure.message}`)),
          ),
          h('button', {
            type: 'button',
            className: 'dpe-secondary',
            onClick: onRetry,
            disabled: busy !== '',
          }, busy === 'models' ? 'Loading\u2026' : 'Retry'),
        ),
      )
    }

    function PromptEnhancerPage() {
      // Hook order matters for the lightweight test shim as well as React:
      // 0 loading, 1 loadError, 2 settings, 3 catalog, 4 promptText,
      // 5 modelChoice, 6 busy, 7 status.
      const [loading, setLoading] = useState(true)
      const [loadError, setLoadError] = useState('')
      const [settings, setSettings] = useState(null)
      const [catalog, setCatalog] = useState(null)
      const [promptText, setPromptText] = useState('')
      const [modelChoice, setModelChoice] = useState('none')
      const [busy, setBusy] = useState('')
      const [status, setStatus] = useState(null)
      const aliveRef = useRef(true)
      const busyRef = useRef('')

      function beginBusy(action) {
        if (busyRef.current !== '') return false
        busyRef.current = action
        setBusy(action)
        return true
      }

      function endBusy() {
        busyRef.current = ''
        if (aliveRef.current) setBusy('')
      }

      async function load() {
        setLoading(true)
        setLoadError('')
        try {
          const [settingsResponse, modelsResponse] = await Promise.all([
            apiRequest('settings'),
            apiRequest('models'),
          ])
          const nextSettings = readSettingsPayload(settingsResponse)
          const nextCatalog = readCatalogPayload(modelsResponse)
          if (!aliveRef.current) return
          setSettings(nextSettings)
          setCatalog(nextCatalog)
          setPromptText(nextSettings.systemPrompt)
          setModelChoice(choiceForModel(nextSettings.model))
          setStatus(null)
        } catch (error) {
          if (aliveRef.current) setLoadError(error?.message || 'The Prompt Enhancer page could not load its settings.')
        } finally {
          if (aliveRef.current) setLoading(false)
        }
      }

      async function refreshCatalog() {
        if (!beginBusy('models')) return
        try {
          const nextCatalog = readCatalogPayload(await apiRequest('models'))
          if (!aliveRef.current) return
          setCatalog(nextCatalog)
          setStatus(null)
        } catch (error) {
          if (aliveRef.current) {
            setStatus({ tone: 'error', text: error?.message || 'Could not reload the model list. Try again.' })
          }
        } finally {
          endBusy()
        }
      }

      async function save() {
        if (!settings || busyRef.current !== '' || promptProblem(promptText, settings.limits.maxPromptChars) !== '') return
        const body = settingsPatchFor(settings, promptText, modelChoice)
        if (Object.keys(body).length === 0) return
        if (!beginBusy('save')) return
        setStatus({ tone: 'info', text: 'Saving changes\u2026' })
        try {
          const payload = readSettingsPayload(await apiRequest('settings', {
            method: 'PUT',
            body: JSON.stringify(body),
          }))
          if (!aliveRef.current) return
          setSettings(payload)
          setPromptText(payload.systemPrompt)
          setModelChoice(choiceForModel(payload.model))
          setStatus({ tone: 'success', text: 'Settings saved.' })
        } catch (error) {
          if (aliveRef.current) {
            setStatus({ tone: 'error', text: error?.message || 'The settings could not be saved. Try again.' })
          }
        } finally {
          endBusy()
        }
      }

      async function restoreDefault() {
        if (!settings || !beginBusy('restore')) return
        setStatus({ tone: 'info', text: 'Restoring the default system prompt\u2026' })
        try {
          const payload = readSettingsPayload(await apiRequest('settings', {
            method: 'PUT',
            body: JSON.stringify({ systemPrompt: null }),
          }))
          if (!aliveRef.current) return
          setSettings(payload)
          setPromptText(payload.systemPrompt)
          setStatus({ tone: 'success', text: 'Default system prompt restored. The model preference was not changed.' })
        } catch (error) {
          if (aliveRef.current) {
            setStatus({ tone: 'error', text: error?.message || 'The default system prompt could not be restored. Try again.' })
          }
        } finally {
          endBusy()
        }
      }

      async function resetModel() {
        if (!settings || !beginBusy('reset')) return
        setStatus({ tone: 'info', text: 'Resetting the pinned model\u2026' })
        try {
          const payload = readSettingsPayload(await apiRequest('settings', {
            method: 'PUT',
            body: JSON.stringify({ model: null }),
          }))
          if (!aliveRef.current) return
          setSettings(payload)
          setModelChoice('none')
          setStatus({ tone: 'success', text: 'Pinned model reset. Enhancements now follow the chat model.' })
        } catch (error) {
          if (aliveRef.current) {
            setStatus({ tone: 'error', text: error?.message || 'The pinned model could not be reset. Try again.' })
          }
        } finally {
          endBusy()
        }
      }

      useEffect(() => {
        aliveRef.current = true
        return () => { aliveRef.current = false }
      }, [])

      useEffect(() => {
        void load()
      }, [])

      let content
      if (loading) {
        content = h('div', { className: 'dpe-loading', role: 'status', 'aria-live': 'polite' }, 'Loading settings\u2026')
      } else if (loadError) {
        content = h(LoadError, { message: loadError, onRetry: () => { void load() } })
      } else if (settings && catalog) {
        const maxPromptChars = settings.limits.maxPromptChars
        const problem = promptProblem(promptText, maxPromptChars)
        const patchBody = settingsPatchFor(settings, promptText, modelChoice)
        const dirty = Object.keys(patchBody).length > 0
        const busyNow = busy !== ''
        const savedModel = settings.model
        const savedChoice = choiceForModel(savedModel)
        const savedListed = savedModel === null
          || catalog.groups.some((group) => group.id === savedModel.provider
            && group.models.some((model) => model.id === savedModel.model))
        const savedMissing = savedModel !== null && !savedListed
        const savedFailure = savedModel === null
          ? undefined
          : catalog.failures.find((failure) => failure.provider === savedModel.provider)
        const savedProviderName = savedFailure?.name
          ?? (savedModel === null ? '' : catalog.groups.find((group) => group.id === savedModel.provider)?.name ?? savedModel.provider)
        const showUnavailableOption = savedMissing && modelChoice === savedChoice
        const providerGroups = catalog.groups.filter((group) => group.models.length > 0)
        const saveDisabled = busyNow || dirty === false || problem !== ''
        const restoreDisabled = busyNow || (!settings.customPrompt && promptText.trim() === settings.defaultSystemPrompt.trim())

        content = [
          h('section', { key: 'model', className: 'dpe-card', 'aria-labelledby': 'dpe-model-title' },
            h('div', { className: 'dpe-card-head' },
              h('div', null,
                h('h2', { id: 'dpe-model-title', className: 'dpe-section-title' }, 'Enhancement model'),
                h('p', { className: 'dpe-section-note' }, 'Choose which model rewrites drafts. Pinning a model here never changes the model selected in the chat.'),
              ),
            ),
            h('label', { className: 'dpe-field', htmlFor: 'dpe-model-select' },
              h('span', { className: 'dpe-label' }, 'Model'),
              h('select', {
                id: 'dpe-model-select',
                className: 'dpe-select',
                value: modelChoice,
                disabled: busyNow,
                onChange: (event) => setModelChoice(event.target.value),
              },
                h('option', { value: 'none' }, 'Use the model selected in chat (default)'),
                showUnavailableOption
                  ? h('option', { value: savedChoice, disabled: true },
                      `Pinned: ${savedModel.provider} / ${savedModel.model} (${savedFailure ? 'not verified' : 'unavailable'})`)
                  : null,
                providerGroups.map((group) => h('optgroup', { key: group.id, label: group.name },
                  group.models.map((model) => h('option', {
                    key: `${group.id}/${model.id}`,
                    value: encodeModelChoice(group.id, model.id),
                    title: model.description ?? model.id,
                  }, model.name)),
                )),
              ),
            ),
            savedMissing
              ? h(ModelWarning, {
                  model: savedModel,
                  providerName: savedProviderName,
                  failed: savedFailure !== undefined,
                  busy: busy,
                  onReset: () => { void resetModel() },
                })
              : null,
            catalog.failures.length > 0
              ? h(ProviderFailures, {
                  failures: catalog.failures,
                  busy: busy,
                  onRetry: () => { void refreshCatalog() },
                })
              : null,
            catalog.failures.length === 0 && providerGroups.length === 0
              ? h('p', { className: 'dpe-hint' }, 'No models are listed by DSH right now. Enhancements use the model selected in the chat when one is available.')
              : null,
          ),
          h('section', { key: 'prompt', className: 'dpe-card', 'aria-labelledby': 'dpe-system-title' },
            h('div', { className: 'dpe-card-head' },
              h('div', null,
                h('h2', { id: 'dpe-system-title', className: 'dpe-section-title' }, 'System prompt'),
                h('p', { className: 'dpe-section-note' }, 'Instructions every enhancement follows, in every session. The draft is sent separately as user text, so this prompt is never answered or executed.'),
              ),
              h('span', { className: `dpe-badge${settings.customPrompt ? ' dpe-badge-custom' : ''}` }, settings.customPrompt ? 'Custom' : 'Default'),
            ),
            h('label', { className: 'dpe-label', htmlFor: 'dpe-system-prompt' }, 'Instructions for the enhancement model'),
            h('textarea', {
              id: 'dpe-system-prompt',
              name: 'dpe-system-prompt',
              className: 'dpe-textarea',
              value: promptText,
              rows: 16,
              maxLength: maxPromptChars,
              spellCheck: true,
              autoComplete: 'off',
              disabled: busy === 'save' || busy === 'restore',
              'aria-describedby': 'dpe-prompt-hint dpe-prompt-counter',
              onChange: (event) => setPromptText(event.target.value),
            }),
            h('div', { className: 'dpe-under' },
              h('p', { id: 'dpe-prompt-hint', className: 'dpe-hint' }, 'Replace the built-in instructions or restore them at any time. The prompt applies to all sessions; changes apply to the next enhancement.'),
              h('span', { id: 'dpe-prompt-counter', className: 'dpe-counter', 'aria-label': `${promptText.length} of ${maxPromptChars} characters used` }, `${promptText.length} / ${maxPromptChars}`),
            ),
            problem !== '' ? h('p', { className: 'dpe-field-error', role: 'alert' }, problem) : null,
            h('div', { className: 'dpe-actions', 'aria-busy': busy === 'save' || busy === 'restore' ? 'true' : undefined },
              h('button', {
                type: 'button',
                className: 'dpe-secondary',
                onClick: () => { void restoreDefault() },
                disabled: restoreDisabled,
                title: 'Clear the custom system prompt. The model preference is not changed.',
              }, busy === 'restore' ? 'Restoring\u2026' : 'Restore default'),
              h('button', {
                type: 'button',
                className: 'dpe-primary',
                onClick: () => { void save() },
                disabled: saveDisabled,
              }, busy === 'save' ? 'Saving\u2026' : 'Save changes'),
            ),
          ),
        ]
      } else {
        content = h(LoadError, { message: 'The Prompt Enhancer page could not load its settings.', onRetry: () => { void load() } })
      }

      return h('section', { className: 'dpe-page', 'aria-label': 'Prompt Enhancer' },
        h('style', null, PAGE_CSS),
        h('div', { className: 'dpe-scroll' },
          h('div', { className: 'dpe-column' },
            h('header', { className: 'dpe-header' },
              h('div', null,
                h('h1', { className: 'dpe-title' }, 'Prompt Enhancer'),
                h('p', { className: 'dpe-lede' }, 'Rewrite a rough draft into a clear, specific prompt without leaving the composer. Enhance uses up to the last 10 text messages from the current chat as context and writes the improved text back into your draft; it never sends the message.'),
              ),
            ),
            h('p', { className: 'dpe-rules' }, 'Follows the chat model by default; a pinned model always wins; editable system prompt applies to all sessions; changes apply to next enhancement.'),
            h('p', { className: 'dpe-status', role: 'status', 'aria-live': 'polite' }, status && status.tone !== 'error' ? status.text : ''),
            h('p', { className: 'dpe-status dpe-status-error', role: 'alert', 'aria-live': 'assertive' }, status && status.tone === 'error' ? status.text : ''),
            content,
          ),
        ),
      )
    }

    function EnhanceActivity(props) {
      const { locked, onActiveChange, sessionId, useInput, useChat, inputActions, modelStore, useDocumentPortal } = props ?? {}
      const input = typeof useInput === 'function' ? useInput((state) => state) : undefined
      // Select only the stable slices the history needs: the legacy node array
      // on DSH 0.3, or the ordered keys and keyed store on DSH 0.4. Nodes are
      // read live at Enhance time so a just-settled reply is included.
      const legacyChatNodes = typeof useChat === 'function' ? useChat((state) => state?.legacy?.nodes) : undefined
      const chatOrder = typeof useChat === 'function' ? useChat((state) => state?.order) : undefined
      const chatNodeStore = typeof useChat === 'function' ? useChat((state) => state?.nodes) : undefined
      const chatSnapshot = Array.isArray(legacyChatNodes)
        ? { legacy: { nodes: legacyChatNodes } }
        : { order: chatOrder, nodes: chatNodeStore }
      const modelState = useModelDirectory(modelStore)
      const Portal = typeof useDocumentPortal === 'function' ? useDocumentPortal() : undefined

      // Hook order: 0 pending, 1 notice (the test shim overrides these).
      const [pending, setPending] = useState(false)
      const [notice, setNotice] = useState(null)

      const aliveRef = useRef(true)
      const requestRef = useRef(null)
      const activeRef = useRef(false)
      const generationRef = useRef(0)
      const noticeSeqRef = useRef(0)
      const latestInputRef = useRef(input)
      const latestSessionRef = useRef(sessionId)
      const previousSessionRef = useRef(sessionId)
      const onActiveChangeRef = useRef(onActiveChange)
      const inputActionsRef = useRef(inputActions)
      const modelStateRef = useRef(modelState)
      const historyRef = useRef(chatSnapshot)
      const reasonIdRef = useRef(null)
      if (reasonIdRef.current === null) reasonIdRef.current = `dpe-activity-reason-${++nextActivityReasonId}`

      latestInputRef.current = input
      latestSessionRef.current = sessionId
      onActiveChangeRef.current = onActiveChange
      inputActionsRef.current = inputActions
      modelStateRef.current = modelState
      historyRef.current = chatSnapshot

      function setActivity(active) {
        if (activeRef.current === active) return
        activeRef.current = active
        try {
          onActiveChangeRef.current?.(active)
        } catch {
          // The owner's state callback must not break enhancement handling.
        }
      }

      function releaseActivity() {
        activeRef.current = false
        try {
          onActiveChangeRef.current?.(false)
        } catch {
          // Cleanup must still complete.
        }
      }

      function showNotice(tone, text) {
        if (!aliveRef.current) return
        noticeSeqRef.current += 1
        setNotice({ id: noticeSeqRef.current, tone, text })
      }

      function abortRequest() {
        ++generationRef.current
        const current = requestRef.current
        requestRef.current = null
        if (current) {
          try {
            current.controller.abort()
          } catch {
            // Abort is best effort.
          }
        }
      }

      useEffect(() => {
        aliveRef.current = true
        return () => {
          aliveRef.current = false
          abortRequest()
          releaseActivity()
        }
      }, [])

      useEffect(() => {
        if (previousSessionRef.current === sessionId) return
        previousSessionRef.current = sessionId
        abortRequest()
        setPending(false)
        setNotice(null)
        if (activeRef.current) releaseActivity()
      }, [sessionId])

      useEffect(() => {
        if (!notice) return undefined
        const timer = setTimeout(() => {
          if (aliveRef.current) setNotice(null)
        }, notice.tone === 'error' ? 12000 : 4500)
        return () => clearTimeout(timer)
      }, [notice])

      async function handleEnhance() {
        if (requestRef.current !== null) return
        const state = latestInputRef.current
        const actions = inputActionsRef.current
        if (!canEnhanceDraft(state, locked, pending, Boolean(actions))) return
        const captured = { text: state.draft, revision: state.draftRev, sessionId }
        const controller = new AbortController()
        const generation = ++generationRef.current
        requestRef.current = { controller, generation, captured }
        setPending(true)
        setNotice(null)
        setActivity(true)

        const current = modelStateRef.current?.current
        const chatSelection = current && typeof current.provider === 'string' && typeof current.model === 'string'
          ? {
              provider: current.provider,
              model: current.model,
              ...(typeof current.reasoningEffort === 'string' && current.reasoningEffort.length > 0
                ? { reasoningEffort: current.reasoningEffort }
                : {}),
            }
          : undefined
        const recentHistory = recentChatMessages(historyRef.current)

        let payload
        try {
          payload = await apiRequest('enhance', {
            method: 'POST',
            signal: controller.signal,
            body: JSON.stringify({
              text: captured.text,
              ...(chatSelection === undefined ? {} : { chatSelection }),
              ...(recentHistory.length === 0 ? {} : { history: recentHistory }),
            }),
          })
        } catch (error) {
          if (generationRef.current !== generation) return
          requestRef.current = null
          if (aliveRef.current) setPending(false)
          setActivity(false)
          if (!aliveRef.current) return
          if (error?.code === 'aborted' || controller.signal.aborted) {
            showNotice('info', 'Enhancement stopped. Your draft is unchanged.')
          } else {
            showNotice('error', error?.message || 'The prompt could not be enhanced. Try again.')
          }
          return
        }
        if (generationRef.current !== generation || !aliveRef.current) return
        requestRef.current = null
        setPending(false)
        setActivity(false)

        const enhancedText = typeof payload?.enhancedText === 'string' ? payload.enhancedText.trim() : ''
        if (enhancedText.length === 0) {
          showNotice('error', 'The service returned an empty prompt. Try again.')
          return
        }
        const live = latestInputRef.current
        const unchanged = live !== undefined && captured.sessionId === latestSessionRef.current
          && live.draft === captured.text
          && live.draftRev === captured.revision
          && live.phase === 'plain'
          && !(Array.isArray(live.occurrences) && live.occurrences.length > 0)
        if (!unchanged) {
          showNotice('info', 'Your draft changed while enhancing, so the result was discarded.')
          return
        }
        try {
          actions.setDraft(enhancedText)
        } catch {
          showNotice('error', 'The enhanced prompt could not be inserted into the draft. Your draft is unchanged.')
          return
        }
        showNotice('info', 'Prompt enhanced.')
      }

      function handleStop() {
        const current = requestRef.current
        if (!current) return
        try {
          current.controller.abort()
        } catch {
          // Abort is best effort.
        }
      }

      const state = input
      const hasActions = Boolean(inputActions)
      const runnable = canEnhanceDraft(state, locked, pending, hasActions)
      const reason = disabledReason(state, locked, pending)

      const rootProps = { className: 'dpe-activity' }
      if (pending) rootProps['aria-busy'] = true

      return h('div', rootProps,
        h('style', null, ACTIVITY_CSS),
        pending
          ? h('div', { className: 'dpe-running' },
              h(SpinnerGlyph),
              h('span', { className: 'dpe-running-label', role: 'status', 'aria-live': 'polite' }, 'Enhancing prompt\u2026'),
              h('button', {
                type: 'button',
                className: 'dpe-stop',
                onClick: handleStop,
                'aria-label': 'Stop enhancing prompt',
                title: 'Stop enhancing without changing your draft',
              }, h(StopGlyph), h('span', null, 'Stop')),
            )
          : h('button', {
              type: 'button',
              className: 'dpe-trigger',
              onClick: () => { void handleEnhance() },
              disabled: !runnable,
              'aria-label': 'Enhance prompt with AI',
              'aria-describedby': runnable ? undefined : reasonIdRef.current,
              title: reason,
            }, h(PromptEnhancerIcon, { size: 17, strokeWidth: 1.8 })),
        !pending && !runnable
          ? h('span', { id: reasonIdRef.current, className: 'dpe-sr' }, reason)
          : null,
        notice && Portal
          ? h(Portal, null,
              h('div', {
                key: notice.id,
                className: `dpe-toast${notice.tone === 'error' ? ' dpe-toast-error' : ''}`,
                role: notice.tone === 'error' ? 'alert' : 'status',
                'aria-live': notice.tone === 'error' ? 'assertive' : 'polite',
              },
                h('span', { className: 'dpe-toast-text' }, notice.text),
                h('button', {
                  type: 'button',
                  className: 'dpe-toast-dismiss',
                  onClick: () => { if (aliveRef.current) setNotice(null) },
                  'aria-label': 'Dismiss message',
                }, 'Dismiss'),
              ),
            )
          : null,
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: 'prompt-enhancer',
          order: 28,
          label: () => 'Prompt Enhancer',
        }, PromptEnhancerIcon))
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: 'prompt-enhancer',
        }, PromptEnhancerPage))
        const registerActivity = (targetSlots, models) => {
          targetSlots.inject('conversation.input.activity', () => targetSlots.register({
            name: 'conversation.input.activity',
            inject: (sessionId) => ({ modelStore: models.directoryFor(sessionId).store }),
          }, EnhanceActivity))
        }
        if (typeof ctx.inject === 'function') {
          ctx.inject(['slots', 'modelDirectories'], (scope) => {
            registerActivity(scope.slots, scope.modelDirectories)
          })
        } else if (ctx.modelDirectories && typeof ctx.modelDirectories.directoryFor === 'function') {
          registerActivity(ctx.slots, ctx.modelDirectories)
        }
      },
    }
  },
})
