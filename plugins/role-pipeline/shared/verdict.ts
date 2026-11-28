// Reads the Reviewer & QA worker's verdict from its final reply. Pure and dependency free.
// An answer without an explicit verdict line is "unknown", never "approve".
import type { Verdict } from "./contracts";

export const MAX_VERDICT_SUMMARY_CHARS = 6000;

export interface ParsedVerdict {
  verdict: Verdict;
  summary: string;
}

/** Strips list bullets, heading marks, quotes, numbering, and inline markdown emphasis from a line. */
function cleanLine(line: string): string {
  let text = line.trim();
  // Leading quote, bullet, heading, or "1." markers, possibly repeated ("> - **...").
  for (let guard = 0; guard < 8; guard++) {
    const next = text.replace(/^(?:>+|[-*+•]|#{1,6}|\d+[.)])\s+/, "");
    if (next === text) break;
    text = next;
  }
  return text.replace(/[*_`~]/g, "").trim();
}

const APPROVE_PATTERN = /^approved?\b/i;
const CHANGES_PATTERN = /^(?:changes[\s_-]*requested|request(?:ed)?[\s_-]*changes)\b/i;
const AMBIGUOUS_PATTERN =
  /^(?:approved?\s*(?:\/|\||\bor\b)\s*(?:verdict\s*[:=\-]\s*)?changes[\s_-]*requested|changes[\s_-]*requested\s*(?:\/|\||\bor\b)\s*(?:verdict\s*[:=\-]\s*)?approved?)\b/i;

/** The verdict a single line states, or null when it states none. */
export function verdictFromLine(line: string): Exclude<Verdict, "unknown"> | null {
  const text = cleanLine(line);
  const match = /^verdict\s*[:=\-]\s*(.+)$/i.exec(text);
  if (!match) return null;
  const value = match[1].trim();
  const approve = APPROVE_PATTERN.test(value);
  const changes = CHANGES_PATTERN.test(value);
  // A line offering both as choices (the instruction echoed back) states nothing.
  if (AMBIGUOUS_PATTERN.test(value)) return null;
  if (approve) return "approve";
  if (changes) return "changes_requested";
  return null;
}

function boundSummary(text: string, max: number): string {
  const collapsed = text.replace(/\n{3,}/g, "\n\n").trim();
  if (collapsed.length <= max) return collapsed;
  const suffix = " ...[truncated]";
  return collapsed.slice(0, Math.max(0, max - suffix.length)).trimEnd() + suffix;
}

/**
 * Takes the last explicit `VERDICT:` line. The summary is the reply without its verdict lines,
 * trimmed and bounded.
 */
export function parseVerdict(text: string | null | undefined, maxSummaryChars = MAX_VERDICT_SUMMARY_CHARS): ParsedVerdict {
  const source = (text ?? "").replace(/\r\n?/g, "\n");
  const lines = source.split("\n");
  let verdict: Verdict = "unknown";
  const kept: string[] = [];
  for (const line of lines) {
    const found = verdictFromLine(line);
    if (found) {
      verdict = found;
      continue;
    }
    kept.push(line);
  }
  return { verdict, summary: boundSummary(kept.join("\n"), maxSummaryChars) };
}

/** Minimal shape of a timeline page entry. */
export interface TimelineEntryLike {
  readonly item?: { readonly type?: string; readonly text?: unknown } | null;
}

/** Joins the assistant messages of a timeline page, in order. Null when there are none. */
export function extractAssistantText(entries: readonly TimelineEntryLike[] | null | undefined): string | null {
  if (!Array.isArray(entries)) return null;
  const parts: string[] = [];
  for (const entry of entries) {
    const item = entry?.item;
    if (item && item.type === "assistant_message" && typeof item.text === "string" && item.text.trim()) {
      parts.push(item.text);
    }
  }
  return parts.length > 0 ? parts.join("\n") : null;
}

/**
 * Parses the timeline text first and falls back to the last message reported by the turn when the
 * timeline holds no verdict.
 */
export function parseWorkerVerdict(timelineText: string | null, lastMessage: string | null): ParsedVerdict {
  const primary = parseVerdict(timelineText);
  if (primary.verdict !== "unknown" || !lastMessage) return primary;
  const fallback = parseVerdict(lastMessage);
  if (fallback.verdict !== "unknown" || !primary.summary) return fallback;
  return primary;
}
