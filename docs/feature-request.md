# Feature request: per-occurrence decoration of rendered chat prose

> Upstream target: https://github.com/amosblomqvist/learnharness (issue text draft; app v0.7.0, plugin API v1)

## Summary

Plugins can render fenced code blocks (`registerCodeBlock`), tool-result cards (`registerToolRenderer`), and intercept learner submissions — but there is no sanctioned way to decorate the rendered prose of assistant messages. I'd like to build a **Glossary plugin** (personal vocabulary: a term is one *sense* — spelling + definition + the context it was coined in — so homonyms like "лук" onion vs. "лук" from "look" stay separate) whose core UX is: inside chat messages, a matching occurrence gets an accent background, and hovering shows a tooltip with the definition and the lesson it came from.

Today that UX is impossible through the public API, so v1 ships only the engine (local multilingual embeddings, term storage, per-chat "active terms" activity in a tab). This request asks for the missing extension points.

## What I'm asking for

1. **Inline text decoration hook** — the inline-level sibling of `registerCodeBlock`. Something shaped like:
   ```ts
   ctx.registerTextDecorator({
     decorate(textNode): Array<{ range: [start, end]; render(props, signal): HTMLElement }>
   })
   ```
   participating in the shared extensible Markdown pipeline the way fence hooks do (the authoring docs note fence hooks "participate in shared extensible Markdown" — text nodes have no equivalent). It must be stream/edit-safe: re-applied after message edits and streaming updates, scoped to mount lifetimes like every other renderer.

2. **A passive popover/tooltip primitive** — the interaction contract already names "passive tooltips" as a host-owned layer that doesn't own Escape/focus; exposing one to plugins (anchor element + content) would let plugins render consistent tooltips without importing host components.

3. **Current-session visibility for app-level views** — a sidebar `registerView` cannot tell which chat is open (no `context.view` outside session-scoped surfaces, and no event carries it). A `currentChatId` on the view context, or a notification on chat switching, would let plugins show per-chat state without DOM sniffing.

## Why this shape

- The semantics are already computed offline: occurrence detection (Snowball-stemmed word matching) and context confidence (local embeddings vs. threshold) run in the plugin's backend with per-message caching — decoration is the only missing layer, and confidence can even drive tooltip content.
- DOM-level decoration is technically possible (plugins are trusted in-page code) but deliberately avoided: it bypasses the SDK guardrails and silently breaks when the chat DOM changes across app updates — exactly the fragility the extension points exist to prevent.

Happy to contribute a reference implementation against whatever shape fits the host's renderer.
