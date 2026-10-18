import type { LoadedPage } from "../browser.js";
import type { DesignPage, DesignSidebar } from "./types.js";

interface RecordValue { [key: string]: unknown }
function record(value: unknown): RecordValue | undefined { return value && typeof value === "object" ? value as RecordValue : undefined; }
function text(value: unknown): string | undefined { return typeof value === "string" && value.trim() ? value.trim() : undefined; }

function route(rawUrl: string): { appId: string; name?: string } {
  const url = new URL(rawUrl);
  const match = url.pathname.match(/\/app\/([^/]+)\/design/);
  return { appId: match?.[1] || "mockplus-app", name: text(url.searchParams.get("name")) };
}

function arrayCandidate(value: unknown): unknown[] | undefined {
  const root = record(value);
  if (!root) return undefined;
  for (const key of ["pages", "screens", "artboards", "boards", "items"]) if (Array.isArray(root[key])) return root[key] as unknown[];
  if (record(root.data)) return arrayCandidate(root.data);
  if (record(root.result)) return arrayCandidate(root.result);
  return undefined;
}

function decodeHtmlText(value: string): string {
  return value.replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim()
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

function domPages(html: string, sourceUrl: string, appId: string): DesignPage[] {
  const pages: DesignPage[] = [];
  const seen = new Set<string>();
  const nodePattern = /<div[^>]*id=["']interaction_target_node_([^"']+)["'][^>]*>([\s\S]{0,2000}?)<\/div>/gi;
  for (const match of html.matchAll(nodePattern)) {
    const id = text(match[1]);
    const nameMatch = match[2].match(/class=["'][^"']*node-name[^"']*["'][^>]*>([\s\S]*)$/i);
    const name = nameMatch ? decodeHtmlText(nameMatch[1]) : "";
    if (!id || !name || seen.has(id)) continue;
    seen.add(id);
    const pageUrl = new URL(sourceUrl);
    pageUrl.searchParams.set("page_id", id);
    pages.push({ provider: "mockplus", projectId: appId, id, name, pageUrl: pageUrl.toString(), groupPath: [], selected: false });
  }
  return pages;
}

export function extractMockplusSidebar(input: { page: LoadedPage; includeThumbnails?: boolean; includeEmptyGroups?: boolean }): DesignSidebar {
  const sourceUrl = input.page.url;
  const routeInfo = route(sourceUrl);
  const pages: DesignPage[] = [];
  for (const response of input.page.apiResponses || []) {
    const items = arrayCandidate(response.json);
    if (!items) continue;
    for (const item of items) {
      const value = record(item);
      const id = text(value?.id) || text(value?.pageId) || text(value?.screenId);
      if (!id) continue;
      const name = text(value?.name) || text(value?.title) || id;
      const pageUrl = text(value?.url) || `${sourceUrl}${sourceUrl.includes("?") ? "&" : "?"}page_id=${encodeURIComponent(id)}`;
      const thumbnailUrl = text(value?.thumbnailUrl) || text(value?.thumbnail) || text(value?.imageUrl) || text(value?.cover);
      pages.push({ provider: "mockplus", projectId: routeInfo.appId, id, name, pageUrl, ...(input.includeThumbnails === false || !thumbnailUrl ? {} : { thumbnailUrl }), groupPath: [], selected: false });
    }
    if (pages.length) break;
  }
  if (!pages.length) pages.push(...domPages(input.page.html || "", sourceUrl, routeInfo.appId));
  if (!pages.length) pages.push({ provider: "mockplus", projectId: routeInfo.appId, id: routeInfo.appId, name: routeInfo.name || routeInfo.appId, pageUrl: sourceUrl, groupPath: [], selected: false });
  const structuredPages = pages.length > 1 || pages[0].id !== routeInfo.appId;
  return {
    provider: "mockplus",
    sourceUrl,
    project: { provider: "mockplus", id: routeInfo.appId, ...(routeInfo.name ? { name: routeInfo.name } : {}), sourceUrl },
    activePageId: null,
    groups: [],
    pages,
    warnings: structuredPages ? [] : ["Mockplus 结构化页面接口未返回，当前返回应用入口并保留截图和资源能力。"],
  };
}
