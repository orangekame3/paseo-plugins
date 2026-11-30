// Pure state helpers for the Live Markdown file panel.
// No React, React Native, or Node imports so this module stays unit-testable.

export type ViewMode = "preview" | "source";

export interface TabPreferences {
  readonly viewMode: ViewMode;
  readonly autoReload: boolean;
}

export const DEFAULT_TAB_PREFERENCES: TabPreferences = Object.freeze({
  viewMode: "preview",
  autoReload: true,
});

/** Debounce applied to automatic reloads so multi-write edits coalesce into one render. */
export const AUTO_RELOAD_DEBOUNCE_MS = 120;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isViewMode(value: unknown): value is ViewMode {
  return value === "preview" || value === "source";
}

/** Reads persisted `tab.state`, falling back to defaults for missing or invalid fields. */
export function parseTabPreferences(raw: unknown): TabPreferences {
  if (!isRecord(raw)) return DEFAULT_TAB_PREFERENCES;
  return {
    viewMode: isViewMode(raw.viewMode) ? raw.viewMode : DEFAULT_TAB_PREFERENCES.viewMode,
    autoReload: typeof raw.autoReload === "boolean" ? raw.autoReload : DEFAULT_TAB_PREFERENCES.autoReload,
  };
}

/** Serializable form for `tab.setState`. */
export function serializeTabPreferences(prefs: TabPreferences): { viewMode: ViewMode; autoReload: boolean } {
  return { viewMode: prefs.viewMode, autoReload: prefs.autoReload };
}

export type DocumentStatus = "loading" | "ready" | "error" | "deleted";

export interface DocumentState {
  readonly status: DocumentStatus;
  /** Last successfully read text. Kept during reloads and errors so the preview never flashes blank. */
  readonly text: string | null;
  readonly isReloading: boolean;
  /**
   * Used as the Markdown `key`. Incremented only by explicit (manual) loads so the renderer is
   * remounted on demand; automatic reloads update the children in place.
   */
  readonly renderRevision: number;
  /** A disk change arrived while auto-reload was off and no read since has covered it. */
  readonly hasPendingChange: boolean;
  /**
   * Monotonic count of disk-change events. A read captures it when it starts; a completed read
   * clears `hasPendingChange` only if no change arrived in the meantime.
   */
  readonly changeGeneration: number;
  readonly lastUpdatedAt: number | null;
  readonly errorMessage: string | null;
}

export const INITIAL_DOCUMENT_STATE: DocumentState = Object.freeze({
  status: "loading",
  text: null,
  isReloading: true,
  renderRevision: 0,
  hasPendingChange: false,
  changeGeneration: 0,
  lastUpdatedAt: null,
  errorMessage: null,
});

export type DocumentAction =
  | { type: "loadStarted" }
  | {
      type: "loadSucceeded";
      text: string;
      at: number;
      /** `changeGeneration` captured when the read started. */
      generation: number;
      /** True for explicit loads (Reload button, Retry, Check again) to remount the renderer. */
      remount: boolean;
    }
  | { type: "loadFailed"; message: string }
  | { type: "fileDeleted" }
  | { type: "changeDetected"; autoReload: boolean };

export function documentReducer(state: DocumentState, action: DocumentAction): DocumentState {
  switch (action.type) {
    case "loadStarted":
      return {
        ...state,
        // Without content there is nothing to keep on screen, so show the loading state.
        status: state.text === null && state.status !== "deleted" ? "loading" : state.status,
        isReloading: true,
      };
    case "loadSucceeded":
      return {
        ...state,
        status: "ready",
        text: action.text,
        isReloading: false,
        renderRevision: action.remount ? state.renderRevision + 1 : state.renderRevision,
        // A change that arrived after this read started is not reflected in its text.
        hasPendingChange: state.hasPendingChange && action.generation !== state.changeGeneration,
        lastUpdatedAt: action.at,
        errorMessage: null,
      };
    case "loadFailed":
      return {
        ...state,
        status: "error",
        isReloading: false,
        errorMessage: action.message,
      };
    case "fileDeleted":
      return {
        ...state,
        status: "deleted",
        isReloading: false,
        hasPendingChange: false,
        errorMessage: null,
      };
    case "changeDetected":
      // With auto-reload on, the panel schedules a reload, so only the generation advances.
      return {
        ...state,
        changeGeneration: state.changeGeneration + 1,
        hasPendingChange: action.autoReload ? state.hasPendingChange : true,
      };
    default:
      return state;
  }
}

/** True when an error should be shown inline above still-visible content. */
export function hasInlineError(state: DocumentState): boolean {
  return state.status === "error" && state.text !== null;
}

/** Returns a user-facing message for an unknown thrown value. */
export function errorMessageOf(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return "Could not read the file.";
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** Formats a timestamp as local `HH:MM:SS`; empty for null or invalid input. */
export function formatUpdatedTime(timestamp: number | null): string {
  if (timestamp === null || !Number.isFinite(timestamp)) return "";
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "";
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}
