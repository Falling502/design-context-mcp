import type { LoadedPage } from "../browser.js";
import type { DesignPage, DesignSidebar } from "./types.js";

interface RecordValue { [key: string]: unknown }
function record(value: unknown): RecordValue | undefined { return value && typeof value === "object" ? value as RecordValue : undefined; }
function text(value: unknown): string | undefined { return typeof value === "string" && value.trim() ? value.trim() : undefined; }
function number(value: unknown): number | undefined { return typeof value === "number" && Number.isFinite(value) ? value : undefined; }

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
  if (record(root.payload)) return arrayCandidate(root.payload);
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
  let projectName = routeInfo.name;
  for (const response of input.page.apiResponses || []) {
    if (response.status < 200 || response.status >= 300) continue;
    const path = new URL(response.url).pathname;
    const root = record(response.json);
    const payload = record(root?.payload);
    if (path === `/api/v1/app/info/${routeInfo.appId}`) projectName = text(payload?.name) || projectName;
  }
  for (const response of input.page.apiResponses || []) {
    if (response.status < 200 || response.status >= 300) continue;
    if (new URL(response.url).pathname.startsWith("/api/v1/") && new URL(response.url).pathname !== `/api/v1/app/module/${routeInfo.appId}/design`) continue;
    const items = arrayCandidate(response.json);
    if (!items) continue;
    for (const item of items) {
      const value = record(item);
      const id = text(value?._id) || text(value?.id) || text(value?.pageId) || text(value?.screenId);
      if (!id) continue;
      const name = text(value?.name) || text(value?.title) || id;
      const pageRoute = new URL(sourceUrl);
      pageRoute.searchParams.set("page_id", id);
      const pageUrl = text(value?.url) || pageRoute.toString();
      const thumbnailUrl = text(value?.thumbURL) || text(value?.imageURL) || text(value?.thumbnailUrl) || text(value?.thumbnail) || text(value?.imageUrl) || text(value?.cover);
      const size = record(value?.size);
      pages.push({ provider: "mockplus", projectId: routeInfo.appId, id, name, pageUrl, ...(input.includeThumbnails === false || !thumbnailUrl ? {} : { thumbnailUrl }), ...(number(size?.width) === undefined ? {} : { width: number(size?.width) }), ...(number(size?.height) === undefined ? {} : { height: number(size?.height) }), groupPath: [], selected: new URL(sourceUrl).searchParams.get("page_id") === id });
    }
    if (pages.length) break;
  }
  if (!pages.length) pages.push(...domPages(input.page.html || "", sourceUrl, routeInfo.appId));
  const warnings = pages.length ? [] : ["Mockplus 页面树未返回，无法确认页面节点；不使用应用入口或截图替代。"];
  const missingThumbnails = pages.filter((page) => !page.thumbnailUrl).length;
  if (input.includeThumbnails !== false && missingThumbnails) warnings.push(`Mockplus 未返回 ${missingThumbnails} 个页面的真实缩略图，这些页面暂不能建立缩略图流程。`);
  return {
    provider: "mockplus",
    sourceUrl,
    project: { provider: "mockplus", id: routeInfo.appId, ...(projectName ? { name: projectName } : {}), sourceUrl },
    activePageId: new URL(sourceUrl).searchParams.get("page_id"),
    groups: [],
    pages,
    warnings,
  };
}
