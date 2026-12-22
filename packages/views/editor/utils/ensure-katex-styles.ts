/**
 * On-demand KaTeX stylesheet loader.
 *
 * Keeps `katex/dist/katex.min.css` (and its ~60 font-face declarations) out of
 * the initial CSS bundle so pages without LaTeX formulas pay zero CSS cost.
 */

const SINGLE_DOLLAR_RE = /(?<!\\)(?<!\$)\$(?!\s|\$)([^\n$]+?)(?<!\s|\\)\$(?!\$|\d)/;
const LATEX_PAREN_RE = /\\\([\s\S]+?\\\)/;
const LATEX_BRACKET_RE = /\\\[[\s\S]+?\\\]/;

function hasDoubleDollarMath(text: string): boolean {
  let pos = 0;
  while (pos < text.length) {
    const start = text.indexOf("$$", pos);
    if (start === -1) return false;
    if (start > 0 && text[start - 1] === "\\") {
      pos = start + 2;
      continue;
    }
    let searchFrom = start + 2;
    let foundClose = false;
    while (searchFrom < text.length) {
      const end = text.indexOf("$$", searchFrom);
      if (end === -1) return false;
      if (text[end - 1] === "\\") {
        searchFrom = end + 2;
        continue;
      }
      if (text.slice(start + 2, end).trim().length > 0) return true;
      pos = end + 2;
      foundClose = true;
      break;
    }
    if (!foundClose) return false;
  }
  return false;
}

/**
 * Cheaply detects whether a markdown string likely contains LaTeX math syntax
 * (`$$...$$`, `$...$`, `\(...\)`, or `\[...\]`).
 *
 * Uses a fast substring bailout first so prose without `$` or `\` delimiters
 * returns `false` without executing any regular expressions.
 */
export function containsMathSyntax(text: string): boolean {
  if (!text) return false;
  const hasDollar = text.includes("$");
  const hasLatexDelim = text.includes("\\(") || text.includes("\\[");
  if (!hasDollar && !hasLatexDelim) return false;

  if (hasDollar) {
    if (hasDoubleDollarMath(text)) return true;
    if (SINGLE_DOLLAR_RE.test(text)) return true;
  }
  if (hasLatexDelim) {
    if (LATEX_PAREN_RE.test(text)) return true;
    if (LATEX_BRACKET_RE.test(text)) return true;
  }
  return false;
}

let loadedPromise: Promise<void> | null = null;

/**
 * Idempotently loads `katex/dist/katex.min.css` once per runtime session.
 * Resets the cached promise on rejection so a subsequent call can retry.
 */
export function ensureKatexStyles(
  loader: () => Promise<unknown> = () => import("katex/dist/katex.min.css"),
): Promise<void> {
  if (!loadedPromise) {
    loadedPromise = Promise.resolve()
      .then(() => loader())
      .then(
        () => undefined,
        (err) => {
          loadedPromise = null;
          throw err;
        },
      );
  }
  return loadedPromise;
}

/** @internal Test-only reset for the cached load promise. */
export function resetKatexStylesForTest(): void {
  loadedPromise = null;
}
