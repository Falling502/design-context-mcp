import { existsSync, readFileSync, mkdirSync, writeFileSync, renameSync } from "node:fs";
import { join, dirname } from "node:path";
import { randomUUID } from "node:crypto";
import type { APIRequestContext } from "playwright";
import type { AppConfig } from "../config.js";
import type { LoadedPage, BrowserPageOptions } from "../browser.js";
import type { ApiJsonResponse } from "../types.js";
import { McpError } from "../errors.js";
import { extractFigmaSidebar, figmaRoute, findFigmaNode } from "./figma.js";

const API_ORIGIN = "https://api.figma.com";
const CACHE_MS = 5 * 60_000;
const DEFAULT_RETRY_AFTER_MS = 60_000;

function retryAfterMilliseconds(value: string | undefined, now = Date.now()): number {
  if (!value) return DEFAULT_RETRY_AFTER_MS;
  if (/^\d+$/.test(value)) return Number(value) * 1_000;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - now) : DEFAULT_RETRY_AFTER_MS;
}

function nodeAtDepth(value: unknown, id: string, depth: number): boolean {
  if (!value || typeof value !== "object") return false;
  const node = value as { id?: string; children?: unknown[] };
  if (depth === 0) return node.id === id;
  return Array.isArray(node.children) && node.children.some((child) => nodeAtDepth(child, id, depth - 1));
}

export function createFigmaApiClient(config: AppConfig, getContext: () => Promise<APIRequestContext>) {
  const cache = new Map<string, { expires: number; value: Promise<ApiJsonResponse> }>();
  const nodeExports = new Map<string, { expires: number; response: ApiJsonResponse }>();
  let rateLimit: { until: number; error: McpError } | undefined;
  const cooldownFile = join(config.projectRoot, ".auth/figma-api-cooldown.json");
  const readCooldown = (): number => {
    try { return Date.parse(JSON.parse(readFileSync(cooldownFile, "utf8")).until) || 0; } catch { return 0; }
  };
  const available = (): boolean => Boolean(config.figmaAccessToken || (config.figmaAccessTokenFile && existsSync(config.figmaAccessTokenFile)));
  const token = (): string => {
    try {
      const value = config.figmaAccessToken?.trim() || (config.figmaAccessTokenFile ? readFileSync(config.figmaAccessTokenFile, "utf8").trim() : "");
      if (value) return value;
    } catch { /* Never include file contents or request headers in an error. */ }
    throw new McpError("AUTH_REQUIRED", "Figma API 令牌文件不可读或为空。", "在本机设置 FIGMA_ACCESS_TOKEN_FILE 或 FIGMA_ACCESS_TOKEN，需要文件读取权限。");
  };
  const get = async (path: string): Promise<ApiJsonResponse> => {
    const cached = cache.get(path);
    if (cached && cached.expires > Date.now()) return cached.value;
    if (rateLimit && rateLimit.until > Date.now()) throw rateLimit.error;
    const persistedUntil = readCooldown();
    if (persistedUntil > Date.now()) throw new McpError("PROVIDER_UNAVAILABLE", "Figma 官方 API 仍处于服务端冷却期。", `请在 ${new Date(persistedUntil).toISOString()} 后重试；不会提前重复请求。`);
    const url = new URL(path, API_ORIGIN);
    if (url.origin !== API_ORIGIN || !url.pathname.startsWith("/v1/")) throw new McpError("INVALID_URL", "Figma API 地址无效。", "使用官方文件链接。");
    const value = (async (): Promise<ApiJsonResponse> => {
      const credential = token();
      let response;
      try {
        response = await (await getContext()).get(url.toString(), {
          headers: { "X-Figma-Token": credential }, timeout: url.pathname.startsWith("/v1/images/") ? Math.max(config.timeoutMs, 90_000) : config.timeoutMs,
          // A redirect must never forward this credential to a CDN or other host.
          maxRedirects: 0,
        });
      } catch {
        throw new McpError("PROVIDER_UNAVAILABLE", "Figma 官方 API 请求失败。", "检查网络后重试；认证信息已从错误中省略。", url.pathname);
      }
      try {
        const status = response.status();
        if (status === 401 || status === 403) throw new McpError("AUTH_REQUIRED", `Figma API 返回 HTTP ${status}。`, "检查本机令牌是否有效，并授予 file_content:read 权限和该文件的访问权限。");
        if (status === 429) {
          const retry = response.headers()["retry-after"];
          const seconds = retry && /^\d+$/.test(retry) ? Number(retry) : undefined;
          const error = new McpError("PROVIDER_UNAVAILABLE", "Figma API 请求达到速率限制。", `稍后重试。Retry-After: ${retry || "未提供"}${seconds ? ` 秒（约 ${(seconds / 3600).toFixed(1)} 小时）` : ""}；成功响应缓存 5 分钟。`, url.pathname);
          rateLimit = { until: Date.now() + retryAfterMilliseconds(retry), error };
          try {
            mkdirSync(dirname(cooldownFile), { recursive: true });
            const temporary = `${cooldownFile}.${randomUUID()}.tmp`;
            writeFileSync(temporary, JSON.stringify({ observedAt: new Date().toISOString(), retryAfter: retry, until: new Date(Math.max(readCooldown(), rateLimit.until)).toISOString() }), { flag: "wx" });
            renameSync(temporary, cooldownFile);
          } catch { /* The in-process cooldown still applies if local storage is unavailable. */ }
          throw error;
        }
        if (status === 404) throw new McpError("PAGE_NOT_FOUND", "Figma 文件或节点不存在，或当前账号不可访问。", "检查文件链接与账号权限。");
        if (status < 200 || status >= 300) throw new McpError("PROVIDER_UNAVAILABLE", `Figma API 返回 HTTP ${status}。`, "检查平台状态与账号权限后重试。");
        let json: unknown;
        try { json = await response.json(); } catch { throw new McpError("PROVIDER_UNAVAILABLE", "Figma API 未返回有效 JSON。", "稍后重试。"); }
        if (!json || typeof json !== "object" || (json as { err?: unknown }).err) throw new McpError("PROVIDER_UNAVAILABLE", "Figma API 未返回有效文件或图片数据。", "确认文件、节点和导出权限后重试。");
        return { url: url.toString(), status, contentType: "application/json", json };
      } finally { await response.dispose(); }
    })();
    cache.set(path, { expires: Date.now() + CACHE_MS, value });
    try { return await value; } catch (error) { cache.delete(path); throw error; }
  };

  const openPage = async (url: string, viewport = config.viewport, options: BrowserPageOptions["figma"] = {}): Promise<LoadedPage> => {
    const { fileKey, nodeId } = figmaRoute(url);
    if (!fileKey || !/^[a-zA-Z0-9_-]+$/.test(fileKey) || (nodeId && !/^\d+:\d+$/.test(nodeId))) throw new McpError("INVALID_URL", "Figma 文件链接或 node-id 格式无效。", "请使用 /design/<file-key> 或 /file/<file-key> 链接。");
    // Two levels contain the document's Canvas nodes and their direct
    // artboards. Nested components are intentionally fetched only when the
    // URL explicitly selects one, which keeps the common sidebar request
    // small and prevents internal layers becoming pages.
    const apiResponses = [await get(`/v1/files/${encodeURIComponent(fileKey)}?depth=2`)];
    const file = apiResponses[0].json as { name?: string; document?: unknown };
    if (!file.document) throw new McpError("SIDEBAR_UNAVAILABLE", "Figma API 未返回文件结构。", "检查文件读取权限后重试。");
    let selectedNode = nodeId ? findFigmaNode(file.document, nodeId) : undefined;
    if (nodeId && (!selectedNode || (options.nodeContent !== false && (!Array.isArray(selectedNode.children) || selectedNode.type === "CANVAS" || nodeAtDepth(file.document, nodeId, 2))))) {
      // A shallow file response is enough to build the sidebar, but it does
      // not contain the selected artboard's text, fills, typography or child
      // layout. At the depth=2 boundary Figma can return children: [] even
      // when the frame has descendants. Fetch that exact node without a depth
      // limit; only that response can establish whether it is really empty.
      const selected = await get(`/v1/files/${encodeURIComponent(fileKey)}/nodes?ids=${encodeURIComponent(nodeId)}`);
      const nodes = (selected.json as { nodes?: Record<string, { document?: { id?: string } } | null> }).nodes;
      if (nodes?.[nodeId]?.document?.id !== nodeId) throw new McpError("PAGE_NOT_FOUND", "链接指定的 Figma 节点没有返回。", "确认节点仍存在；不会用其他节点替代。");
      apiResponses.push(selected);
      selectedNode = nodes[nodeId]!.document;
    }
    const page: LoadedPage = {
      url, title: file.name || fileKey, html: "", text: "", links: [], viewport,
      performanceUrls: [], responses: [], apiResponses,
      listElements: async () => { throw new McpError("ELEMENT_UNAVAILABLE", "元素标注检查仅支持蓝湖 Web/px 面板。", "请在蓝湖页面调用元素标注工具。"); },
      inspectElement: async () => { throw new McpError("ELEMENT_UNAVAILABLE", "元素标注检查仅支持蓝湖 Web/px 面板。", "请在蓝湖页面调用元素标注工具。"); },
      inspectElements: async () => { throw new McpError("ELEMENT_UNAVAILABLE", "元素标注检查仅支持蓝湖 Web/px 面板。", "请在蓝湖页面调用元素标注工具。"); },
      screenshot: async () => { throw new McpError("PROVIDER_UNAVAILABLE", "Figma 官方 API 模式不提供浏览器截图。", "使用 design_list_pages 的节点导出图片和 design_download_asset；不会把导出图片伪称为截图。"); },
      close: async () => undefined,
    };
    const sidebar = extractFigmaSidebar({ page, includeThumbnails: false });
    const mode = options.images || "all";
    // Directory discovery does not export images. Reading/exporting a chosen
    // node asks only for that node's own PNG, never the entire Canvas.
    const ids = mode === "none" ? [] : mode === "selected"
      ? nodeId && selectedNode && selectedNode.type !== "CANVAS" && selectedNode.type !== "DOCUMENT" ? [nodeId] : []
      : sidebar.pages.map((item) => item.id).sort();
    const missingIds: string[] = [];
    for (const id of ids) {
      const cached = nodeExports.get(`${fileKey}:${id}`);
      if (cached && cached.expires > Date.now()) {
        if (!apiResponses.includes(cached.response)) apiResponses.push(cached.response);
      } else missingIds.push(id);
    }
    for (let offset = 0; offset < missingIds.length; offset += 50) {
      const batch = missingIds.slice(offset, offset + 50);
      const response = await get(`/v1/images/${encodeURIComponent(fileKey)}?ids=${encodeURIComponent(batch.join(","))}&format=png&scale=1`);
      apiResponses.push(response);
      for (const id of batch) nodeExports.set(`${fileKey}:${id}`, { expires: Date.now() + CACHE_MS, response });
    }
    const withImages = extractFigmaSidebar({ page });
    page.links = withImages.pages.map((item) => ({ href: item.pageUrl, text: item.name }));
    page.performanceUrls = withImages.pages.flatMap((item) => ids.includes(item.id) && item.thumbnailUrl ? [item.thumbnailUrl] : []);
    page.assetMimeTypes = Object.fromEntries(page.performanceUrls.map((assetUrl) => [assetUrl, "image/png"]));
    // Export URLs are API-discovered assets; no successful download is claimed here.
    // This is API data, not rendered editor text or synthetic HTML.
    page.text = JSON.stringify({ source: "figma-official-api", name: file.name, selectedNodeId: nodeId || null, pages: withImages.pages, selectedNode });
    const selectedImageUrl = nodeId ? apiResponses.flatMap((response) => {
      const value = (response.json as { images?: Record<string, unknown> }).images?.[nodeId];
      return typeof value === "string" && value ? [value] : [];
    }).at(-1) : undefined;
    if (mode === "selected" && ids.length && !selectedImageUrl) throw new McpError("THUMBNAIL_UNAVAILABLE", `Figma 节点 ${nodeId} 没有官方导出图片。`, selectedNode?.visible === false ? "该节点已隐藏，请在 Figma 恢复可见后重试；不会截图或替换图片。" : "确认节点可见且可导出后重试；不会截图或替换图片。");
    page.designContext = {
      source: "figma-official-api", selectedNodeId: nodeId || null, selectedNode: selectedNode ?? null,
      ...(nodeId && selectedImageUrl ? { selectedNodeImage: { nodeId, sourceUrl: selectedImageUrl } } : {}),
    };
    return page;
  };
  return { available, openPage, clear: () => { cache.clear(); nodeExports.clear(); rateLimit = undefined; } };
}
