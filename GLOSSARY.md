# Glossary plugin

The domain language of the Glossary plugin: terms the learner collects from lessons, the context each term belongs to, and how terms become **Active** in chats. This file defines the plugin's own vocabulary — the learner's terms are data, not definitions here.

## Language

**Term**:
One sense of a word or phrase the learner collects: its spelling, its **Definition**, and its **Context**. Homonyms are separate Terms ("лук" as onion and "лук" from "look" are two Terms).
_Avoid_: word, entry, vocabulary item

**Definition**:
What the Term means, in the learner's words.
_Avoid_: description, meaning

**Context**:
The situation a Term belongs to, captured as the text surrounding the moment the term was coined in its **Lesson**. A Term is only **Active** where the **Message window** matches its Context.
_Avoid_: scope, topic, keywords

**Lesson**:
One teacher chat session. The unit that Terms originate from.
_Avoid_: course, module, session

**Origin**:
The exact place a Term was coined: its Lesson plus the message it came from.
_Avoid_: source, provenance

**Occurrence**:
A place in an assistant message where a Term's spelling appears, matched inflection-tolerantly.
_Avoid_: hit, match (a match is the context judgment)

**Message window**:
An assistant message together with its two neighboring messages on each side — the text a Term's Context is compared against.
_Avoid_: snippet, chunk

**Active**:
A Term is active in a Message window when its Context matches the window at or above the **Threshold**.
_Avoid_: highlighted (Highlight is the future visual layer)

**Confidence**:
How strongly a Message window matches a Term's Context, from 0 to 1.
_Avoid_: score, similarity

**Threshold**:
The minimum Confidence at which a Term counts as **Active**; a setting.
_Avoid_: cutoff, sensitivity

**Glossary tab**:
The plugin's view listing all Terms, grouped by Lesson, with search, editing, export, and per-chat **Activity**.
_Avoid_: panel, page

**Activity**:
The set of Terms currently **Active** in a given chat, with their Confidence, shown in the Glossary tab.
_Avoid_: matches, scan results

**Highlight**:
Accent-background marking of an **Occurrence** with a tooltip showing the Definition and originating Lesson — deferred until the app offers a prose-decoration API.
_Avoid_: underline, annotation
