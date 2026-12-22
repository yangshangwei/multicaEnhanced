import type { KnowledgeFolder } from "@multica/core/types";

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
