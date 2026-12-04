# In-chat highlighting deferred until upstream offers a prose-decoration API

---
Status: accepted
---

Highlighting **Occurrences** with an accent background + tooltip is the plugin's namesake UX, but the plugin API v1 has no hook into rendered chat prose — only fenced code blocks (`registerCodeBlock`), tool-result cards, and submission interception. Plugins run unsandboxed in the page, so direct DOM mutation would work today, but it bypasses the SDK's own guardrails ("use controlled ctx.ui helpers, not private imports or DOM-dependent styling") and breaks silently when the app updates its chat DOM; the learner chose the conservative path.

Decision: v1 ships the full engine (storage, embedding pipeline, stemmer, per-chat **Activity** in the Glossary tab) and defers Highlight + tooltip until the app offers a sanctioned extension point. A feature request upstream documents the minimal asks: per-occurrence decoration of rendered assistant text, and current-session access from app-level views.

Consequences: the core visual feature lands later; the engine is exercised end-to-end by Activity; the feature request carries the design (context + confidence + threshold semantics) so the future API can serve it directly.
