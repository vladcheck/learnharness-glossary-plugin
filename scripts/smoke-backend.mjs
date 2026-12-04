#!/usr/bin/env node
/**
 * Backend smoke test for the Glossary plugin.
 *
 * Imports dist/backend.cjs, activates it against a FAKE plugin backend
 * context (temp dataDirectory, handle/call registry, event recorder,
 * stubbed learning data) and exercises the whole op surface with the real
 * local embedding model (~120 MB download on first run, cached in
 * .smoke-data/model-cache).
 *
 * Run: node scripts/smoke-backend.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url)),
  require2 = createRequire(import.meta.url),
  backend = require2(path.join(root, "dist", "backend.cjs")),
  { activate } = backend;
assert.equal(typeof activate, "function", "dist/backend.cjs must export activate");

// Fresh plugin data, but keep model-cache across runs (big download).
const dataDirectory = path.join(root, ".smoke-data");
for (const entry of ["terms.json", "settings.json", "cache", "exports"]) {
  fs.rmSync(path.join(dataDirectory, entry), { force: true, recursive: true });
}
fs.mkdirSync(dataDirectory, { recursive: true });

// -- fake backend context --

const eventLog = [],
  eventListeners = new Set(),
  events = {
    emit(topic, data) {
      eventLog.push({ data, topic });
      for (const listener of eventListeners) {
        listener({ topic, data });
      }
    },
    on(listener) {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
  },
  handlers = new Map(),
  call = async (name, input) => {
    const handler = handlers.get(name);
    assert.ok(handler, `op not registered: ${name}`);
    return handler(input);
  },
  user = (id, text) => ({ content: text, id, role: "user", timestamp: 0 }),
  assistant = (id, text) => ({
    content: [{ type: "text", text }],
    id,
    role: "assistant",
    timestamp: 0,
  }),
  chatLearning = {
    createdAt: "2026-12-01T10:00:00.000Z",
    id: "chat-learning",
    kind: "teach",
    messages: [
      user("l-u1", "Как сказать про чужой стиль по-английски?"),
      assistant(
        "l-a1",
        "We say look: 'I love your look'. The Russian word 'лук' in fashion talk is borrowed from the English word 'look'.",
      ),
    ],
    title: "Style & Fashion — English practice",
    updatedAt: "2026-12-01T11:00:00.000Z",
  },
  chatCooking = {
    createdAt: "2026-12-02T10:00:00.000Z",
    id: "chat-cooking",
    kind: "teach",
    messages: [
      user("c-u1", "Что бы сварить на ужин?"),
      assistant(
        "c-a1",
        "Свари суп. Сначала нарежь лук и морковь; когда лук станет золотистым, добавь бульон — получится луковый суп.",
      ),
    ],
    title: "Кухня: готовим суп",
    updatedAt: "2026-12-02T11:00:00.000Z",
  },
  // Two windows in one chat, five messages apart so they do not overlap.
  chatMixed = {
    createdAt: "2026-12-03T10:00:00.000Z",
    id: "chat-mixed",
    kind: "teach",
    messages: [
      user("m-u1", "Как описать стиль по-английски?"),
      assistant(
        "m-a1",
        "Мы говорим look: 'I love your look'. Русское слово 'лук' в разговоре о моде заимствовано из английского 'look'.",
      ),
      user("m-u2", "How do you say outfit then?"),
      user("m-u3", "Interesting, thanks!"),
      user("m-u4", "Ладно, теперь про готовку: что делаем с луком дальше?"),
      user("m-u5", "Нарезать мелко?"),
      assistant(
        "m-a2",
        "Свари суп: сначала нарежь лук и морковь; когда лук станет золотистым, добавь бульон — получится луковый суп.",
      ),
      user("m-u6", "А морковь когда добавлять?"),
      user("m-u7", "Понял, спасибо!"),
    ],
    title: "Mixed practice",
    updatedAt: "2026-12-03T11:00:00.000Z",
  },
  chats = new Map([chatLearning, chatCooking, chatMixed].map((chat) => [chat.id, chat])),
  learning = {
    directory: "/nonexistent",
    getSession: (id) => chats.get(id) ?? null,
    listSessions: () =>
      [...chats.values()].map(({ id, title, createdAt, updatedAt, kind }) => ({
        id,
        title,
        createdAt,
        updatedAt,
        kind,
        busy: false,
        compacting: false,
      })),
  },
  ctx = {
    agents: {},
    cleanup() {},
    createBackgroundTool() {
      throw new Error("not used in smoke");
    },
    dataDirectory,
    directory: root,
    events,
    handle(name, handler) {
      handlers.set(name, handler);
      return () => handlers.delete(name);
    },
    inference: {},
    learning,
    manifest: {
      apiVersion: 1,
      backend: "backend.cjs",
      id: "glossary",
      minAppVersion: "0.7.0",
      name: "Glossary",
      version: "0.1.0",
    },
    registerInstructions: () => () => {},
    registerProblemType: () => () => {},
    registerQuestionType: () => () => {},
    registerTools: () => () => {},
    signal: new AbortController().signal,
    workers: {},
  },
  report = (label, value) => console.log(`\n== ${label} ==\n${JSON.stringify(value, null, 2)}`);

// -- run --

console.log(`Activating glossary backend from ${path.join(root, "dist", "backend.cjs")}`);
console.log(`dataDirectory: ${dataDirectory}`);
const cleanup = activate(ctx),
  expectedOps = [
    "terms-list",
    "terms-upsert",
    "terms-delete",
    "terms-export",
    "activity-scan",
    "settings-get",
    "settings-set",
    "chats-list",
  ];
assert.deepEqual([...handlers.keys()], expectedOps);
console.log("\nAll 8 ops registered:", [...handlers.keys()].join(", "));

// Settings roundtrip with clamping (0.50–0.95)
let { settings } = await call("settings-get", {});
assert.deepEqual(settings, { autoScanOpenChat: true, threshold: 0.75 });
report("settings/get (defaults)", settings);

settings = (await call("settings-set", { settings: { threshold: 0.2 } })).settings;
assert.equal(settings.threshold, 0.5, "threshold below 0.50 clamps to 0.50");
settings = (await call("settings-set", { settings: { threshold: 0.99 } })).settings;
assert.equal(settings.threshold, 0.95, "threshold above 0.95 clamps to 0.95");
settings = (await call("settings-set", { settings: { autoScanOpenChat: false } })).settings;
assert.equal(settings.autoScanOpenChat, false);
settings = (await call("settings-set", { settings: { threshold: 0.5 } })).settings;
report("settings after clamped sets", settings);
const storedSettings = JSON.parse(
  fs.readFileSync(path.join(dataDirectory, "settings.json"), "utf8"),
);
assert.deepEqual(storedSettings, { settings, version: 1 });
console.log("settings.json persisted:", JSON.stringify(storedSettings));
await assert.rejects(
  call("settings-set", { settings: { threshold: "high" } }),
  /settings\.threshold must be a finite number/,
);

// Chats/list
const chatList = await call("chats-list", {});
assert.equal(chatList.chats.length, 3);
report("chats-list", chatList);

// Terms/upsert: two senses of "лук"
const lookTerm = (
    await call("terms-upsert", {
      term: {
        context:
          "English lesson about the word look. We say look: 'I love your look'. The Russian word 'лук' in fashion talk is borrowed from the English word 'look' — it means the outfit, the way someone dresses.",
        definition: "Англицизм из английского look: образ, стиль, внешнее вид.",
        form: "лук",
        lessonChatId: "chat-learning",
        lessonTitle: "Style & Fashion — English practice",
        originMessageId: "l-a1",
        originQuote: "I love your look",
      },
    })
  ).term,
  onionTerm = (
    await call("terms-upsert", {
      term: {
        context:
          "Готовим суп. Сначала нарежь лук и морковь; когда лук станет золотистым, добавь бульон — получится луковый суп. Лук — основа многих супов.",
        definition: "Овощ: основа супов и жарки.",
        form: "лук",
        lessonChatId: "chat-cooking",
        lessonTitle: "Кухня: готовим суп",
        originMessageId: "c-a1",
        originQuote: "Сначала нарежь лук и морковь",
      },
    })
  ).term;
assert.ok(
  !("embedding" in lookTerm) && !("embedding" in onionTerm),
  "RPC meta must not carry embeddings",
);
report("terms/upsert metas", [lookTerm, onionTerm]);

// Embeddings are non-null 384-dim in plugin-owned storage
const storedTerms = JSON.parse(fs.readFileSync(path.join(dataDirectory, "terms.json"), "utf8"));
assert.equal(storedTerms.version, 1);
assert.equal(storedTerms.terms.length, 2);
for (const term of storedTerms.terms) {
  assert.ok(
    Array.isArray(term.embedding),
    `term ${term.form} (${term.definition.slice(0, 12)}…) must be embedded`,
  );
  assert.equal(term.embedding.length, 384, "embedding is 384-dimensional");
  assert.equal(term.embeddingModel, "Xenova/paraphrase-multilingual-MiniLM-L12-v2");
  console.log(
    `embedded "${term.form}" [${term.definition.slice(0, 24)}…]: dim=${term.embedding.length} ` +
      `norm=${Math.hypot(...term.embedding).toFixed(6)}`,
  );
}

// Activity/scan on the two single-sense probe chats
const scanLearning = await call("activity-scan", { chatId: "chat-learning" }),
  scanCooking = await call("activity-scan", { chatId: "chat-cooking" });
report("activity/scan chat-learning (look window)", scanLearning);
report("activity/scan chat-cooking (onion window)", scanCooking);
assert.equal(scanLearning.chatTitle, chatLearning.title);
assert.equal(scanLearning.scannedMessages, 1);
assert.equal(scanLearning.pendingMessages, 0);

const byId = (report_, termId) => report_.items.find((item) => item.termId === termId),
  lookInLearning = byId(scanLearning, lookTerm.id),
  onionInCooking = byId(scanCooking, onionTerm.id);
assert.ok(
  lookInLearning && onionInCooking,
  "same-sense items present above the 0.50 threshold floor",
);
assert.equal(lookInLearning.messageId, "l-a1");
assert.equal(onionInCooking.messageId, "c-a1");

// All four window×term confidences: cross-sense pairs legitimately fall below
// The 0.50 clamp floor and are filtered from report items, so the harness
// Recomputes them from the plugin's own persisted vectors (term embedding ×
// Cached window embedding — both are plain L2-normalized dot products).
const cosineOf = (a, b) => {
    let dot = 0;
    for (let index = 0; index < a.length; index++) {
      dot += a[index] * b[index];
    }
    return Math.min(1, Math.max(0, dot));
  },
  termEmbedding = (termId) => {
    const term = JSON.parse(
      fs.readFileSync(path.join(dataDirectory, "terms.json"), "utf8"),
    ).terms.find((candidate) => candidate.id === termId);
    assert.ok(term && Array.isArray(term.embedding), `embedding stored for ${termId}`);
    return term.embedding;
  },
  windowEmbedding = (chatId, messageId) => {
    const cache = JSON.parse(
        fs.readFileSync(path.join(dataDirectory, "cache", `${chatId}.json`), "utf8"),
      ),
      entry = cache.entries.find((candidate) => candidate.messageId === messageId);
    assert.ok(entry, `window cached for ${messageId} in ${chatId}`);
    assert.match(entry.hash, /^[0-9a-f]{64}$/);
    assert.equal(entry.embedding.length, 384);
    return entry.embedding;
  },
  confLookLearning = cosineOf(termEmbedding(lookTerm.id), windowEmbedding("chat-learning", "l-a1")),
  confLookCooking = cosineOf(termEmbedding(lookTerm.id), windowEmbedding("chat-cooking", "c-a1")),
  confOnionLearning = cosineOf(
    termEmbedding(onionTerm.id),
    windowEmbedding("chat-learning", "l-a1"),
  ),
  confOnionCooking = cosineOf(termEmbedding(onionTerm.id), windowEmbedding("chat-cooking", "c-a1"));

console.log(
  `\nConfidences — look-term: learning=${confLookLearning.toFixed(4)} cooking=${confLookCooking.toFixed(4)} | ` +
    `onion-term: cooking=${confOnionCooking.toFixed(4)} learning=${confOnionLearning.toFixed(4)}`,
);
assert.ok(
  confLookLearning > confLookCooking,
  `look-term must score higher in the learning window (${confLookLearning} vs ${confLookCooking})`,
);
assert.ok(
  confOnionCooking > confOnionLearning,
  `onion-term must score higher in the cooking window (${confOnionCooking} vs ${confOnionLearning})`,
);
// Report items are exactly the same-sense numbers the harness recomputes
assert.ok(
  Math.abs(lookInLearning.confidence - confLookLearning) < 1e-9,
  "report item matches stored-vector cosine",
);
assert.ok(
  Math.abs(onionInCooking.confidence - confOnionCooking) < 1e-9,
  "report item matches stored-vector cosine",
);

// One chat with two windows: per-term best must pick opposite windows
const scanMixed = await call("activity-scan", { chatId: "chat-mixed" });
report("activity/scan chat-mixed (two windows)", scanMixed);
assert.equal(scanMixed.scannedMessages, 2);
assert.equal(scanMixed.pendingMessages, 0);
assert.ok(
  byId(scanMixed, lookTerm.id) && byId(scanMixed, onionTerm.id),
  "both terms active in the mixed chat",
);
assert.equal(
  byId(scanMixed, lookTerm.id).messageId,
  "m-a1",
  "look-term best window is the learning one",
);
assert.equal(
  byId(scanMixed, onionTerm.id).messageId,
  "m-a2",
  "onion-term best window is the cooking one",
);

// Window-embedding cache
const cacheFile = path.join(dataDirectory, "cache", "chat-mixed.json"),
  cache = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
assert.equal(cache.version, 1);
assert.equal(cache.chatId, "chat-mixed");
assert.equal(cache.entries.length, 2);
for (const entry of cache.entries) {
  assert.equal(entry.embedding.length, 384);
  assert.match(entry.hash, /^[0-9a-f]{64}$/);
}
console.log(`cache/chat-mixed.json: ${cache.entries.length} entries keyed messageId+hash`);

// Terms/list roundtrip
const list = await call("terms-list", {});
assert.equal(list.terms.length, 2);
assert.deepEqual(
  list.terms.map((term) => term.id).toSorted(),
  [lookTerm.id, onionTerm.id].toSorted(),
);
assert.deepEqual(
  list.terms.map((term) => term.form),
  ["лук", "лук"],
);
report(
  "terms-list",
  list.terms.map(({ id, form, definition, lessonChatId, updatedAt }) => ({
    definition,
    form,
    id,
    lessonChatId,
    updatedAt,
  })),
);

// Context edit re-embeds
const before = storedTerms.terms.find((term) => term.id === lookTerm.id).embedding,
  edited = (
    await call("terms-upsert", {
      term: {
        context:
          "English lesson about the verb and noun look. Example: I love your look — fashion sense. Русские ученики говорят 'лук' про модный образ, это заимствование из английского look.",
        definition: lookTerm.definition,
        form: "лук",
        id: lookTerm.id,
        lessonChatId: "chat-learning",
        lessonTitle: "Style & Fashion — English practice",
        originMessageId: "l-a1",
        originQuote: "I love your look",
      },
    })
  ).term,
  after = JSON.parse(fs.readFileSync(path.join(dataDirectory, "terms.json"), "utf8")).terms.find(
    (term) => term.id === lookTerm.id,
  );
assert.equal(after.createdAt, lookTerm.createdAt, "createdAt survives an edit");
assert.ok(after.updatedAt > lookTerm.updatedAt, "updatedAt bumped");
assert.notDeepEqual(after.embedding, before, "context edit re-embeds");
assert.ok(after.embedding && after.embedding.length === 384);
report("edited term meta (context edit re-embeds)", edited);

// Exports: written AND returned, non-empty
const exportedMd = await call("terms-export", { format: "markdown" }),
  exportedCsv = await call("terms-export", { format: "csv" });
assert.match(exportedMd.filename, /^glossary-\d{8}\.md$/);
assert.match(exportedCsv.filename, /^glossary-\d{8}\.csv$/);
assert.ok(
  exportedMd.content.length > 50 && exportedCsv.content.length > 50,
  "export contents non-empty",
);
for (const exported of [exportedMd, exportedCsv]) {
  const file = path.join(dataDirectory, "exports", exported.filename);
  assert.equal(fs.readFileSync(file, "utf8"), exported.content, "file matches returned content");
  console.log(`export ${exported.filename}: ${exported.content.length} chars on disk`);
}
console.log("\n--- markdown export head ---");
console.log(exportedMd.content.split("\n").slice(0, 8).join("\n"));
console.log("--- csv export head ---");
console.log(exportedCsv.content.split("\n").slice(0, 3).join("\n"));

// Terms/delete + unknown chat scan
const deleted = await call("terms-delete", { id: onionTerm.id });
assert.deepEqual(deleted, {});
assert.equal((await call("terms-list", {})).terms.length, 1);
const emptyScan = await call("activity-scan", { chatId: "chat-does-not-exist" });
report("activity/scan unknown chat", emptyScan);
assert.deepEqual(emptyScan, {
  chatId: "chat-does-not-exist",
  chatTitle: null,
  items: [],
  pendingMessages: 0,
  scannedMessages: 0,
});

cleanup();
for (const name of expectedOps) {
  assert.ok(!handlers.has(name), `cleanup unregistered ${name}`);
}

const topics = eventLog.map((event) => event.topic);
report("event log", topics);
assert.ok(
  topics.filter((topic) => topic === "terms-changed").length >= 4,
  "terms mutations emit terms-changed",
);
assert.ok(topics.includes("activity-changed"), "cache-writing scans emit activity-changed");
assert.equal(
  topics.filter((topic) => topic === "settings-changed").length,
  4,
  "each settings/set emits settings-changed",
);

console.log("\nSMOKE PASS — all backend assertions green.");
