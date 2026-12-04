/** Activity panel: per-chat active-term scanning inside the Glossary tab. */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import {
  type ActivityReport,
  CHAT_EVENTS,
  DEFAULT_SETTINGS,
  EVENTS,
  type PluginSettings,
} from "./contract.ts";
import { el, errorText } from "./dialogs.ts";

interface ChatSummary {
  id: string;
  title: string;
  updatedAt: string;
}

export interface ActivityPanel {
  dispose(): void;
  /** Re-render cached results against current settings (threshold). */
  revalidate(): void;
}

/** Mount the collapsible Activity section; all listeners/timers live on `signal`. */
export function mountActivityPanel(
  ctx: PluginFrontendContext,
  container: HTMLElement,
  signal: AbortSignal,
  getSettings: () => PluginSettings | undefined,
): ActivityPanel {
  const section = el("section", undefined, "lh-glossary-activity"),
    toggle = el("button", undefined, "lh-glossary-activity-toggle");
  toggle.type = "button";
  const body = el("div", undefined, "lh-glossary-activity-body"),
    controls = el("div", undefined, "lh-glossary-activity-controls"),
    select = document.createElement("select");
  select.className = "lh-glossary-select";
  select.setAttribute("aria-label", "Chat to scan");
  const scanButton = el("button", "Scan", "lh-glossary-button");
  scanButton.type = "button";
  controls.append(select, scanButton);

  const status = el("div", undefined, "lh-glossary-activity-status"),
    hint = el("div", undefined, "lh-glossary-activity-hint"),
    items = el("div", undefined, "lh-glossary-activity-items");
  body.append(controls, status, hint, items);

  const setCollapsed = (collapsed: boolean): void => {
    body.hidden = collapsed;
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.textContent = collapsed ? "▸ Activity" : "▾ Activity";
  };
  toggle.addEventListener("click", () => setCollapsed(!body.hidden));
  setCollapsed(false);

  section.append(toggle, body);
  container.append(section);

  let chats: ChatSummary[] = [],
    selectedChatId: string | null = null,
    report: ActivityReport | null = null,
    scanning = false,
    scanSequence = 0;

  function renderHint(): void {
    const min = getSettings()?.threshold ?? DEFAULT_SETTINGS.threshold;
    hint.textContent = `Active ≥ ${Math.round(min * 100)}% (threshold ${min})`;
  }

  function renderResults(): void {
    items.replaceChildren();
    const current = report;
    if (!current) {
      items.append(
        el(
          "p",
          selectedChatId
            ? "Scan the chat to see which terms are active in it."
            : "No chats yet — terms become Active once a chat is scanned.",
          "lh-glossary-empty",
        ),
      );
      status.textContent = "";
      return;
    }
    const min = getSettings()?.threshold ?? DEFAULT_SETTINGS.threshold,
      sorted = current.items.toSorted((a, b) => b.confidence - a.confidence);
    for (const item of sorted) {
      const row = el(
        "div",
        undefined,
        `lh-glossary-activity-item${item.confidence >= min ? " lh-glossary-active" : ""}`,
      );
      row.append(el("span", item.form, "lh-glossary-activity-form"));
      row.append(
        el("span", `${Math.round(item.confidence * 100)}%`, "lh-glossary-activity-confidence"),
      );
      items.append(row);
    }
    if (sorted.length === 0) {
      items.append(el("p", "No terms active in this chat.", "lh-glossary-empty"));
    }
    const pending = current.pendingMessages > 0 ? ` · ${current.pendingMessages} pending` : "";
    status.textContent = `Scanned ${current.scannedMessages} messages${pending}`;
  }

  function renderSelect(): void {
    const previous = selectedChatId;
    select.replaceChildren();
    for (const chat of chats) {
      const option = document.createElement("option");
      option.value = chat.id;
      option.textContent = chat.title || "Untitled chat";
      select.append(option);
    }
    if (previous !== null && chats.some((chat) => chat.id === previous)) {
      select.value = previous;
    } else if (chats.length > 0) {
      selectedChatId = chats[0].id;
      select.value = selectedChatId;
    } else {
      selectedChatId = null;
    }
    scanButton.disabled = chats.length === 0 || scanning;
  }

  async function loadChats(): Promise<void> {
    try {
      const result = await ctx.call<{ chats: ChatSummary[] }>("chats-list");
      if (signal.aborted) {
        return;
      }
      chats = result.chats.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      renderSelect();
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      status.textContent = `Could not load chats: ${errorText(error)}`;
    }
  }

  async function scan(): Promise<void> {
    const chatId = selectedChatId;
    if (!chatId || scanning || signal.aborted) {
      return;
    }
    const sequence = ++scanSequence;
    scanning = true;
    scanButton.disabled = true;
    status.textContent = "Scanning…";
    try {
      const result = await ctx.call<ActivityReport>("activity-scan", { chatId });
      if (signal.aborted || sequence !== scanSequence) {
        return;
      }
      report = result;
      renderResults();
    } catch (error) {
      if (signal.aborted || sequence !== scanSequence) {
        return;
      }
      report = null;
      renderResults();
      status.textContent = `Scan failed: ${errorText(error)}`;
    } finally {
      if (sequence === scanSequence) {
        scanning = false;
        if (!signal.aborted) {
          scanButton.disabled = chats.length === 0;
        }
      }
    }
  }

  select.addEventListener("change", () => {
    selectedChatId = select.value || null;
    report = null;
    renderResults();
  });
  scanButton.addEventListener("click", () => void scan());

  const unsubscribes: (() => void)[] = [];
  unsubscribes.push(
    ctx.onNotification((event) => {
      if (event.topic !== EVENTS.activityChanged) {
        return;
      }
      const data = event.data as { chatId?: unknown } | undefined;
      if (typeof data?.chatId === "string" && data.chatId === selectedChatId) {
        void scan();
      }
    }),
    ctx.onAppEvent((event) => {
      if (event.type === CHAT_EVENTS.settled) {
        if (
          (getSettings()?.autoScanOpenChat ?? DEFAULT_SETTINGS.autoScanOpenChat) &&
          event.chatId === selectedChatId
        ) {
          void scan();
        }
      } else if (event.type === CHAT_EVENTS.chatsChanged) {
        void loadChats();
      }
    }),
    ctx.onResync(() => void loadChats()),
  );

  function cleanup(): void {
    for (const off of unsubscribes.splice(0)) {
      off();
    }
  }
  const onAbort = (): void => cleanup();
  signal.addEventListener("abort", onAbort, { once: true });

  renderHint();
  renderResults();
  void loadChats();

  return {
    dispose() {
      if (!signal.aborted) {
        signal.removeEventListener("abort", onAbort);
      }
      cleanup();
    },
    revalidate() {
      if (signal.aborted) {
        return;
      }
      renderHint();
      renderResults();
    },
  };
}
