import { Node, mergeAttributes } from "@tiptap/core";
import {
  parseSelectionReference,
  serializeSelectionReference,
  SELECTION_REFERENCE_PREFIX,
  type SelectionReference,
} from "@multica/core/selection-actions/reference";

/** A reference is a snapshot, not an editable instruction or mention node. */
export const SelectionReferenceExtension = Node.create({
  name: "selectionReference",
  group: "block",
  atom: true,
  defining: true,
  isolating: true,
  selectable: true,
  addAttributes() {
    return {
      id: { default: null, rendered: false },
      text: { default: "", rendered: false },
      label: { default: "", rendered: false },
      locatorPath: { default: null, rendered: false },
      kind: { default: null, rendered: false },
    };
  },
  parseHTML() {
    return [{
      tag: 'blockquote[data-selection-reference]',
      getAttrs: (element) => {
        const wire = element.getAttribute("data-selection-reference");
        const parsed = wire ? parseSelectionReference(wire) : null;
        return parsed ? parsed.reference : false;
      },
    }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const kind = node.attrs.kind === "source_code" ? "source_code" as const : undefined;
    const reference: SelectionReference = {
      ...(node.attrs.id ? { id: String(node.attrs.id) } : {}),
      text: String(node.attrs.text ?? ""), label: String(node.attrs.label ?? ""),
      ...(node.attrs.locatorPath ? { locatorPath: String(node.attrs.locatorPath) } : {}),
      ...(kind ? { kind } : {}),
    };
    const bodyNode = kind === "source_code"
      ? ["pre", { class: "mt-1 overflow-x-auto rounded bg-muted/60 px-2.5 py-2 font-mono text-caption leading-relaxed" }, ["code", reference.text]]
      : ["div", reference.text];
    return ["blockquote", mergeAttributes(HTMLAttributes, {
      "data-selection-reference": serializeSelectionReference(reference),
      contenteditable: "false",
      class: "whitespace-pre-wrap break-words",
    }), ["p", reference.label], bodyNode];
  },
  markdownTokenizer: {
    name: "selectionReference",
    level: "block",
    start: (source) => source.indexOf(SELECTION_REFERENCE_PREFIX),
    tokenize: (source) => {
      const parsed = parseSelectionReference(source);
      return parsed ? { type: "selectionReference", raw: parsed.raw, attributes: parsed.reference } : undefined;
    },
  },
  parseMarkdown: (token, helpers) => helpers.createNode("selectionReference", token.attributes),
  renderMarkdown: (node) => serializeSelectionReference({
    ...(node.attrs?.id ? { id: String(node.attrs.id) } : {}),
    text: String(node.attrs?.text ?? ""), label: String(node.attrs?.label ?? ""),
    ...(node.attrs?.locatorPath ? { locatorPath: String(node.attrs.locatorPath) } : {}),
    ...(node.attrs?.kind === "source_code" ? { kind: "source_code" as const } : {}),
  }),
});
