/**
 * Shared contracts for the Glossary plugin, imported by both the frontend
 * module (src/main.ts) and the backend module (src/backend.ts). This file has
 * no dependencies on the host SDK or on Node/browser globals, so it is safe
 * to import from either side and to bundle into both targets.
 */

/** A persisted glossary term. */
export interface TermRecord {
  id: string;
  /** The term as the learner writes it (canonical display form). */
  form: string;
  definition: string;
  /** Learner-supplied context note captured with the term. */
  context: string;
  /** Chat the term was defined in. */
  lessonChatId: string;
  lessonTitle: string;
  /** Message the term originated from, when known. */
  originMessageId: string | null;
  /** Quoted source text from the origin message, when known. */
  originQuote: string | null;
  createdAt: string;
  updatedAt: string;
  /** L2-normalized embedding of the term, or null when not yet embedded. */
  embedding: number[] | null;
  /** Identifier of the model that produced `embedding`, or null. */
  embeddingModel: string | null;
}

/** Term as exposed over RPC: without the heavy embedding payload. */
export type TermMeta = Omit<TermRecord, "embedding">;

/** Term as accepted by terms/upsert: server generates identity and timestamps. */
export type TermInput = Omit<
  TermRecord,
  "id" | "createdAt" | "updatedAt" | "embedding" | "embeddingModel"
> & { id?: string };

/** One term matched inside a scanned chat. */
export interface ActivityItem {
  termId: string;
  form: string;
  /** Cosine similarity of the best matching window, clamped to [0, 1]. */
  confidence: number;
  /** Message containing the best match, when known. */
  messageId: string | null;
}

/** Result of scanning one chat for active glossary terms. */
export interface ActivityReport {
  chatId: string;
  chatTitle: string | null;
  scannedMessages: number;
  /** Messages not yet scanned (e.g. cached embeddings missing). */
  pendingMessages: number;
  items: ActivityItem[];
}

export interface PluginSettings {
  /** Minimum cosine confidence for an activity item. */
  threshold: number;
  /** Scan the currently opened chat automatically. */
  autoScanOpenChat: boolean;
}

export const DEFAULT_SETTINGS: PluginSettings = {
  threshold: 0.75,
  autoScanOpenChat: true,
};

/** Plugin notification topics emitted by the backend. */
export const EVENTS = {
  termsChanged: "terms-changed",
  activityChanged: "activity-changed",
  settingsChanged: "settings-changed",
} as const;

/** App events (ServerEvent topics) the plugin observes. */
export const CHAT_EVENTS = {
  settled: "turn-settled",
  chatsChanged: "chats-changed",
} as const;
