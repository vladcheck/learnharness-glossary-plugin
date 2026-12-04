/**
 * Plugin-owned persistence under ctx.dataDirectory ("keep plugin-derived data
 * in plugin-owned storage"):
 *
 *   terms.json      { version: 1, terms: TermRecord[] }
 *   cache/<id>.json { version: 1, chatId, updatedAt, entries: [{messageId, hash, embedding}] }
 *   settings.json   { version: 1, settings }
 *   exports/        glossary-YYYYMMDD.md | .csv
 *
 * Every state write is atomic (tmp file + rename), following the
 * rich-code-blocks backend pattern; a stored format newer than this build is
 * refused, never rewritten.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { DEFAULT_SETTINGS, type PluginSettings, type TermRecord } from "./contract.ts";

const FORMAT_VERSION = 1;
export const MIN_THRESHOLD = 0.5;
export const MAX_THRESHOLD = 0.95;

export interface CacheEntry {
  messageId: string;
  hash: string;
  embedding: number[];
}

export interface ChatCache {
  version: number;
  chatId: string;
  updatedAt: string;
  entries: CacheEntry[];
}

/** Cache keys bind an embedding to exactly one window text. */
export const cacheKey = (messageId: string, hash: string): string => `${messageId}:${hash}`;

export function clampThreshold(value: number): number {
  return Math.min(MAX_THRESHOLD, Math.max(MIN_THRESHOLD, value));
}

/** Stored/partial settings merged over the defaults, threshold clamped. */
export function mergeSettings(stored: unknown): PluginSettings {
  const partial = (typeof stored === "object" && stored !== null ? stored : {}) as Record<
      string,
      unknown
    >,
    threshold =
      typeof partial.threshold === "number" && Number.isFinite(partial.threshold)
        ? partial.threshold
        : DEFAULT_SETTINGS.threshold;
  return {
    autoScanOpenChat:
      typeof partial.autoScanOpenChat === "boolean"
        ? partial.autoScanOpenChat
        : DEFAULT_SETTINGS.autoScanOpenChat,
    threshold: clampThreshold(threshold),
  };
}

export class GlossaryStore {
  private readonly dataDirectory: string;
  private readonly termsFile: string;
  private readonly settingsFile: string;

  constructor(dataDirectory: string) {
    this.dataDirectory = dataDirectory;
    this.termsFile = path.join(dataDirectory, "terms.json");
    this.settingsFile = path.join(dataDirectory, "settings.json");
  }

  // -- atomic write: tmp file with wx + rename; the tmp never outlives an error --

  private writeJson(file: string, data: unknown): void {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = path.join(path.dirname(file), `.${path.basename(file)}-${randomUUID()}.tmp`);
    try {
      fs.writeFileSync(temporary, `${JSON.stringify(data)}\n`, { flag: "wx", mode: 0o600 });
      fs.renameSync(temporary, file);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }

  private readJson(file: string, label: string): unknown {
    try {
      const raw = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
      this.refuseNewer(raw, label);
      return raw;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
      return null;
    }
  }

  /** The plugin owns its schemas; never rewrite a format this build cannot read. */
  private refuseNewer(raw: unknown, label: string): void {
    const version = (raw as { version?: unknown } | null)?.version;
    if (typeof version === "number" && version > FORMAT_VERSION) {
      throw new Error(`${label} is format v${version}; this build understands v${FORMAT_VERSION}.`);
    }
  }

  // -- terms --

  listTerms(): TermRecord[] {
    const raw = this.readJson(this.termsFile, "terms.json") as { terms?: TermRecord[] } | null;
    return Array.isArray(raw?.terms) ? raw.terms : [];
  }

  saveTerms(terms: TermRecord[]): void {
    this.writeJson(this.termsFile, { terms, version: FORMAT_VERSION });
  }

  // -- settings --

  loadSettings(): PluginSettings {
    const raw = this.readJson(this.settingsFile, "settings.json") as { settings?: unknown } | null;
    return mergeSettings(raw?.settings);
  }

  saveSettings(settings: PluginSettings): void {
    this.writeJson(this.settingsFile, { settings, version: FORMAT_VERSION });
  }

  // -- per-chat window-embedding cache --

  private cacheFile(chatId: string): string {
    // ChatId arrives from RPC; keep it from escaping the cache directory.
    const name = /^[\w.-]+$/.test(chatId)
      ? chatId
      : createHash("sha256").update(chatId).digest("hex");
    return path.join(this.dataDirectory, "cache", `${name}.json`);
  }

  loadCache(chatId: string): ChatCache | null {
    const raw = this.readJson(this.cacheFile(chatId), "cache entry") as
      | (ChatCache & { chatId?: string })
      | null;
    return raw && raw.chatId === chatId && Array.isArray(raw.entries) ? raw : null;
  }

  saveCache(cache: ChatCache): void {
    this.writeJson(this.cacheFile(cache.chatId), cache);
  }

  // -- exports --

  saveExport(filename: string, content: string): string {
    const directory = path.join(this.dataDirectory, "exports");
    fs.mkdirSync(directory, { recursive: true });
    const file = path.join(directory, filename);
    fs.writeFileSync(file, content, "utf8");
    return file;
  }
}
