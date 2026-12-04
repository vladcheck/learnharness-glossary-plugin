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
  type ActivityItem,
  type ActivityReport,
  EVENTS,
  type PluginSettings,
  type TermInput,
  type TermMeta,
  type TermRecord,
} from "./contract.ts";
import { EMBEDDING_MODEL_ID, cosine, createEmbedder } from "./embedder.ts";
import { occurs, termStems, textStems } from "./stemmer.ts";
import { type CacheEntry, GlossaryStore, cacheKey, mergeSettings } from "./store.ts";
import { buildWindows } from "./windowing.ts";

// -- input validation (handlers must validate; the bridge is not a type boundary) --

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${field} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw new Error(`${field} must be a string.`);
  }
  return value;
}

function asOptionalString(value: unknown, field: string): string | null {
  return value === null || value === undefined ? null : asString(value, field);
}

function asNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${field} must be a finite number.`);
  }
  return value;
}

function asBoolean(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") {
    throw new Error(`${field} must be a boolean.`);
  }
  return value;
}

function parseTermInput(input: unknown): TermInput {
  const raw = asRecord(asRecord(input, "input").term, "term"),
    form = asString(raw.form, "term.form").trim();
  if (!form) {
    throw new Error("term.form must be a non-empty string.");
  }
  return {
    context: asString(raw.context, "term.context"),
    definition: asString(raw.definition, "term.definition"),
    form,
    id: raw.id === undefined ? undefined : asString(raw.id, "term.id"),
    lessonChatId: asString(raw.lessonChatId, "term.lessonChatId"),
    lessonTitle: asString(raw.lessonTitle, "term.lessonTitle"),
    originMessageId: asOptionalString(raw.originMessageId, "term.originMessageId"),
    originQuote: asOptionalString(raw.originQuote, "term.originQuote"),
  };
}

const toMeta = (term: TermRecord): TermMeta => {
    const { embedding: _embedding, ...meta } = term;
    return meta;
  },
  // -- export renderers --

  csvField = (value: string): string =>
    /[",\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;

function buildCsv(terms: TermRecord[]): string {
  const header = [
      "id",
      "form",
      "definition",
      "context",
      "lessonChatId",
      "lessonTitle",
      "originMessageId",
      "originQuote",
      "createdAt",
      "updatedAt",
    ],
    rows = terms.map((term) =>
      [
        term.id,
        term.form,
        term.definition,
        term.context,
        term.lessonChatId,
        term.lessonTitle,
        term.originMessageId ?? "",
        term.originQuote ?? "",
        term.createdAt,
        term.updatedAt,
      ]
        .map(csvField)
        .join(","),
    );
  return `${[header.join(","), ...rows].join("\n")}\n`;
}

/** Markdown grouped by Lesson (GLOSSARY.md: the glossary is grouped by lesson). */
function buildMarkdown(terms: TermRecord[], date: Date): string {
  const groups = new Map<string, TermRecord[]>();
  for (const term of terms) {
    const group = groups.get(term.lessonChatId);
    if (group) {
      group.push(term);
    } else {
      groups.set(term.lessonChatId, [term]);
    }
  }
  const lines: string[] = [`# Glossary — ${date.toISOString().slice(0, 10)}`, ""];
  for (const [chatId, group] of groups) {
    const lesson = group[0]?.lessonTitle || chatId || "Без урока";
    lines.push(`## ${lesson}`, "", `_${chatId}_`, "");
    for (const term of group) {
      lines.push(`### ${term.form}`, "", term.definition, "");
      if (term.context) {
        lines.push(`> ${term.context.replaceAll("\n", "\n> ")}`, "");
      }
      if (term.originQuote) {
        lines.push(`Origin: «${term.originQuote}»`, "");
      }
    }
  }
  return `${lines.join("\n")}\n`;
}

export function activate(ctx: PluginBackendContext): () => void {
  const store = new GlossaryStore(ctx.dataDirectory),
    embedder = createEmbedder(ctx.dataDirectory);
  let settings: PluginSettings = store.loadSettings();

  const assertActive = (): void => {
    if (ctx.signal.aborted) {
      throw new Error("Glossary plugin is disabled.");
    }
  };

  // Scans share one serialization tail with upsert embeds so concurrent
  // Scans never race each other's cache writes.
  let scanTail: Promise<unknown> = Promise.resolve();
  const serializeScan = <T>(work: () => Promise<T>): Promise<T> => {
      const run = scanTail.then(work, work);
      scanTail = run.catch(() => undefined);
      return run;
    },
    // -- terms --

    upsertTerm = async (input: unknown): Promise<{ term: TermMeta }> => {
      const parsed = parseTermInput(input),
        terms = store.listTerms(),
        now = new Date().toISOString(),
        existing = parsed.id ? terms.find((term) => term.id === parsed.id) : undefined;
      let record: TermRecord, needsEmbedding: boolean;
      if (existing) {
        // Editing the Context re-embeds (ADR 0001); everything else keeps the embedding.
        needsEmbedding = existing.context !== parsed.context || !existing.embedding;
        record = {
          ...existing,
          context: parsed.context,
          definition: parsed.definition,
          form: parsed.form,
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
          context: parsed.context,
          createdAt: now,
          definition: parsed.definition,
          embedding: null,
          embeddingModel: null,
          form: parsed.form,
          id: parsed.id ?? randomUUID(),
          lessonChatId: parsed.lessonChatId,
          lessonTitle: parsed.lessonTitle,
          originMessageId: parsed.originMessageId,
          originQuote: parsed.originQuote,
          updatedAt: now,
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
      const next = existing
        ? terms.map((term) => (term.id === record.id ? record : term))
        : [...terms, record];
      store.saveTerms(next);
      ctx.events.emit(EVENTS.termsChanged, { term: toMeta(record) });
      return { term: toMeta(record) };
    },
    deleteTerm = (input: unknown): Record<string, never> => {
      const id = asString(asRecord(input, "input").id, "id"),
        terms = store.listTerms(),
        next = terms.filter((term) => term.id !== id);
      if (next.length === terms.length) {
        return {};
      }
      store.saveTerms(next);
      ctx.events.emit(EVENTS.termsChanged, { id });
      return {};
    },
    exportTerms = (input: unknown): { filename: string; content: string } => {
      const format = asString(asRecord(input, "input").format, "format");
      if (format !== "markdown" && format !== "csv") {
        throw new Error(`format must be "markdown" or "csv", got ${JSON.stringify(format)}.`);
      }
      const date = new Date(),
        stamp = [
          date.getFullYear(),
          String(date.getMonth() + 1).padStart(2, "0"),
          String(date.getDate()).padStart(2, "0"),
        ].join(""),
        filename = `glossary-${stamp}.${format === "markdown" ? "md" : "csv"}`,
        terms = store.listTerms(),
        content = format === "markdown" ? buildMarkdown(terms, date) : buildCsv(terms);
      store.saveExport(filename, content);
      return { content, filename };
    },
    // -- activity --

    scanChat = async (chatId: string): Promise<ActivityReport> => {
      const chat = ctx.learning.getSession(chatId);
      if (!chat) {
        return { chatId, chatTitle: null, scannedMessages: 0, pendingMessages: 0, items: [] };
      }
      const windows = buildWindows(chat),
        terms = store.listTerms(),
        termWords = terms.map((term) => termStems(term.form)),
        cached = new Map<string, CacheEntry>(),
        stored = store.loadCache(chatId);
      for (const entry of stored?.entries ?? []) {
        cached.set(cacheKey(entry.messageId, entry.hash), entry);
      }

      let scanned = 0,
        pending = 0;
      const fresh: CacheEntry[] = [],
        best = new Map<string, ActivityItem>();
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
            // Deliberately sequential: the embedder serializes model calls, and
            // bounded-memory progress beats parallel fan-out here.
            // oxlint-disable-next-line no-await-in-loop
            embedding = await embedder.embed(window.text);
          } catch {
            pending++; // Degraded: retried by a later scan
            continue;
          }
          fresh.push({ embedding, hash: window.hash, messageId: window.messageId });
        }
        scanned++;
        for (let index = 0; index < terms.length; index++) {
          const term = terms[index];
          if (!term.embedding) {
            continue;
          }
          const confidence = cosine(term.embedding, embedding),
            current = best.get(term.id);
          if (!current || confidence > current.confidence) {
            best.set(term.id, {
              confidence,
              form: term.form,
              messageId: window.messageId,
              termId: term.id,
            });
          }
        }
      }
      if (fresh.length > 0) {
        const live = new Set(windows.map((window) => cacheKey(window.messageId, window.hash))),
          kept = [...cached.values()].filter((entry) =>
            live.has(cacheKey(entry.messageId, entry.hash)),
          );
        store.saveCache({
          chatId,
          entries: [...kept, ...fresh],
          updatedAt: new Date().toISOString(),
          version: 1,
        });
        ctx.events.emit(EVENTS.activityChanged, { chatId });
      }
      const items = [...best.values()]
        .filter((item) => item.confidence >= settings.threshold)
        .toSorted((a, b) => b.confidence - a.confidence);
      return {
        chatId,
        chatTitle: chat.title,
        items,
        pendingMessages: pending,
        scannedMessages: scanned,
      };
    },
    scan = (input: unknown): Promise<ActivityReport> =>
      serializeScan(() => scanChat(asString(asRecord(input, "input").chatId, "chatId"))),
    // -- settings --

    setSettings = (input: unknown): { settings: PluginSettings } => {
      const raw = asRecord(asRecord(input, "input").settings, "settings"),
        next = mergeSettings({
          autoScanOpenChat:
            raw.autoScanOpenChat === undefined
              ? settings.autoScanOpenChat
              : asBoolean(raw.autoScanOpenChat, "settings.autoScanOpenChat"),
          threshold:
            raw.threshold === undefined
              ? settings.threshold
              : asNumber(raw.threshold, "settings.threshold"),
        });
      settings = next;
      store.saveSettings(next);
      ctx.events.emit(EVENTS.settingsChanged, { ...next });
      return { settings: { ...next } };
    },
    // -- chats --

    listChats = (): { chats: { id: string; title: string; updatedAt: string }[] } => ({
      chats: ctx.learning
        .listSessions()
        .map((chat) => ({ id: chat.id, title: chat.title, updatedAt: chat.updatedAt })),
    }),
    // -- registration --

    handle = (name: string, handler: (input: unknown) => unknown): (() => void) =>
      ctx.handle(name, (input) => {
        assertActive();
        return handler(input);
      }),
    disposers = [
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
    for (const dispose of disposers.splice(0)) {
      dispose();
    }
  };
}
