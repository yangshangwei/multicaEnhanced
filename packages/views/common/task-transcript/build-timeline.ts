import type { TaskMessagePayload } from "@multica/core/types/events";
import { redactSecrets } from "./redact";

/** A unified timeline entry: tool calls, thinking, text, and errors in chronological order. */
export interface TimelineItem {
  seq: number;
  type: "tool_use" | "tool_result" | "thinking" | "text" | "error";
  tool?: string;
  content?: string;
  input?: Record<string, unknown>;
  output?: string;
  created_at?: string;
  /** True when the server returned a truncated summary output that can be expanded on demand. */
  output_truncated?: boolean;
  /** True when `output` has been intentionally left unredacted for lazy inspection. */
  output_redacted?: boolean;
}

export interface BuildTimelineOptions {
  /**
   * When true, skips eager secret redaction on `tool_result.output` during list
   * reduction. Callers rendering or copying `output` MUST pass it through
   * `redactSecrets()` on display.
   */
  lazyRedactOutput?: boolean;
}

function canMergeStreamingText(prev: TimelineItem, next: TimelineItem): boolean {
  return (prev.type === "thinking" || prev.type === "text") && prev.type === next.type;
}

function isSortedBySeq(items: readonly { seq: number }[]): boolean {
  for (let i = 1; i < items.length; i += 1) {
    if (items[i]!.seq < items[i - 1]!.seq) return false;
  }
  return true;
}

/** Merge adjacent text/thinking fragments that were split only by daemon flush timing. */
export function coalesceTimelineItems(items: TimelineItem[]): TimelineItem[] {
  const ordered = isSortedBySeq(items) ? items : [...items].sort((a, b) => a.seq - b.seq);
  const out: TimelineItem[] = [];

  for (const item of ordered) {
    const prev = out[out.length - 1];
    if (prev && canMergeStreamingText(prev, item)) {
      out[out.length - 1] = {
        ...prev,
        content: `${prev.content ?? ""}${item.content ?? ""}`,
        created_at: item.created_at ?? prev.created_at,
      };
      continue;
    }
    out.push(item);
  }

  return out;
}

export function appendTimelineItem(items: TimelineItem[], item: TimelineItem): TimelineItem[] {
  return coalesceTimelineItems([...items, item]);
}

// Per-message redaction memoization so historical messages are never scanned twice.
const redactedContentCache = new WeakMap<TaskMessagePayload, string>();
const redactedOutputCache = new WeakMap<TaskMessagePayload, string>();

function redactMessageContent(msg: TaskMessagePayload): string | undefined {
  if (!msg.content) return msg.content;
  const cached = redactedContentCache.get(msg);
  if (cached !== undefined) return cached;
  const redacted = redactSecrets(msg.content);
  redactedContentCache.set(msg, redacted);
  return redacted;
}

function redactMessageOutput(msg: TaskMessagePayload): string | undefined {
  if (!msg.output) return msg.output;
  const cached = redactedOutputCache.get(msg);
  if (cached !== undefined) return cached;
  const redacted = redactSecrets(msg.output);
  redactedOutputCache.set(msg, redacted);
  return redacted;
}

interface TimelineCacheEntry {
  sourceArray: readonly TaskMessagePayload[];
  prefix: readonly TaskMessagePayload[];
  len: number;
  lastSeq: number;
  items: TimelineItem[];
  /** Unredacted content of the trailing text/thinking item so split secrets coalesce cleanly before redaction. */
  rawTailContent: string | undefined;
  lazyRedactOutput: boolean;
}

const MAX_TIMELINE_CACHE_ENTRIES = 12;
const timelineStreamCache = new Map<string, TimelineCacheEntry>();

function cacheKeyFor(msgs: readonly TaskMessagePayload[], lazyRedactOutput: boolean): string {
  const taskId = msgs[0]?.task_id ?? "__anon__";
  return lazyRedactOutput ? `${taskId}:lazy` : `${taskId}:full`;
}

function setStreamCache(key: string, entry: TimelineCacheEntry): void {
  if (timelineStreamCache.size >= MAX_TIMELINE_CACHE_ENTRIES && !timelineStreamCache.has(key)) {
    const oldestKey = timelineStreamCache.keys().next().value;
    if (oldestKey !== undefined) timelineStreamCache.delete(oldestKey);
  }
  timelineStreamCache.set(key, entry);
}

function toTimelineItem(
  msg: TaskMessagePayload,
  type: TimelineItem["type"],
  lazyRedactOutput: boolean,
): TimelineItem {
  const outputTruncated = (msg as TaskMessagePayload & { output_truncated?: boolean }).output_truncated;
  return {
    seq: msg.seq,
    type,
    tool: msg.tool,
    content: redactMessageContent(msg),
    input: msg.input,
    output: lazyRedactOutput ? msg.output : redactMessageOutput(msg),
    created_at: msg.created_at,
    ...(outputTruncated ? { output_truncated: true } : {}),
    ...(msg.output !== undefined ? { output_redacted: !lazyRedactOutput } : {}),
  };
}

/**
 * Build a chronologically ordered timeline from raw task messages.
 *
 * Uses an O(Δ) incremental prefix fast-path when streaming appends new
 * monotonic `seq` frames onto the previously reduced message prefix, falling
 * back to full coalescing with per-message WeakMap redaction memoization on
 * out-of-order or replaced histories.
 */
export function buildTimeline(
  msgs: TaskMessagePayload[],
  options?: BuildTimelineOptions,
): TimelineItem[] {
  if (msgs.length === 0) return [];

  const lazyRedactOutput = options?.lazyRedactOutput === true;
  const key = cacheKeyFor(msgs, lazyRedactOutput);
  const cached = timelineStreamCache.get(key);

  if (cached && cached.sourceArray === msgs) {
    return cached.items;
  }

  let prefixMatches = false;
  if (cached && msgs.length >= cached.len) {
    prefixMatches = true;
    for (let i = 0; i < cached.len; i += 1) {
      if (msgs[i] !== cached.prefix[i]) {
        prefixMatches = false;
        break;
      }
    }
  }

  if (cached && prefixMatches) {
    if (msgs.length === cached.len) {
      return cached.items;
    }

    // Verify the appended tail is strictly monotonic after the cached prefix.
    let tailMonotonic = true;
    let prevSeq = cached.lastSeq;
    for (let i = cached.len; i < msgs.length; i += 1) {
      const seq = msgs[i]!.seq;
      if (seq < prevSeq) {
        tailMonotonic = false;
        break;
      }
      prevSeq = seq;
    }

    if (tailMonotonic) {
      const out = cached.items.slice();
      let rawTailContent = cached.rawTailContent;

      for (let i = cached.len; i < msgs.length; i += 1) {
        const msg = msgs[i]!;
        if (msg.type === "status") continue;
        const prev = out[out.length - 1];
        if (prev && (prev.type === "thinking" || prev.type === "text") && prev.type === msg.type) {
          const mergedRaw = `${rawTailContent ?? prev.content ?? ""}${msg.content ?? ""}`;
          rawTailContent = mergedRaw;
          out[out.length - 1] = {
            ...prev,
            content: mergedRaw ? redactSecrets(mergedRaw) : mergedRaw,
            created_at: msg.created_at ?? prev.created_at,
          };
        } else {
          rawTailContent =
            msg.type === "thinking" || msg.type === "text" ? msg.content : undefined;
          out.push(toTimelineItem(msg, msg.type, lazyRedactOutput));
        }
      }

      setStreamCache(key, {
        sourceArray: msgs,
        prefix: msgs.slice(),
        len: msgs.length,
        lastSeq: prevSeq,
        items: out,
        rawTailContent,
        lazyRedactOutput,
      });
      return out;
    }
  }

  // Full path (initial load or out-of-order insertion).
  const ordered = isSortedBySeq(msgs) ? msgs : [...msgs].sort((a, b) => a.seq - b.seq);
  const out: TimelineItem[] = [];
  let rawTailContent: string | undefined;
  let tailWasMerged = false;

  const finalizeTailIfMerged = () => {
    if (!tailWasMerged || out.length === 0) return;
    const tail = out[out.length - 1]!;
    if (rawTailContent) {
      out[out.length - 1] = {
        ...tail,
        content: redactSecrets(rawTailContent),
      };
    }
    tailWasMerged = false;
  };

  for (const msg of ordered) {
    if (msg.type === "status") continue;
    const prev = out[out.length - 1];
    if (prev && (prev.type === "thinking" || prev.type === "text") && prev.type === msg.type) {
      rawTailContent = `${rawTailContent ?? ""}${msg.content ?? ""}`;
      tailWasMerged = true;
      out[out.length - 1] = {
        ...prev,
        content: rawTailContent,
        created_at: msg.created_at ?? prev.created_at,
      };
      continue;
    }

    finalizeTailIfMerged();
    if (msg.type === "thinking" || msg.type === "text") {
      rawTailContent = msg.content;
      tailWasMerged = false;
    } else {
      rawTailContent = undefined;
    }
    out.push(toTimelineItem(msg, msg.type, lazyRedactOutput));
  }
  finalizeTailIfMerged();

  if (isSortedBySeq(msgs)) {
    setStreamCache(key, {
      sourceArray: msgs,
      prefix: msgs.slice(),
      len: msgs.length,
      lastSeq: msgs[msgs.length - 1]!.seq,
      items: out,
      rawTailContent,
      lazyRedactOutput,
    });
  }

  return out;
}
