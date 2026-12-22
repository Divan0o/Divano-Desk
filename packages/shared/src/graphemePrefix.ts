import { splitsSurrogatePair } from "./utf16.ts";

const COMBINING_MARK_START = /^\p{M}/u;
// Bounded backward scan for an adjacent ASCII break so a long prefix stays out of ICU
// without risking a wrong Regional Indicator parity when no safe break is nearby.
const SUFFIX_SAFE_BREAK_LOOKBACK = 256;

let segmenter: Intl.Segmenter | undefined;

// Built on first use: constructing ICU segmenters at import is a measurable share of server cold boot.
export function graphemeSegmenter(): Intl.Segmenter {
  // oxlint-disable-next-line t3code/no-hermes-unsupported-apis -- This subpath is only used by Node and web clients, never by the Hermes bundle.
  return (segmenter ??= new Intl.Segmenter(undefined, { granularity: "grapheme" }));
}

// Adjacent ASCII units break except for CRLF. Non-ASCII needs the full cluster rules.
function isSafeAsciiBreak(text: string, index: number): boolean {
  const prev = text.charCodeAt(index - 1);
  const curr = text.charCodeAt(index);
  return prev < 128 && curr < 128 && !(prev === 0x0d && curr === 0x0a);
}

function findSafeSuffixBase(text: string, start: number): number {
  const minIndex = Math.max(1, start - SUFFIX_SAFE_BREAK_LOOKBACK);
  for (let index = start - 1; index >= minIndex; index -= 1) {
    if (isSafeAsciiBreak(text, index)) return index;
  }
  return 0;
}

function normalizeLimit(limit: number): number {
  const floored = Math.floor(limit);
  return floored >= 1 ? floored : 0;
}

function graphemePrefixWithBudget(text: string, budget: number): string {
  if (budget === 0) return "";
  if (text.length <= budget) return text;

  // Adjacent ASCII units break except for CRLF. Non-ASCII needs the full cluster rules.
  if (isSafeAsciiBreak(text, budget)) {
    return text.slice(0, budget);
  }

  // Include the code point at the cut without copying a potentially huge tail into ICU.
  const segments = graphemeSegmenter().segment(text.slice(0, budget + 2));
  let end = segments.containing(budget)!.index;
  // Segmenter can put a dependent vowel sign (Myanmar ါ) in its own cluster.
  while (end > 0 && COMBINING_MARK_START.test(text.slice(end, end + 2))) {
    end = segments.containing(end - 1)!.index;
  }
  return text.slice(0, end);
}

export function graphemePrefix(text: string, limit: number): string {
  return graphemePrefixWithBudget(text, normalizeLimit(limit));
}

export function graphemePrefixNonEmpty(text: string, limit: number): string {
  const budget = normalizeLimit(limit);
  if (budget === 0 || !text) return "";
  const prefix = graphemePrefixWithBudget(text, budget);
  if (prefix) return prefix;
  // Keep some text even when the first cluster exceeds the whole budget.
  return text.slice(0, splitsSurrogatePair(text, budget) ? budget - 1 : budget);
}

// Keep whole grapheme clusters within the code point limit so a flag or joined emoji is never cut.
export function graphemePrefixByCodePoints(
  text: string,
  limit: number,
): { text: string; truncated: boolean } {
  const budget = normalizeLimit(limit);
  if (budget === 0) return { text: "", truncated: text.length > 0 };
  // Convert a code-point budget to a UTF-16 offset, then use the same boundary
  // check as titles. Never segment or copy the entire tail of an oversized input.
  if (text.length > budget) {
    let points = 0;
    let end = 0;
    for (const point of text) {
      if (++points > budget) {
        return { text: graphemePrefixWithBudget(text, end), truncated: true };
      }
      end += point.length;
    }
  }
  return { text, truncated: false };
}

export function graphemeSuffix(text: string, limit: number): string {
  const budget = normalizeLimit(limit);
  if (budget === 0) return "";
  if (text.length <= budget) return text;
  const start = text.length - budget;

  // Adjacent ASCII units break except for CRLF. Non-ASCII needs the full cluster rules.
  if (isSafeAsciiBreak(text, start)) {
    return text.slice(start);
  }

  const base = findSafeSuffixBase(text, start);
  const segments = graphemeSegmenter().segment(base === 0 ? text : text.slice(base));
  const localCut = start - base;
  const cluster = segments.containing(localCut)!;
  let suffixStart =
    cluster.index === localCut ? start : base + cluster.index + cluster.segment.length;
  // Segmenter can put dependent vowel signs (Myanmar ါ) in their own cluster; drop orphans.
  while (
    suffixStart < text.length &&
    COMBINING_MARK_START.test(text.slice(suffixStart, suffixStart + 2))
  ) {
    const markCluster = segments.containing(suffixStart - base)!;
    suffixStart = base + markCluster.index + markCluster.segment.length;
  }
  return text.slice(suffixStart);
}
