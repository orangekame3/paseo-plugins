/**
 * Pure assistant-message analysis: final-message extraction, previews, and Japanese/English
 * question detection. No imports at all, so it runs under `node --test` and in both runtimes.
 */

/** Longest one-line preview stored on an item. */
export const MAX_PREVIEW_CHARS = 280;
/** Longest message body stored on an item, shown in the popover and on Inbox cards. */
export const MAX_BODY_CHARS = 4000;
/** How many trailing prose lines are checked for a question. Questions sit at the end of a reply. */
export const QUESTION_TAIL_LINES = 6;

// ---------------------------------------------------------------------------
// Timeline extraction

/** Structural subset of a fetched timeline entry (`FetchAgentTimelinePayload["entries"][number]`). */
export interface TimelineEntryLike {
  readonly turnId?: string;
  readonly item: { readonly type: string; readonly text?: string; readonly messageId?: string };
}

/**
 * The final assistant message of a turn: the trailing run of `assistant_message` items after the
 * last tool call. Reasoning and todo items inside the run are skipped. Entries of other turns are
 * ignored when `turnId` is known; when no entry carries it, every entry counts.
 */
export function extractFinalAssistantText(entries: readonly TimelineEntryLike[], turnId: string | null): string {
  const inTurn = turnId ? entries.filter((entry) => entry.turnId === turnId) : entries;
  const scoped = inTurn.length > 0 ? inTurn : turnId && entries.every((entry) => !entry.turnId) ? entries : [];
  const parts: { text: string; messageId: string | undefined }[] = [];
  for (let index = scoped.length - 1; index >= 0; index -= 1) {
    const item = scoped[index]!.item;
    if (item.type === "assistant_message") {
      if (typeof item.text === "string") parts.unshift({ text: item.text, messageId: item.messageId });
      continue;
    }
    if (item.type === "reasoning" || item.type === "todo") continue;
    // A tool call or user message ends the run. When it comes after the last assistant text,
    // the turn has no final message.
    break;
  }
  let text = "";
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index]!;
    const previous = parts[index - 1];
    // Streamed chunks of one message share an id; separate messages get a paragraph break.
    const sameMessage = previous !== undefined && previous.messageId === part.messageId;
    text += index === 0 || sameMessage ? part.text : `\n\n${part.text}`;
  }
  return text.trim();
}

// ---------------------------------------------------------------------------
// Text cleanup

const FENCE = /^\s{0,3}(```|~~~)/;
const URL = /\b(?:https?:\/\/|www\.)[^\s<>()\]]+/gi;

/** Removes fenced code blocks, keeping the prose around them. Unclosed fences drop the rest. */
export function stripCodeBlocks(text: string): string {
  const out: string[] = [];
  let fence: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const match = FENCE.exec(line);
    if (fence) {
      if (match && match[1] === fence) fence = null;
      continue;
    }
    if (match) {
      fence = match[1]!;
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

/** Removes inline code, URLs, and markdown link targets so their `?` never reads as a question. */
export function stripInlineNoise(line: string): string {
  return line
    .replace(/`[^`]*`/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<(?:https?:\/\/)[^>]*>/gi, " ")
    .replace(URL, " ");
}

/** Prose lines with code, URLs, and markdown decoration removed. Blank lines dropped. */
export function proseLines(text: string): string[] {
  return stripCodeBlocks(text)
    .split(/\r?\n/)
    .filter((line) => !/^(?: {4}|\t)/.test(line) || /^\s*(?:[-*+]|\d+[.)])\s/.test(line))
    .map((line) => cleanMarkdownLine(stripInlineNoise(line)))
    .filter((line) => line.length > 0);
}

function cleanMarkdownLine(line: string): string {
  return line
    .replace(/^\s*>+\s?/, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, "")
    .replace(/\*\*|__|~~/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isHeading(raw: string): boolean {
  return /^\s{0,3}#{1,6}\s/.test(raw);
}

export function truncate(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return `${chars.slice(0, Math.max(0, max - 1)).join("").trimEnd()}…`;
}

/** A single-line preview of a message: code blocks become "[code]" and whitespace collapses. */
export function buildPreview(text: string, max: number = MAX_PREVIEW_CHARS): string {
  const lines: string[] = [];
  let fence: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const match = FENCE.exec(line);
    if (fence) {
      if (match && match[1] === fence) fence = null;
      continue;
    }
    if (match) {
      fence = match[1]!;
      lines.push("[code]");
      continue;
    }
    const cleaned = cleanMarkdownLine(line.replace(/^\s{0,3}#{1,6}\s+/, "").replace(/`([^`]*)`/g, "$1"));
    if (cleaned) lines.push(cleaned);
  }
  return truncate(lines.join(" ").replace(/\s+/g, " ").trim(), max);
}

// ---------------------------------------------------------------------------
// Question detection

/** Ends with a question mark, allowing closing quotes, brackets, and emphasis after it. */
const ENDS_WITH_QUESTION = /[?？][\s)）」』"'”’*_]*$/;

const JAPANESE_REQUESTS: readonly RegExp[] = [
  /でしょうか/,
  /よろしい(?:です|でしょう)か/,
  /(?:て|で)も(?:いい|よい|良い|大丈夫)(?:です|でしょう)?か/,
  /どう(?:しますか|しましょう|されますか|いたしましょう)/,
  /いかが(?:ですか|でしょう|いたしましょう|しますか)/,
  /(?:ご|お)?確認(?:を)?(?:ください|下さい|お願い|して(?:ください|いただけ|もらえ)|いただけ|願います)/,
  /確認させて(?:ください|いただけ)/,
  /確認が必要(?:です|になります|でした)/,
  /教えて(?:ください|下さい|いただけ|もらえ)/,
  /選んで(?:ください|下さい|いただけ|もらえ|ほしい)/,
  /選択して(?:ください|下さい|いただけ)/,
  /(?:ご)?(?:指示|判断|回答|返答|承認|検討)(?:を)?(?:ください|下さい|お願い|いただけ)/,
  /お知らせ(?:ください|下さい)/,
  /決めて(?:ください|下さい|いただけ)/,
  /(?:しますか|しましょうか|ますか)[。．]?$/,
];

const ENGLISH_REQUESTS: readonly RegExp[] = [
  /\b(?:should|shall) i\b/i,
  /\bwould you (?:like|prefer|want)\b/i,
  /\bdo you (?:want|prefer|need)\b/i,
  /\bhow would you like\b/i,
  /\b(?:want|like) me to\b/i,
  /\bplease (?:confirm|choose|select|pick|decide|advise|clarify|let me know|review and (?:approve|confirm))\b/i,
  /\b(?:can|could) you (?:confirm|clarify|decide|choose|tell me)\b/i,
  /\blet me know (?:if|whether|which|how|what|when)\b/i,
  /\bwhich (?:option|approach|one|of these|way|path)\b/i,
  /\b(?:need|awaiting|waiting for|require) your (?:input|confirmation|approval|decision|go-ahead|answer)\b/i,
  /\bbefore i (?:proceed|continue|go ahead)\b/i,
  /\bconfirm (?:that|whether|if) (?:you|this|it|i)\b/i,
];

/** Polite closings that look like requests but do not need an answer. */
const NEGATIVE_PATTERNS: readonly RegExp[] = [
  /\blet me know if (?:you )?(?:have|need|want|run into|see|notice) (?:any|anything|more|further|other)\b/i,
  /\bif you (?:have|need) (?:any )?(?:other |further |more )?(?:questions|changes|help|adjustments)\b/i,
  /\bfeel free to\b/i,
  /\bhappy to help\b/i,
  /(?:何か|ご不明な点|ご質問|ご要望)(?:が)?(?:あれば|ありましたら|ございましたら)/,
  /お気軽に/,
];

function hasRequestPhrase(line: string): boolean {
  return JAPANESE_REQUESTS.some((pattern) => pattern.test(line)) || ENGLISH_REQUESTS.some((pattern) => pattern.test(line));
}

function isPoliteClosing(line: string): boolean {
  return NEGATIVE_PATTERNS.some((pattern) => pattern.test(line));
}

/** Whether one cleaned prose line asks the user something. */
export function isQuestionLine(line: string, options: { heading?: boolean } = {}): boolean {
  if (!line) return false;
  if (isPoliteClosing(line) && !/\b(?:should|shall) i\b|\bwhich (?:option|approach)\b/i.test(line)) return false;
  // Section headings such as "## Why does this work?" are rhetorical, but a request phrase counts.
  if (!options.heading && ENDS_WITH_QUESTION.test(line)) return true;
  return hasRequestPhrase(line);
}

export interface QuestionDetection {
  readonly isQuestion: boolean;
  /** The question lines, joined, when one was found. */
  readonly question: string | null;
}

/**
 * Finds a question or confirmation request in the trailing prose of a message. Fenced code blocks,
 * inline code, URLs, and markdown link targets are removed first so their `?` never counts.
 */
export function detectQuestion(text: string, tailLines: number = QUESTION_TAIL_LINES): QuestionDetection {
  if (!text.trim()) return { isQuestion: false, question: null };
  const rawLines = stripCodeBlocks(text).split(/\r?\n/);
  const lines: { text: string; heading: boolean }[] = [];
  for (const raw of rawLines) {
    if (/^(?: {4}|\t)/.test(raw) && !/^\s*(?:[-*+]|\d+[.)])\s/.test(raw)) continue;
    const heading = isHeading(raw);
    const cleaned = cleanMarkdownLine(stripInlineNoise(raw.replace(/^\s{0,3}#{1,6}\s+/, "")));
    if (cleaned) lines.push({ text: cleaned, heading });
  }
  const tail = lines.slice(-Math.max(1, tailLines));
  const matches = tail.filter((line) => isQuestionLine(line.text, { heading: line.heading })).map((line) => line.text);
  if (matches.length === 0) return { isQuestion: false, question: null };
  return { isQuestion: true, question: matches.join(" ") };
}

export interface TurnClassification {
  readonly kind: "question" | "completed";
  readonly preview: string;
  readonly body: string;
  readonly question: string | null;
}

/** Classifies a finished turn's final assistant message as a question or a completion. */
export function classifyTurnMessage(text: string): TurnClassification {
  const body = truncate(text.trim(), MAX_BODY_CHARS);
  const detection = detectQuestion(text);
  if (detection.isQuestion && detection.question) {
    return { kind: "question", preview: truncate(detection.question, MAX_PREVIEW_CHARS), body, question: detection.question };
  }
  return { kind: "completed", preview: buildPreview(text), body, question: null };
}
