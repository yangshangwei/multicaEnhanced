// @vitest-environment node
import { expect, it } from "vitest";
import { extractCodeOutline } from "./outline";

it("keeps one-based line numbers for declarations and assigned functions", () => {
  expect(extractCodeOutline([
    "export interface Item {}",
    "// function ignored()",
    "export type Items = Item[];",
    "export default async function load() {}",
    "const size = (items: Items) => items.length;",
    "const count = 2;",
  ].join("\r\n"), "typescript")).toEqual([
    { name: "Item", line: 1 },
    { name: "Items", line: 3 },
    { name: "load", line: 4 },
    { name: "size", line: 5 },
  ]);
});

it.each([
  ["go", "type Entry struct{}\nfunc (e *Entry) Save() {}", ["Entry", "Save"]],
  ["python", "class Entry:\n  async def save(self):", ["Entry", "save"]],
  ["markdown", "# Overview\n~~~sh\n# skip\n~~~\n## Install ##", ["Overview", "Install"]],
  ["json", '{\n "name": "demo",\n "options": {}\n}', ["name", "options"]],
  ["plaintext", "class Entry", []],
] as const)("recognizes %s symbols", (language, content, names) => {
  expect(extractCodeOutline(content, language).map((s) => s.name)).toEqual(names);
});
