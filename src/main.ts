/** Glossary plugin frontend: Glossary tab view, settings, selection action. */
import type {
  PluginCleanup,
  PluginFrontendContext,
  PluginSettingsSchema,
  PluginWidgetHandle,
} from "learnharness-plugin-api";
import { DEFAULT_SETTINGS, EVENTS, type PluginSettings } from "./contract.ts";
import { addSelectionToGlossary } from "./dialogs.ts";
import { type GlossaryView, mountGlossaryView } from "./view.ts";

/** Settings as persisted by the backend; `revision` guards stale concurrent writes. */
type StoredSettings = PluginSettings & { revision?: number };

function parse(value: unknown): StoredSettings | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const raw = value as Record<string, unknown>;
  if (typeof raw.threshold !== "number" || !Number.isFinite(raw.threshold)) {
    return undefined;
  }
  if (typeof raw.autoScanOpenChat !== "boolean") {
    return undefined;
  }
  const revision =
    typeof raw.revision === "number" && Number.isFinite(raw.revision) ? raw.revision : undefined;
  return {
    autoScanOpenChat: raw.autoScanOpenChat,
    revision,
    threshold: Math.min(0.95, Math.max(0.5, raw.threshold)),
  };
}

/**
 * Window-scoped activation: registers the Glossary view, the top-bar
 * "Add selection to glossary" action and the plugin settings page.
 */
export async function activate(ctx: PluginFrontendContext): Promise<PluginCleanup> {
  let current: StoredSettings | undefined,
    registration: PluginWidgetHandle<PluginSettingsSchema> | undefined,
    view: GlossaryView | undefined,
    disposed = false;

  function rows(settings: StoredSettings): PluginSettingsSchema["rows"] {
    return [
      {
        description: "Minimum confidence for a term to count as Active (0.50–0.95).",
        key: "threshold",
        label: "Activity threshold",
        max: 0.95,
        min: 0.5,
        onChange(next) {
          void save({ threshold: next });
        },
        step: 0.05,
        type: "slider",
        value: settings.threshold,
      },
      {
        description: "Run an activity scan whenever the selected chat's turn settles.",
        key: "autoScanOpenChat",
        label: "Scan the open chat automatically",
        onChange(next) {
          void save({ autoScanOpenChat: next });
        },
        type: "toggle",
        value: settings.autoScanOpenChat,
      },
    ];
  }

  /** Accept a settings snapshot; skip stale revisions, publish rows on first accept. */
  function apply(value: unknown): void {
    if (disposed || ctx.signal.aborted) {
      return;
    }
    const next = parse(value);
    if (!next) {
      return;
    }
    if (
      current?.revision !== undefined &&
      next.revision !== undefined &&
      next.revision <= current.revision
    ) {
      return;
    }
    const changed =
      !current ||
      current.threshold !== next.threshold ||
      current.autoScanOpenChat !== next.autoScanOpenChat;
    current = next;
    const schema: PluginSettingsSchema = { rows: rows(next) };
    if (registration) {
      registration.update(schema);
    } else {
      registration = ctx.registerSettings(schema);
    }
    if (changed) {
      view?.onSettingsChanged();
    }
  }

  async function save(patch: Partial<PluginSettings>): Promise<void> {
    const merged: PluginSettings = { ...(current ?? DEFAULT_SETTINGS), ...patch };
    try {
      const accepted = await ctx.call<{ settings: unknown }>("settings-set", { settings: merged });
      if (!disposed && !ctx.signal.aborted) {
        apply(accepted.settings);
      }
    } catch (error) {
      console.error("Glossary: saving settings failed.", error);
    }
  }

  async function refreshSettings(): Promise<void> {
    const loaded = await ctx.call<{ settings: unknown }>("settings-get");
    if (!disposed && !ctx.signal.aborted) {
      apply(loaded.settings);
    }
  }

  const subscriptions: (() => void)[] = [],
    dispose = (): void => {
      if (disposed) {
        return;
      }
      disposed = true;
      for (const off of subscriptions.splice(0)) {
        off();
      }
      registration?.dispose();
    };
  ctx.cleanup(dispose);

  subscriptions.push(
    ctx.onNotification((event) => {
      if (event.topic === EVENTS.settingsChanged) {
        apply(event.data);
      }
    }),
    ctx.onResync(() => {
      void refreshSettings().catch((error) => {
        if (!disposed) {
          console.error("Glossary: settings resync failed; keeping last accepted settings.", error);
        }
      });
    }),
  );

  ctx.registerView({
    id: "glossary-view",
    mount(container, signal) {
      const mounted = mountGlossaryView(ctx, container, signal, () => current);
      view = mounted;
      return () => {
        if (view === mounted) view = undefined;
        mounted.dispose();
      };
    },
    name: "Glossary",
  });

  const unregisterAction = ctx.registerAction({
      id: "glossary.add-selection",
      name: "Add selection to glossary",
      run(context) {
        if (context.surface !== "session") {
          return;
        }
        addSelectionToGlossary(ctx, context.view);
      },
    }),
    unregisterPlacement = ctx.placeAction({
      actionId: "glossary.add-selection",
      id: "glossary.add-selection-top-bar",
      location: "top-bar",
      sessions: ["teaching", "practice"],
    });
  subscriptions.push(unregisterAction, unregisterPlacement);

  const glossaryIcon =
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path d="M4 19V5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2Zm0 0a2 2 0 0 0 2 2h13"/><path d="M9 7h7"/></svg>',
    unregisterOpenAction = ctx.registerAction({
      icon: glossaryIcon,
      id: "glossary-open",
      name: "Glossary",
      run: () => ctx.app.openView("glossary-view"),
    }),
    unregisterOpenPlacement = ctx.placeAction({
      actionId: "glossary-open",
      id: "glossary-open-sidebar",
      location: "sidebar",
    });
  subscriptions.push(unregisterOpenAction, unregisterOpenPlacement);

  try {
    await refreshSettings();
  } catch (error) {
    dispose();
    throw error;
  }
  return dispose;
}
