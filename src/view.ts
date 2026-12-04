/** Glossary tab: search, export, term cards grouped by lesson, Activity section. */
import type { PluginFrontendContext } from "learnharness-plugin-api";
import { EVENTS, type PluginSettings, type TermMeta } from "./contract.ts";
import { el, errorText, openTermDialog } from "./dialogs.ts";
import { type ActivityPanel, mountActivityPanel } from "./activity.ts";

export interface GlossaryView {
  dispose(): void;
  /** Re-read terms from the backend and re-render the list. */
  refresh(): void;
  /** Re-render against new settings (threshold hint and Active marks). */
  onSettingsChanged(): void;
}

/** Mount the Glossary tab body; every listener and timer is scoped to `signal`. */
export function mountGlossaryView(
  ctx: PluginFrontendContext,
  container: HTMLElement,
  signal: AbortSignal,
  getSettings: () => PluginSettings | undefined,
): GlossaryView {
  const root = el("div", undefined, "lh-glossary-root"),
    header = el("div", undefined, "lh-glossary-header"),
    search = document.createElement("input");
  search.type = "search";
  search.className = "lh-glossary-search";
  search.placeholder = "Search terms…";
  search.setAttribute("aria-label", "Search terms");
  const headerButtons = el("div", undefined, "lh-glossary-header-actions"),
    addButton = el("button", "Add term", "lh-glossary-button lh-glossary-button-primary");
  addButton.type = "button";
  const exportMarkdown = el("button", "Export Markdown", "lh-glossary-button");
  exportMarkdown.type = "button";
  const exportCsv = el("button", "Export CSV", "lh-glossary-button");
  exportCsv.type = "button";
  headerButtons.append(addButton, exportMarkdown, exportCsv);
  header.append(search, headerButtons);

  const exportNote = el("div", undefined, "lh-glossary-export-note");
  exportNote.hidden = true;
  const exportPath = el("span", undefined, "lh-glossary-export-path"),
    copyButton = el("button", "Copy", "lh-glossary-button lh-glossary-button-xs");
  copyButton.type = "button";
  exportNote.append(exportPath, copyButton);

  const activityHost = el("div"),
    list = el("div", undefined, "lh-glossary-list");
  root.append(header, exportNote, activityHost, list);
  container.append(root);

  let terms: TermMeta[] = [],
    filterText = "",
    refreshSequence = 0,
    lastExportContent = "";
  const timers = new Set<number>();

  function later(fn: () => void, ms: number): void {
    const id = window.setTimeout(() => {
      timers.delete(id);
      if (!signal.aborted) {
        fn();
      }
    }, ms);
    timers.add(id);
  }

  async function refresh(): Promise<void> {
    if (signal.aborted) {
      return;
    }
    const sequence = ++refreshSequence;
    try {
      const result = await ctx.call<{ terms: TermMeta[] }>("terms-list");
      if (signal.aborted || sequence !== refreshSequence) {
        return;
      }
      terms = result.terms;
      renderList();
    } catch (error) {
      if (signal.aborted || sequence !== refreshSequence) {
        return;
      }
      list.replaceChildren(
        el("p", `Could not load terms: ${errorText(error)}`, "lh-glossary-error"),
      );
    }
  }

  function renderList(): void {
    list.replaceChildren();
    const needle = filterText.trim().toLowerCase(),
      visible = needle
        ? terms.filter((term) =>
            `${term.form}\n${term.definition}\n${term.context}`.toLowerCase().includes(needle),
          )
        : terms;
    if (visible.length === 0) {
      list.append(
        el(
          "p",
          needle
            ? "No terms match the search."
            : "No terms yet. Select text in a lesson and use “Add selection to glossary”, or press “Add term”.",
          "lh-glossary-empty",
        ),
      );
      return;
    }
    const groups = new Map<string, TermMeta[]>();
    for (const term of visible) {
      const key = term.lessonTitle || "",
        bucket = groups.get(key);
      if (bucket) {
        bucket.push(term);
      } else {
        groups.set(key, [term]);
      }
    }
    const entries = [...groups.entries()].toSorted(([a], [b]) => {
      if (a === "") {
        return 1;
      }
      if (b === "") {
        return -1;
      }
      return a.localeCompare(b);
    });
    for (const [title, groupTerms] of entries) {
      const group = el("section", undefined, "lh-glossary-group");
      group.append(el("h3", title || "No lesson", "lh-glossary-group-title"));
      const sorted = groupTerms.toSorted((a, b) => a.form.localeCompare(b.form));
      for (const term of sorted) {
        group.append(termCard(term));
      }
      list.append(group);
    }
  }

  function termCard(term: TermMeta): HTMLElement {
    const card = el("article", undefined, "lh-glossary-card"),
      head = el("div", undefined, "lh-glossary-card-head");
    head.append(el("span", term.form, "lh-glossary-card-form"));
    const actions = el("div", undefined, "lh-glossary-card-actions");
    head.append(actions);
    card.append(head);
    card.append(el("p", term.definition, "lh-glossary-card-definition"));
    if (term.context) {
      card.append(el("p", term.context, "lh-glossary-card-context"));
    }
    if (term.lessonTitle) {
      card.append(el("p", term.lessonTitle, "lh-glossary-card-lesson"));
    }
    renderActions(actions, term);
    return card;
  }

  function renderActions(actions: HTMLElement, term: TermMeta): void {
    actions.replaceChildren();
    const edit = el("button", "Edit", "lh-glossary-button lh-glossary-button-xs");
    edit.type = "button";
    edit.addEventListener("click", () =>
      openTermDialog(ctx, signal, term, {}, () => void refresh()),
    );
    const remove = el(
      "button",
      "Delete",
      "lh-glossary-button lh-glossary-button-xs lh-glossary-button-danger",
    );
    remove.type = "button";
    remove.addEventListener("click", () => renderConfirmDelete(actions, term));
    actions.append(edit, remove);
  }

  function renderConfirmDelete(actions: HTMLElement, term: TermMeta): void {
    actions.replaceChildren();
    actions.append(el("span", "Delete this term?", "lh-glossary-confirm-text"));
    const yes = el(
      "button",
      "Delete",
      "lh-glossary-button lh-glossary-button-xs lh-glossary-button-danger",
    );
    yes.type = "button";
    yes.addEventListener("click", () => {
      void ctx
        .call<unknown>("terms-delete", { id: term.id })
        .then(() => void refresh())
        .catch((error: unknown) => {
          if (signal.aborted) {
            return;
          }
          actions.replaceChildren(
            el("span", `Delete failed: ${errorText(error)}`, "lh-glossary-error"),
          );
        });
    });
    const no = el("button", "Keep", "lh-glossary-button lh-glossary-button-xs");
    no.type = "button";
    no.addEventListener("click", () => renderActions(actions, term));
    actions.append(yes, no);
  }

  async function exportTerms(format: "markdown" | "csv"): Promise<void> {
    if (signal.aborted) {
      return;
    }
    try {
      const result = await ctx.call<{ filename: string; content: string }>("terms-export", {
        format,
      });
      if (signal.aborted) {
        return;
      }
      lastExportContent = result.content;
      exportPath.textContent = `Saved to ${result.filename}`;
    } catch (error) {
      if (signal.aborted) {
        return;
      }
      lastExportContent = "";
      exportPath.textContent = `Export failed: ${errorText(error)}`;
    }
    copyButton.textContent = "Copy";
    exportNote.hidden = false;
  }

  function restoreCopyButton(): void {
    copyButton.textContent = "Copy";
  }

  exportMarkdown.addEventListener("click", () => void exportTerms("markdown"));
  exportCsv.addEventListener("click", () => void exportTerms("csv"));
  copyButton.addEventListener("click", () => {
    if (!lastExportContent) {
      return;
    }
    void navigator.clipboard
      .writeText(lastExportContent)
      .then(() => {
        copyButton.textContent = "Copied";
        later(restoreCopyButton, 1600);
      })
      .catch(() => {
        copyButton.textContent = "Copy failed";
        later(restoreCopyButton, 1600);
      });
  });
  search.addEventListener("input", () => {
    filterText = search.value;
    renderList();
  });
  addButton.addEventListener("click", () =>
    openTermDialog(ctx, signal, null, {}, () => void refresh()),
  );

  const activity: ActivityPanel = mountActivityPanel(ctx, activityHost, signal, getSettings),
    unsubscribes: (() => void)[] = [
      ctx.onNotification((event) => {
        if (event.topic === EVENTS.termsChanged) {
          void refresh();
        }
      }),
      ctx.onResync(() => void refresh()),
    ];

  function cleanup(): void {
    for (const off of unsubscribes.splice(0)) {
      off();
    }
    activity.dispose();
    for (const id of timers) {
      window.clearTimeout(id);
    }
    timers.clear();
  }
  const onAbort = (): void => cleanup();
  signal.addEventListener("abort", onAbort, { once: true });

  void refresh();

  return {
    dispose() {
      if (!signal.aborted) signal.removeEventListener("abort", onAbort);
      cleanup();
    },
    onSettingsChanged: () => activity.revalidate(),
    refresh: () => void refresh(),
  };
}
