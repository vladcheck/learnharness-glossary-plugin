# Terms are sense-bound; activation is pure content matching

---
Status: accepted
---

Homonyms ("лук" = onion / weapon / anglicism from "look") must not collapse into one entry, so a **Term** carries one sense: spelling + definition + **Context** (the captured origin-window text from the lesson where it was coined). The learner chose pure content matching over lesson-scoped activation: a term becomes **Active** wherever a message window's similarity to its Context clears the threshold — chat identity grants no privilege, not even the origin chat.

Considered Options: keyword/stem scoring only (deterministic but weakest semantics); per-message LLM judging via the app's model slots (token cost, latency, needs a configured model); local in-plugin multilingual embeddings (chosen — offline, free, closest to the learner's "context is inferred" intent, and the plugin API exposes no embedding endpoint anyway: the host removed embeddings from its own knowledge graph in its wave-7 collapse).

Consequences: first run downloads a ~120 MB model into the plugin data dir; editing a Term's Context re-embeds it; a term may activate in any chat where its sense genuinely appears.
