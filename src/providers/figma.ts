import type { LoadedPage } from "../browser.js";
import type { DesignPage, DesignSidebar } from "./types.js";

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

function sameNodeId(left: string | undefined, right: string | undefined): boolean {
  return Boolean(left && right && left.replace(/[:-]/g, "") === right.replace(/[:-]/g, ""));
}

function route(rawUrl: string): { fileKey: string; nodeId?: string; name?: string } {
  const url = new URL(rawUrl);
  const match = url.pathname.match(/\/design\/([^/]+)(?:\/([^/]+))?/);
  if (!match) return { fileKey: url.pathname.split("/").filter(Boolean).at(-1) || "figma-file" };
  const decodeName = (value: string): string => {
    try { return decodeURIComponent(decodeURIComponent(value)); } catch { return decodeURIComponent(value); }
  };
  return { fileKey: decodeURIComponent(match[1]), name: match[2] ? decodeName(match[2]) : undefined, nodeId: url.searchParams.get("node-id") || undefined };
}

function findDocument(value: unknown): RecordValue | undefined {
  const root = record(value);
  if (!root) return undefined;
  if (record(root.document)) return root.document as RecordValue;
  if (record(root.data) && record((root.data as RecordValue).document)) return (root.data as RecordValue).document as RecordValue;
  if (record(root.file) && record((root.file as RecordValue).document)) return (root.file as RecordValue).document as RecordValue;
  return undefined;
}

function findFileMeta(value: unknown): RecordValue | undefined {
  const root = record(value);
  const meta = root && record(root.meta);
  return meta;
}

function pageFromNode(node: RecordValue, sourceUrl: string, fileKey: string, selectedId?: string): DesignPage | undefined {
  const id = text(node.id);
  if (!id) return undefined;
  const name = text(node.name) || id;
  const url = new URL(sourceUrl);
  url.searchParams.set("node-id", id.replace(/:/g, "-"));
  const bounds = record(node.absoluteBoundingBox) || record(node.size);
  const thumbnailUrl = text(node.thumbnailUrl) || text(node.thumbnail) || text(node.imageUrl) || text(node.url);
  return {
    provider: "figma",
    projectId: fileKey,
    id,
    name,
    pageUrl: url.toString(),
    ...(thumbnailUrl ? { thumbnailUrl } : {}),
    ...(bounds && number(bounds.width) !== undefined ? { width: number(bounds.width) } : {}),
    ...(bounds && number(bounds.height) !== undefined ? { height: number(bounds.height) } : {}),
    groupPath: [],
    selected: sameNodeId(id, selectedId),
  };
}

export function extractFigmaSidebar(input: { page: LoadedPage; includeThumbnails?: boolean; includeEmptyGroups?: boolean }): DesignSidebar {
  const sourceUrl = input.page.url;
  const routeInfo = route(sourceUrl);
  const pages: DesignPage[] = [];
  let documentFound = false;
  let fileName: string | undefined;
  let fileThumbnailUrl: string | undefined;
  for (const response of input.page.apiResponses || []) {
    const meta = findFileMeta(response.json);
    fileName ||= text(meta?.name);
    fileThumbnailUrl ||= text(meta?.thumbnail_url) || text(meta?.thumbnailUrl);
    const document = findDocument(response.json);
    if (!document) continue;
    documentFound = true;
    const children = Array.isArray(document.children) ? document.children : [];
    for (const child of children) {
      const page = pageFromNode(record(child) || {}, sourceUrl, routeInfo.fileKey, routeInfo.nodeId);
      if (page) pages.push(page);
    }
    if (pages.length) break;
  }
  if (!pages.length) {
    const fallbackId = routeInfo.nodeId || routeInfo.fileKey;
    const fallbackUrl = new URL(sourceUrl);
    if (routeInfo.nodeId) fallbackUrl.searchParams.set("node-id", routeInfo.nodeId);
    pages.push({ provider: "figma", projectId: routeInfo.fileKey, id: fallbackId, name: fileName || routeInfo.name || routeInfo.fileKey, pageUrl: fallbackUrl.toString(), ...(fileThumbnailUrl ? { thumbnailUrl: fileThumbnailUrl } : {}), groupPath: [], selected: Boolean(routeInfo.nodeId), });
  }
  const warnings = documentFound ? [] : ["Figma 结构化文件接口未返回，当前返回 URL 节点并保留截图能力。"];
  return {
    provider: "figma",
    sourceUrl,
    project: { provider: "figma", id: routeInfo.fileKey, ...(fileName || routeInfo.name ? { name: fileName || routeInfo.name } : {}), ...(fileThumbnailUrl ? { thumbnailUrl: fileThumbnailUrl } : {}), sourceUrl },
    activePageId: routeInfo.nodeId || null,
    groups: [],
    pages: input.includeThumbnails === false ? pages.map(({ thumbnailUrl: _thumbnailUrl, ...page }) => page) : pages,
    warnings,
  };
}
