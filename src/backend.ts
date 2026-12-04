/**
 * Glossary plugin backend (plugin API v1): the eight frontend-call ops,
 * plugin-owned storage and the local embedding engine (ADR 0001: terms are
 * sense-bound, activation is pure content matching — no chat privileges).
 *
 * Mutations emit plugin events; embedding failures degrade (null embedding,
 * pendingMessages) instead of failing the op.
 */
import { randomUUID } from "node:crypto";
import type { PluginBackendContext } from "learnharness-plugin-api";
import {
  EVENTS,
  type ActivityItem,
  type ActivityReport,
  type PluginSettings,
  type TermInput,
  type TermMeta,
  type TermRecord,
} from "./contract.ts";
import { EMBEDDING_MODEL_ID, cosine, createEmbedder } from "./embedder.ts";
import { occurs, termStems, textStems } from "./stemmer.ts";
import { GlossaryStore, cacheKey, mergeSettings, type CacheEntry } from "./store.ts";
import { buildWindows } from "./windowing.ts";

// -- input validation (handlers must validate; the bridge is not a type boundary) --

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${field} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown, field: string): string {
  if (typeof value !== "string") throw new Error(`${field} must be a string.`);
  return value;
}

function asOptionalString(value: unknown, field: string): string | null {
  return value === null || value === undefined ? null : asString(value, field);
}

function asNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) throw new Error(`${field} must be a finite number.`);
  return value;
}

function asBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw new Error(`${field} must be a boolean.`);
  return value;
}

function parseTermInput(input: unknown): TermInput {
  const raw = asRecord(asRecord(input, "input").term, "term");
  const form = asString(raw.form, "term.form").trim();
  if (!form) throw new Error("term.form must be a non-empty string.");
  return {
    id: raw.id === undefined ? undefined : asString(raw.id, "term.id"),
    form,
    definition: asString(raw.definition, "term.definition"),
    context: asString(raw.context, "term.context"),
    lessonChatId: asString(raw.lessonChatId, "term.lessonChatId"),
    lessonTitle: asString(raw.lessonTitle, "term.lessonTitle"),
    originMessageId: asOptionalString(raw.originMessageId, "term.originMessageId"),
    originQuote: asOptionalString(raw.originQuote, "term.originQuote"),
  };
}

const toMeta = (term: TermRecord): TermMeta => {
  const { embedding: _embedding, ...meta } = term;
  return meta;
};

// -- export renderers --

const csvField = (value: string): string =>
  /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

function buildCsv(terms: TermRecord[]): string {
  const header = [
    "id", "form", "definition", "context", "lessonChatId", "lessonTitle",
    "originMessageId", "originQuote", "createdAt", "updatedAt",
  ];
  const rows = terms.map((term) =>
    [
      term.id, term.form, term.definition, term.context, term.lessonChatId, term.lessonTitle,
      term.originMessageId ?? "", term.originQuote ?? "", term.createdAt, term.updatedAt,
    ].map(csvField).join(","),
  );
  return `${[header.join(","), ...rows].join("\n")}\n`;
}

/** Markdown grouped by Lesson (GLOSSARY.md: the glossary is grouped by lesson). */
function buildMarkdown(terms: TermRecord[], date: Date): string {
  const groups = new Map<string, TermRecord[]>();
  for (const term of terms) {
    const group = groups.get(term.lessonChatId);
    if (group) group.push(term);
    else groups.set(term.lessonChatId, [term]);
  }
  const lines: string[] = [`# Glossary — ${date.toISOString().slice(0, 10)}`, ""];
  for (const [chatId, group] of groups) {
    const lesson = group[0]?.lessonTitle || chatId || "Без урока";
    lines.push(`## ${lesson}`, "", `_${chatId}_`, "");
    for (const term of group) {
      lines.push(`### ${term.form}`, "", term.definition, "");
      if (term.context) lines.push(`> ${term.context.replaceAll("\n", "\n> ")}`, "");
      if (term.originQuote) lines.push(`Origin: «${term.originQuote}»`, "");
    }
  }
  return `${lines.join("\n")}\n`;
}

export function activate(ctx: PluginBackendContext): () => void {
  const store = new GlossaryStore(ctx.dataDirectory);
  const embedder = createEmbedder(ctx.dataDirectory);
  let settings: PluginSettings = store.loadSettings();

  const assertActive = (): void => {
    if (ctx.signal.aborted) throw new Error("Glossary plugin is disabled.");
  };

  // Scans share one serialization tail with upsert embeds so concurrent
  // scans never race each other's cache writes.
  let scanTail: Promise<unknown> = Promise.resolve();
  const serializeScan = <T>(work: () => Promise<T>): Promise<T> => {
    const run = scanTail.then(work, work);
    scanTail = run.catch(() => undefined);
    return run;
  };

  // -- terms --

  const upsertTerm = async (input: unknown): Promise<{ term: TermMeta }> => {
    const parsed = parseTermInput(input);
    const terms = store.listTerms();
    const now = new Date().toISOString();
    const existing = parsed.id ? terms.find((term) => term.id === parsed.id) : undefined;
    let record: TermRecord;
    let needsEmbedding: boolean;
    if (existing) {
      // Editing the Context re-embeds (ADR 0001); everything else keeps the embedding.
      needsEmbedding = existing.context !== parsed.context || !existing.embedding;
      record = {
        ...existing,
        form: parsed.form,
        definition: parsed.definition,
        context: parsed.context,
        lessonChatId: parsed.lessonChatId,
        lessonTitle: parsed.lessonTitle,
        originMessageId: parsed.originMessageId,
        originQuote: parsed.originQuote,
        updatedAt: now,
      };
      if (needsEmbedding) {
        record.embedding = null;
        record.embeddingModel = null;
      }
    } else {
      needsEmbedding = true;
      record = {
        id: parsed.id ?? randomUUID(),
        form: parsed.form,
        definition: parsed.definition,
        context: parsed.context,
        lessonChatId: parsed.lessonChatId,
        lessonTitle: parsed.lessonTitle,
        originMessageId: parsed.originMessageId,
        originQuote: parsed.originQuote,
        createdAt: now,
        updatedAt: now,
        embedding: null,
        embeddingModel: null,
      };
    }
    if (needsEmbedding) {
      try {
        record.embedding = await embedder.embed(record.context);
        record.embeddingModel = EMBEDDING_MODEL_ID;
      } catch {
        // Degrade: the term persists unembedded; the next edit retries.
        record.embedding = null;
        record.embeddingModel = null;
      }
    }
    const next = existing ? terms.map((term) => (term.id === record.id ? record : term)) : [...terms, record];
    store.saveTerms(next);
    ctx.events.emit(EVENTS.termsChanged, { term: toMeta(record) });
    return { term: toMeta(record) };
  };

  const deleteTerm = (input: unknown): Record<string, never> => {
    const id = asString(asRecord(input, "input").id, "id");
    const terms = store.listTerms();
    const next = terms.filter((term) => term.id !== id);
    if (next.length === terms.length) return {};
    store.saveTerms(next);
    ctx.events.emit(EVENTS.termsChanged, { id });
    return {};
  };

  const exportTerms = (input: unknown): { filename: string; content: string } => {
    const format = asString(asRecord(input, "input").format, "format");
    if (format !== "markdown" && format !== "csv") {
      throw new Error(`format must be "markdown" or "csv", got ${JSON.stringify(format)}.`);
    }
    const date = new Date();
    const stamp = [
      date.getFullYear(),
      String(date.getMonth() + 1).padStart(2, "0"),
      String(date.getDate()).padStart(2, "0"),
    ].join("");
    const filename = `glossary-${stamp}.${format === "markdown" ? "md" : "csv"}`;
    const terms = store.listTerms();
    const content = format === "markdown" ? buildMarkdown(terms, date) : buildCsv(terms);
    store.saveExport(filename, content);
    return { filename, content };
  };

  // -- activity --

  const scanChat = async (chatId: string): Promise<ActivityReport> => {
    const chat = ctx.learning.getSession(chatId);
    if (!chat) return { chatId, chatTitle: null, scannedMessages: 0, pendingMessages: 0, items: [] };
    const windows = buildWindows(chat);
    const terms = store.listTerms();
    const termWords = terms.map((term) => termStems(term.form));

    const cached = new Map<string, CacheEntry>();
    const stored = store.loadCache(chatId);
    for (const entry of stored?.entries ?? []) cached.set(cacheKey(entry.messageId, entry.hash), entry);

    let scanned = 0;
    let pending = 0;
    const fresh: CacheEntry[] = [];
    const best = new Map<string, ActivityItem>();
    for (const window of windows) {
      const key = cacheKey(window.messageId, window.hash);
      let embedding = cached.get(key)?.embedding;
      if (!embedding) {
        // Occurrence gate: never embed a window where no term's form occurs.
        const stems = textStems(window.text);
        if (!terms.some((_, index) => occurs(termWords[index], stems))) {
          scanned++;
          continue;
        }
        try {
          embedding = await embedder.embed(window.text);
        } catch {
          pending++; // degraded: retried by a later scan
          continue;
        }
        fresh.push({ messageId: window.messageId, hash: window.hash, embedding });
      }
      scanned++;
      for (let index = 0; index < terms.length; index++) {
        const term = terms[index];
        if (!term.embedding) continue;
        const confidence = cosine(term.embedding, embedding);
        const current = best.get(term.id);
        if (!current || confidence > current.confidence) {
          best.set(term.id, { termId: term.id, form: term.form, confidence, messageId: window.messageId });
        }
      }
    }
    if (fresh.length > 0) {
      const live = new Set(windows.map((window) => cacheKey(window.messageId, window.hash)));
      const kept = [...cached.values()].filter((entry) => live.has(cacheKey(entry.messageId, entry.hash)));
      store.saveCache({
        version: 1,
        chatId,
        updatedAt: new Date().toISOString(),
        entries: [...kept, ...fresh],
      });
      ctx.events.emit(EVENTS.activityChanged, { chatId });
    }
    const items = [...best.values()]
      .filter((item) => item.confidence >= settings.threshold)
      .sort((a, b) => b.confidence - a.confidence);
    return { chatId, chatTitle: chat.title, scannedMessages: scanned, pendingMessages: pending, items };
  };

  const scan = (input: unknown): Promise<ActivityReport> =>
    serializeScan(() => scanChat(asString(asRecord(input, "input").chatId, "chatId")));

  // -- settings --

  const setSettings = (input: unknown): { settings: PluginSettings } => {
    const raw = asRecord(asRecord(input, "input").settings, "settings");
    const next = mergeSettings({
      threshold: raw.threshold === undefined ? settings.threshold : asNumber(raw.threshold, "settings.threshold"),
      autoScanOpenChat: raw.autoScanOpenChat === undefined
        ? settings.autoScanOpenChat
        : asBoolean(raw.autoScanOpenChat, "settings.autoScanOpenChat"),
    });
    settings = next;
    store.saveSettings(next);
    ctx.events.emit(EVENTS.settingsChanged, { ...next });
    return { settings: { ...next } };
  };

  // -- chats --

  const listChats = (): { chats: { id: string; title: string; updatedAt: string }[] } => ({
    chats: ctx.learning.listSessions().map((chat) => ({ id: chat.id, title: chat.title, updatedAt: chat.updatedAt })),
  });

  // -- registration --

  const handle = (name: string, handler: (input: unknown) => unknown): (() => void) =>
    ctx.handle(name, (input) => {
      assertActive();
      return handler(input);
    });

  const disposers = [
    handle("terms-list", () => ({ terms: store.listTerms().map(toMeta) })),
    handle("terms-upsert", (input) => upsertTerm(input)),
    handle("terms-delete", (input) => deleteTerm(input)),
    handle("terms-export", (input) => exportTerms(input)),
    handle("activity-scan", (input) => scan(input)),
    handle("settings-get", () => ({ settings: { ...settings } })),
    handle("settings-set", (input) => setSettings(input)),
    handle("chats-list", () => listChats()),
  ];

  return () => {
    for (const dispose of disposers.splice(0)) dispose();
  };
}
