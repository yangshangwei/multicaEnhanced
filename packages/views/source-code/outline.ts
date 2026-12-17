export interface OutlineEntry {
  name: string;
  line: number;
}

// This is a lexical outline. Each pattern captures one symbol per line.
const scriptSymbols = [
  /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+|abstract\s+)?(?:class|interface|type|enum|function\*?)\s+([\w$]+)/,
  /^(?:export\s+)?(?:const|let|var)\s+([\w$]+)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:function\b|(?:\([^)]*\)|[\w$]+)\s*(?::[^=]+)?=>)/,
];
const symbolsByLanguage = new Map<string, RegExp[]>([
  ["typescript", scriptSymbols],
  ["javascript", scriptSymbols],
  ["go", [/^func\s+(?:\([^)]*\)\s+)?(\w+)/, /^type\s+(\w+)/]],
  ["python", [/^(?:async\s+)?(?:class|def)\s+(\w+)/]],
  ["markdown", [/^#{1,6}\s+(.+?)(?:\s+#+)?$/]],
  ["json", [/^"([^"]+)"\s*:/]],
  ["rust", [/^(?:pub\s+)?(?:async\s+)?(?:fn|struct|enum|trait|type)\s+(\w+)/]],
]);

export function extractCodeOutline(content: string, language?: string): OutlineEntry[] {
  const patterns = language && symbolsByLanguage.get(language);
  if (!patterns) return [];
  const entries: OutlineEntry[] = [];
  let fence = "";
  for (const [index, text] of content.split("\n").entries()) {
    const line = text.trim();
    if (language === "markdown") {
      const marker = line.match(/^(~{3,}|\x60{3,})/)?.[0];
      if (marker && !fence) {
        fence = marker;
        continue;
      }
      if (fence) {
        if (line.startsWith(fence)) fence = "";
        continue;
      }
    }
    for (const pattern of patterns) {
      const name = pattern.exec(line)?.[1];
      if (!name) continue;
      entries.push({ name, line: index + 1 });
      break;
    }
    if (entries.length >= 500) break;
  }
  return entries;
}
