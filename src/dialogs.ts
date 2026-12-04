/** Term authoring dialog and selection-authoring helpers (hand-rolled DOM). */
import type {
  PluginDialogProps,
  PluginFrontendContext,
  PluginSessionViewContext,
  PluginWidgetHandle,
} from "learnharness-plugin-api";
import type { TermInput, TermMeta } from "./contract.ts";

/** Tiny DOM builder shared by the frontend modules; text is safe by construction. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
  className?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) {
    node.textContent = text;
  }
  if (className) {
    node.className = className;
  }
  return node;
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Values known before the dialog opens (selection authoring prefill). */
export interface TermDialogPrefill {
  form?: string;
  definition?: string;
  context?: string;
  lessonChatId?: string;
  lessonTitle?: string;
  originMessageId?: string | null;
  originQuote?: string | null;
  /** Inline note shown inside the dialog (e.g. partial-prefill warnings). */
  note?: string;
}

/** Open the shared Add/Edit term dialog; saving calls "terms-upsert". */
export function openTermDialog(
  ctx: PluginFrontendContext,
  signal: AbortSignal,
  existing: TermMeta | null,
  prefill: TermDialogPrefill,
  onSaved?: (term: TermMeta) => void,
): void {
  const content = el("div", undefined, "lh-glossary-dialog"),
    textField = (labelText: string, value: string): HTMLInputElement => {
      const input = document.createElement("input");
      input.className = "lh-glossary-input";
      input.value = value;
      const label = el("label", undefined, "lh-glossary-field");
      label.append(el("span", labelText, "lh-glossary-field-label"), input);
      content.append(label);
      return input;
    },
    formInput = textField("Term", existing?.form ?? prefill.form ?? ""),
    definitionInput = textField("Definition", existing?.definition ?? prefill.definition ?? ""),
    contextInput = document.createElement("textarea");
  contextInput.className = "lh-glossary-input lh-glossary-textarea";
  contextInput.rows = 5;
  contextInput.value = existing?.context ?? prefill.context ?? "";
  const contextLabel = el("label", undefined, "lh-glossary-field");
  contextLabel.append(el("span", "Context", "lh-glossary-field-label"), contextInput);
  content.append(contextLabel);

  const note = el("p", undefined, "lh-glossary-dialog-note");
  note.hidden = true;
  content.append(note);
  const showNote = (text: string): void => {
    note.textContent = text;
    note.hidden = false;
  };
  if (prefill.note) {
    showNote(prefill.note);
  }

  const actions = el("div", undefined, "lh-glossary-dialog-actions"),
    cancel = el("button", "Cancel", "lh-glossary-button");
  cancel.type = "button";
  const save = el(
    "button",
    existing ? "Save changes" : "Add term",
    "lh-glossary-button lh-glossary-button-primary",
  );
  save.type = "button";
  actions.append(cancel, save);
  content.append(actions);

  let handle: PluginWidgetHandle<PluginDialogProps> | null = null,
    saving = false;

  cancel.addEventListener("click", () => handle?.dispose());
  save.addEventListener("click", () => {
    if (saving || signal.aborted) {
      return;
    }
    const form = formInput.value.trim();
    if (!form) {
      showNote("Enter the term.");
      formInput.focus();
      return;
    }
    const term: TermInput = {
      ...(existing ? { id: existing.id } : {}),
      context: contextInput.value,
      definition: definitionInput.value.trim(),
      form,
      lessonChatId: existing?.lessonChatId ?? prefill.lessonChatId ?? "",
      lessonTitle: existing?.lessonTitle ?? prefill.lessonTitle ?? "",
      originMessageId: existing ? existing.originMessageId : (prefill.originMessageId ?? null),
      originQuote: existing ? existing.originQuote : (prefill.originQuote ?? null),
    };
    saving = true;
    save.disabled = true;
    void ctx
      .call<{ term: TermMeta }>("terms-upsert", { term })
      .then((result) => {
        handle?.dispose();
        if (!signal.aborted) {
          onSaved?.(result.term);
        }
      })
      .catch((error: unknown) => {
        if (signal.aborted) {
          return;
        }
        saving = false;
        save.disabled = false;
        showNote(`Could not save the term: ${errorText(error)}`);
      });
  });

  handle = ctx.ui.openDialog({ content, title: existing ? "Edit term" : "Add term" }, { signal });
  formInput.focus();
}

/** Where a selection was found in the projected transcript, plus its message window. */
export interface SelectionPlacement {
  messageId: string;
  /** The containing message text plus two neighbors on each side. */
  windowText: string;
}

function viewMessageText(message: {
  readonly parts: readonly { readonly text?: string }[];
}): string {
  return message.parts
    .map((part) => (typeof part.text === "string" ? part.text : ""))
    .filter((text) => text.length > 0)
    .join("\n");
}

/** Locate the selection in the snapshot transcript; window = message ±2 neighbors. */
export function locateSelection(
  view: PluginSessionViewContext,
  selection: string,
): SelectionPlacement | null {
  const needle = selection.trim();
  if (!needle) {
    return null;
  }
  const { transcript } = view;
  const texts = transcript.map(viewMessageText);
  for (let index = 0; index < transcript.length; index += 1) {
    if (!texts[index].includes(needle)) {
      continue;
    }
    const from = Math.max(0, index - 2),
      to = Math.min(transcript.length, index + 3),
      windowText = texts
        .slice(from, to)
        .filter((text) => text.length > 0)
        .join("\n\n");
    return { messageId: transcript[index].id, windowText };
  }
  return null;
}

/**
 * Session top-bar action body: read the current selection (read-only), locate it
 * in the captured snapshot, and open a prefilled term dialog. Never mutates host DOM.
 */
export function addSelectionToGlossary(
  ctx: PluginFrontendContext,
  view: PluginSessionViewContext,
): void {
  const selection = (window.getSelection()?.toString() ?? "").trim(),
    located = locateSelection(view, selection);
  openTermDialog(ctx, ctx.signal, null, {
    context: located?.windowText ?? "",
    form: selection,
    lessonChatId: view.sessionId,
    lessonTitle: view.title,
    note:
      selection && !located
        ? "The selection was not found in the transcript; the context field is empty."
        : undefined,
    originMessageId: located?.messageId ?? null,
    originQuote: located ? selection : null,
  });
}
