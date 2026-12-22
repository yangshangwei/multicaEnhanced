import type { KnowledgeDocument, KnowledgeFolder } from "@multica/core/types";

export const MAX_KNOWLEDGE_FOLDER_DEPTH = 5;

export interface KnowledgeFolderTreeNode {
  folder: KnowledgeFolder;
  depth: number;
  children: KnowledgeFolderTreeNode[];
}

export interface FlattenedFolderOption {
  id: string;
  name: string;
  depth: number;
  label: string;
}

export interface FilteredKnowledgeSubtree {
  /** Documents visible under each folder id in the subtree (filtered when query is non-empty). */
  docsByFolder: Map<string, KnowledgeDocument[]>;
  /** Total document count across each folder's entire subtree (unfiltered when query is empty, filtered otherwise). */
  subtreeDocCounts: Map<string, number>;
  /** Folder ids that should remain visible (all subtree folders when query is empty; matching folders and their ancestors when searching). */
  visibleFolderIds: Set<string>;
  /** Total matched documents in the subtree. */
  matchedDocCount: number;
  /** Total documents in the subtree regardless of query. */
  totalDocCount: number;
  /** Number of descendant folders inside the root knowledge base (excluding the root itself). */
  subfolderCount: number;
}

/**
 * Builds a deterministic nested folder tree from a flat folder list.
 * Orphaned or cyclic entries are safely promoted to root so corrupt data
 * can never hang or drop folders from the rail.
 */
export function buildKnowledgeFolderTree(
  folders: readonly KnowledgeFolder[],
): KnowledgeFolderTreeNode[] {
  const byId = new Map<string, KnowledgeFolder>();
  for (const folder of folders) {
    byId.set(folder.id, folder);
  }

  const childrenMap = new Map<string | null, KnowledgeFolder[]>();
  const sortFolders = (a: KnowledgeFolder, b: KnowledgeFolder) =>
    a.position - b.position || a.name.localeCompare(b.name);

  for (const folder of folders) {
    const parentId =
      folder.parent_id && byId.has(folder.parent_id) && folder.parent_id !== folder.id
        ? folder.parent_id
        : null;
    const bucket = childrenMap.get(parentId) ?? [];
    bucket.push(folder);
    childrenMap.set(parentId, bucket);
  }
  for (const bucket of childrenMap.values()) {
    bucket.sort(sortFolders);
  }

  const visited = new Set<string>();
  const buildNodes = (
    parentId: string | null,
    depth: number,
  ): KnowledgeFolderTreeNode[] => {
    const list = childrenMap.get(parentId) ?? [];
    const nodes: KnowledgeFolderTreeNode[] = [];
    for (const folder of list) {
      if (visited.has(folder.id)) continue;
      visited.add(folder.id);
      nodes.push({
        folder,
        depth,
        children:
          depth < MAX_KNOWLEDGE_FOLDER_DEPTH
            ? buildNodes(folder.id, depth + 1)
            : [],
      });
    }
    return nodes;
  };

  const roots = buildNodes(null, 1);

  // Any remaining folders belonged to a cycle — surface them at root.
  for (const folder of [...folders].sort(sortFolders)) {
    if (visited.has(folder.id)) continue;
    visited.add(folder.id);
    roots.push({ folder, depth: 1, children: [] });
  }

  return roots;
}

export function flattenKnowledgeFolderOptions(
  nodes: readonly KnowledgeFolderTreeNode[],
): FlattenedFolderOption[] {
  const result: FlattenedFolderOption[] = [];
  const walk = (list: readonly KnowledgeFolderTreeNode[], ancestors: string[]) => {
    for (const node of list) {
      const pathParts = [...ancestors, node.folder.name];
      result.push({
        id: node.folder.id,
        name: node.folder.name,
        depth: node.depth,
        label: pathParts.join(" / "),
      });
      walk(node.children, pathParts);
    }
  };
  walk(nodes, []);
  return result;
}

export function findKnowledgeFolderNode(
  nodes: readonly KnowledgeFolderTreeNode[],
  folderId: string,
): KnowledgeFolderTreeNode | null {
  for (const node of nodes) {
    if (node.folder.id === folderId) return node;
    const found = findKnowledgeFolderNode(node.children, folderId);
    if (found) return found;
  }
  return null;
}

export function getKnowledgeFolderBreadcrumbs(
  nodes: readonly KnowledgeFolderTreeNode[],
  folderId: string,
): KnowledgeFolderTreeNode[] {
  const walk = (
    list: readonly KnowledgeFolderTreeNode[],
    trail: KnowledgeFolderTreeNode[],
  ): KnowledgeFolderTreeNode[] | null => {
    for (const node of list) {
      const next = [...trail, node];
      if (node.folder.id === folderId) return next;
      const found = walk(node.children, next);
      if (found) return found;
    }
    return null;
  };
  return walk(nodes, []) ?? [];
}

/**
 * Collects the root folder id and every descendant folder id in its subtree.
 */
export function collectSubtreeFolderIds(
  root: KnowledgeFolderTreeNode,
): Set<string> {
  const ids = new Set<string>();
  const walk = (node: KnowledgeFolderTreeNode) => {
    ids.add(node.folder.id);
    for (const child of node.children) {
      walk(child);
    }
  };
  walk(root);
  return ids;
}

/**
 * Matches a knowledge document against a free-text search query across title,
 * summary, content, and tags.
 */
export function matchesKnowledgeQuery(
  doc: Pick<KnowledgeDocument, "title" | "summary" | "content" | "tags">,
  rawQuery: string,
): boolean {
  const query = rawQuery.trim().toLowerCase();
  if (!query) return true;
  if (doc.title.toLowerCase().includes(query)) return true;
  if (doc.summary.toLowerCase().includes(query)) return true;
  if (doc.content.toLowerCase().includes(query)) return true;
  return doc.tags.some((tag) => tag.toLowerCase().includes(query));
}

/**
 * Indexes and optionally filters all folders and documents belonging to a
 * knowledge base subtree for the split directory-tree workspace.
 * When the list uses lightweight catalog items (`include_content=false`),
 * callers may pass `extraMatchedDocIds` from a server-side search so body-only
 * matches still surface in the tree.
 */
export function filterKnowledgeSubtree(
  root: KnowledgeFolderTreeNode,
  allDocs: readonly KnowledgeDocument[],
  rawQuery: string,
  extraMatchedDocIds?: ReadonlySet<string>,
): FilteredKnowledgeSubtree {
  const query = rawQuery.trim().toLowerCase();
  const subtreeIds = collectSubtreeFolderIds(root);
  const docsByFolder = new Map<string, KnowledgeDocument[]>();
  const subtreeDocCounts = new Map<string, number>();
  const visibleFolderIds = new Set<string>();

  let totalDocCount = 0;
  let matchedDocCount = 0;

  for (const doc of allDocs) {
    if (!doc.folder_id || !subtreeIds.has(doc.folder_id)) continue;
    totalDocCount += 1;
    if (
      !query ||
      matchesKnowledgeQuery(doc, query) ||
      Boolean(extraMatchedDocIds?.has(doc.id))
    ) {
      matchedDocCount += 1;
      const list = docsByFolder.get(doc.folder_id) ?? [];
      list.push(doc);
      docsByFolder.set(doc.folder_id, list);
    }
  }

  const walk = (node: KnowledgeFolderTreeNode): { count: number; visible: boolean } => {
    const directDocs = docsByFolder.get(node.folder.id) ?? [];
    let count = directDocs.length;
    let hasVisibleChild = false;

    for (const child of node.children) {
      const childResult = walk(child);
      count += childResult.count;
      if (childResult.visible) {
        hasVisibleChild = true;
      }
    }

    subtreeDocCounts.set(node.folder.id, count);

    const folderNameMatches =
      !query || node.folder.name.toLowerCase().includes(query);
    const visible =
      !query || folderNameMatches || directDocs.length > 0 || hasVisibleChild;
    if (visible) {
      visibleFolderIds.add(node.folder.id);
    }
    return { count, visible };
  };

  walk(root);

  return {
    docsByFolder,
    subtreeDocCounts,
    visibleFolderIds,
    matchedDocCount,
    totalDocCount,
    subfolderCount: Math.max(0, subtreeIds.size - 1),
  };
}
