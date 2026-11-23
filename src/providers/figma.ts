import type { LoadedPage } from "../browser.js";
import type { DesignGroup, DesignPage, DesignSidebar } from "./types.js";

interface RecordValue { [key: string]: unknown }

function record(value: unknown): RecordValue | undefined {
  return value && typeof value === "object" ? value as RecordValue : undefined;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function number(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function figmaRoute(rawUrl: string): { fileKey: string; nodeId?: string; name?: string } {
  const url = new URL(rawUrl);
  const match = url.pathname.match(/\/(?:design|file)\/([^/]+)(?:\/([^/]+))?/);
  if (!match) return { fileKey: "" };
  const decodeName = (value: string): string => {
    try { return decodeURIComponent(decodeURIComponent(value)); } catch { return value; }
  };
  return { fileKey: decodeURIComponent(match[1]), name: match[2] ? decodeName(match[2]) : undefined, nodeId: url.searchParams.get("node-id")?.replace(/-/g, ":") || undefined };
}

function findDocument(value: unknown): RecordValue | undefined {
  const root = record(value);
  if (!root) return undefined;
  return record(root.document) || record(record(root.data)?.document) || record(record(root.file)?.document);
}

export function findFigmaNode(value: unknown, id: string): RecordValue | undefined {
  const node = record(value);
  if (!node) return undefined;
  if (node.id === id) return node;
  for (const child of Array.isArray(node.children) ? node.children : []) {
    const found = findFigmaNode(child, id);
    if (found) return found;
  }
  return undefined;
}

function pageFromNode(node: RecordValue, sourceUrl: string, fileKey: string, selectedId?: string): DesignPage | undefined {
  const id = text(node.id);
  if (!id) return undefined;
  const url = new URL(sourceUrl);
  url.searchParams.set("node-id", id.replace(/:/g, "-"));
  const bounds = record(node.absoluteBoundingBox) || record(node.size);
  const thumbnailUrl = text(node.thumbnailUrl) || text(node.thumbnail) || text(node.imageUrl);
  return {
    provider: "figma", projectId: fileKey, id, name: text(node.name) || id,
    pageUrl: url.toString(),
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
    ...(bounds && number(bounds.width) !== undefined ? { width: number(bounds.width) } : {}),
    ...(bounds && number(bounds.height) !== undefined ? { height: number(bounds.height) } : {}),
    groupPath: [], selected: id === selectedId,
    ...(typeof node.visible === "boolean" ? { visible: node.visible } : {}),
  };
}

export function extractFigmaSidebar(input: { page: LoadedPage; includeThumbnails?: boolean; includeEmptyGroups?: boolean }): DesignSidebar {
  const sourceUrl = input.page.url;
  const routeInfo = figmaRoute(sourceUrl);
  const pages = new Map<string, DesignPage>();
  const groups: DesignGroup[] = [];
  const images = new Map<string, string>();
  let documentFound = false;
  let fileName: string | undefined;
  let fileThumbnailUrl: string | undefined;
  const add = (node: RecordValue, groupPath: string[], group?: DesignGroup): void => {
    const page = pageFromNode(node, sourceUrl, routeInfo.fileKey, routeInfo.nodeId);
    if (!page) return;
    if (!pages.has(page.id)) pages.set(page.id, { ...page, groupPath });
    if (group && !group.pageIds.includes(page.id)) group.pageIds.push(page.id);
  };
  const walk = (node: RecordValue, path: string[], parent?: DesignGroup, allowPage = false): void => {
    const type = text(node.type);
    if (type === "CANVAS" || type === "SECTION" || type === "GROUP") {
      const group: DesignGroup = { id: text(node.id) || "", name: text(node.name) || "", parentId: parent?.id || null, pageIds: [], children: [] };
      (parent ? parent.children : groups).push(group);
      for (const child of Array.isArray(node.children) ? node.children : []) {
        // Frames inside a section/group are usually component collections or
        // nested implementation detail. They are not left-sidebar screens.
        walk(record(child) || {}, [...path, group.name], group, type === "CANVAS");
      }
    } else if (allowPage && ["FRAME", "COMPONENT", "INSTANCE", "COMPONENT_SET"].includes(type || "")) {
      // Only direct Canvas children are selectable pages. Explicit URL nodes
      // are added below even when they point at a nested node.
      add(node, path, parent);
    }
  };
  for (const response of input.page.apiResponses || []) {
    const root = record(response.json);
    const meta = record(root?.meta);
    const document = findDocument(response.json);
    fileName ||= text(root?.name) || text(meta?.name);
    fileThumbnailUrl ||= text(meta?.thumbnail_url) || text(meta?.thumbnailUrl);
    if (document && !documentFound) {
      documentFound = true;
      for (const child of Array.isArray(document.children) ? document.children : []) walk(record(child) || {}, [], undefined, true);
      const selected = routeInfo.nodeId ? findFigmaNode(document, routeInfo.nodeId) : undefined;
      if (selected && !["DOCUMENT", "CANVAS", "SECTION", "GROUP"].includes(String(selected.type))) add(selected, []);
    }
    // Only an exact per-node mapping may supply an export. File covers are never used.
    for (const [id, url] of Object.entries(record(root?.images) || {})) {
      if (text(url)) images.set(id, text(url)!);
    }
    const selected = record(record(record(root?.nodes)?.[routeInfo.nodeId || ""])?.document);
    if (selected && text(selected.id) === routeInfo.nodeId && !["DOCUMENT", "CANVAS", "SECTION", "GROUP"].includes(String(selected.type))) add(selected, []);
  }
  const resultPages = [...pages.values()].map((page) => {
    const thumbnailUrl = images.get(page.id) || page.thumbnailUrl;
    const { thumbnailUrl: _old, ...rest } = page;
    return { ...rest, ...(input.includeThumbnails !== false && thumbnailUrl ? { thumbnailUrl } : {}) };
  });
  const nonEmpty = (items: DesignGroup[]): DesignGroup[] => items.map((group) => ({ ...group, children: nonEmpty(group.children) })).filter((group) => input.includeEmptyGroups !== false || group.pageIds.length || group.children.length);
  const warnings = documentFound ? [] : ["Figma 结构化文件接口未返回，无法确认左侧页面和节点缩略图；不使用文件封面或截图替代。"];
  if (input.includeThumbnails !== false && resultPages.some((page) => !page.thumbnailUrl)) warnings.push("部分 Figma 节点没有可用的自身导出图片；这些节点不能建立缩略图流程。");
  return {
    provider: "figma", sourceUrl,
    project: { provider: "figma", id: routeInfo.fileKey, ...(fileName || routeInfo.name ? { name: fileName || routeInfo.name } : {}), ...(fileThumbnailUrl ? { thumbnailUrl: fileThumbnailUrl } : {}), sourceUrl },
    activePageId: routeInfo.nodeId || null,
    groups: nonEmpty(groups), pages: resultPages, warnings,
  };
}
