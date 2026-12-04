/**
 * Message windows (GLOSSARY.md): an assistant message together with its two
 * neighboring messages on each side — the text a term's Context is compared
 * against. Window identity is (messageId, hash of the window text) and that
 * pair keys the per-chat embedding cache.
 */
import { createHash } from "node:crypto";
import type { ChatRecord } from "learnharness-plugin-api";

/** Structural view of one record message; SDK types stay type-only. */
interface MessageLike {
  id: string;
  role?: string;
  content?: unknown;
}

export interface ChatWindow {
  messageId: string;
  text: string;
  hash: string;
}

/** Plain text of one message: user content is a string, assistant content is
 * parts where type === "text" joined; other record messages contribute none. */
export function plainText(message: MessageLike): string {
  if (message.role !== "user" && message.role !== "assistant") {
    return "";
  }
  const { content } = message;
  if (typeof content === "string") {
    return content;
  }
  if (!Array.isArray(content)) {
    return "";
  }
  return content
    .filter(isTextPart)
    .map((part) => part.text)
    .join("\n");
}

/** Native content part with text; the part envelope is host-owned JSON. */
function isTextPart(part: unknown): part is { text: string } {
  if (typeof part !== "object" || part === null) {
    return false;
  }
  const fields = part as Record<string, unknown>; // JSON-shaped part, fields unknown
  return fields.type === "text" && typeof fields.text === "string";
}

export function buildWindows(chat: Pick<ChatRecord, "messages">): ChatWindow[] {
  const messages: readonly MessageLike[] = chat.messages,
    windows: ChatWindow[] = [];
  messages.forEach((message, center) => {
    if (message.role !== "assistant") {
      return;
    }
    const text = messages
      .slice(Math.max(0, center - 2), Math.min(messages.length, center + 3))
      .map(plainText)
      .filter((part) => part.length > 0)
      .join("\n\n");
    windows.push({
      hash: createHash("sha256").update(text).digest("hex"),
      messageId: message.id,
      text,
    });
  });
  return windows;
}
