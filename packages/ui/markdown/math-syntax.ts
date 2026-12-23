const FENCED_MATH_RE = /(?:^|\n)[ \t]*(?:`{3,}|~{3,})[ \t]*math(?:\s|$)/
const HTML_MATH_CLASS_RE = /\b(?:language-math|math-(?:inline|display))\b/

/**
 * Cheaply checks whether input text can trigger the `remark-math`
 * (`singleDollarTextMath: false`) + `rehype-katex` pipeline:
 * - `$$` delimiters (inline or display math)
 * - fenced ` ```math ` / `~~~math` blocks
 * - raw HTML elements with `language-math`, `math-inline`, or `math-display` classes
 */
export function hasKatexSyntax(text: string): boolean {
  if (!text) return false
  if (text.includes('$$')) return true
  if (!text.includes('math')) return false
  return FENCED_MATH_RE.test(text) || HTML_MATH_CLASS_RE.test(text)
}
