import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { createBrowserManager, type BrowserManager, type BrowserPageOptions, type LoadedPage } from "./browser.js";
import { loadConfig, type AppConfig } from "./config.js";
import { downloadAsset } from "./downloads.js";
import { errorToJson, McpError } from "./errors.js";
import { extractAssets, extractJsonAssetUrls, filterAssets, partitionAssets } from "./assets.js";
import { readPageDom } from "./page-reader.js";
import { copyableFields } from "./element-inspector.js";
import { extractSidebar } from "./sidebar.js";
import { buildFlowContext } from "./flow-context.js";
import { readFlow, readFlowSnapshot, upsertFlowConnection, writeFlow, type FlowDocument } from "./flow-store.js";
import { assertTrustedPageUrl } from "./security.js";
import type { AssetKind, PageSummary, SidebarPage, SidebarSummary } from "./types.js";
import { assertProviderUrl, detectProvider, getProvider } from "./providers/registry.js";
import type { DesignPage, DesignProviderId, DesignSidebar } from "./providers/types.js";
import { figmaRoute } from "./providers/figma.js";
import { createFigmaBridgeClient } from "./figma-bridge-client.js";
import { deliverDesignContext } from "./design-context.js";
import { registerVisualTools } from "./visual-tools.js";
import { buildImplementationGuide } from "./implementation-guide.js";
import { flowThumbnailContent, verifyExtractedThumbnails, type ImageContent, type ThumbnailContentResult, type ThumbnailPage } from "./flow-images.js";

export interface ServerDependencies {
  manager?: BrowserManager;
  config?: AppConfig;
}

const pageUrlSchema = z.string().url().describe("Lanhu、Figma 或 Mockplus 页面 URL");
const assetKinds = z.enum(["image", "svg", "font", "background", "other"]);

function textContent(value: unknown): { type: "text"; text: string } {
  return { type: "text", text: JSON.stringify(value, null, 2) };
}

function escapeXml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

type FlowVisualEdge = { fromPageId: string; toPageId: string; label?: string; condition?: string };

function buildFlowCanvas(pages: ThumbnailPage[], edges: FlowVisualEdge[], thumbnails: ThumbnailContentResult): ImageContent | undefined {
  if (!pages.length) return undefined;
  const uniquePages = [...new Map(pages.map((page) => [page.id, page])).values()];
  const cardWidth = 220;
  const cardHeight = 160;
  const columnWidth = 270;
  const rowHeight = 205;
  const columns = Math.min(4, Math.max(1, uniquePages.length));
  const rows = Math.ceil(uniquePages.length / columns);
  const width = 48 + columns * columnWidth;
  const height = 48 + rows * rowHeight;
  const positions = new Map(uniquePages.map((page, index) => [page.id, {
    x: 24 + (index % columns) * columnWidth,
    y: 24 + Math.floor(index / columns) * rowHeight,
  }]));
  const nodeMarkup = uniquePages.map((page) => {
    const position = positions.get(page.id)!;
    const image = thumbnails.pageImages.get(page.id);
    if (!image) throw new McpError("THUMBNAIL_UNAVAILABLE", `页面 ${page.id} 缺少已下载的缩略图。`, "下载对应页面的真实缩略图后重试。");
    const imageMarkup = `<image href="data:${image.mimeType};base64,${image.data}" x="${position.x + 8}" y="${position.y + 8}" width="204" height="112" preserveAspectRatio="xMidYMid meet"/>`;
    return `<g><rect x="${position.x}" y="${position.y}" width="${cardWidth}" height="${cardHeight}" rx="10" fill="#ffffff" stroke="#d0d5dd"/><title>${escapeXml(page.name)}</title>${imageMarkup}<text x="${position.x + 10}" y="${position.y + 140}" font-family="sans-serif" font-size="14" fill="#101828">${escapeXml(page.name.slice(0, 28))}</text></g>`;
  }).join("");
  const edgeMarkup = edges.flatMap((edge) => {
    const from = positions.get(edge.fromPageId);
    const to = positions.get(edge.toPageId);
    if (!from || !to) return [];
    const startX = from.x + cardWidth;
    const startY = from.y + cardHeight / 2;
    const endX = to.x;
    const endY = to.y + cardHeight / 2;
    const controlOffset = Math.max(32, Math.abs(endX - startX) / 2);
    const label = [edge.label, edge.condition].filter(Boolean).join(" / ");
    const labelMarkup = label ? `<text x="${(startX + endX) / 2}" y="${(startY + endY) / 2 - 8}" text-anchor="middle" font-family="sans-serif" font-size="12" fill="#475467">${escapeXml(label.slice(0, 36))}</text>` : "";
    return [`<path d="M ${startX} ${startY} C ${startX + controlOffset} ${startY}, ${endX - controlOffset} ${endY}, ${endX} ${endY}" fill="none" stroke="#667085" stroke-width="2" marker-end="url(#arrow)"/>${labelMarkup}`];
  }).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><defs><marker id="arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto"><path d="M0,0 L8,4 L0,8 z" fill="#667085"/></marker></defs><rect width="100%" height="100%" fill="#f8f9fc"/>${edgeMarkup}${nodeMarkup}</svg>`;
  return { type: "image", data: Buffer.from(svg).toString("base64"), mimeType: "image/svg+xml" };
}

function flowVisualContent(payload: Record<string, unknown>, pages: ThumbnailPage[], edges: FlowVisualEdge[], thumbnails: ThumbnailContentResult): { content: Array<{ type: "text"; text: string } | ImageContent> } {
  const canvas = buildFlowCanvas(pages, edges, thumbnails);
  const canvasContentIndex = canvas ? thumbnails.content.length + 1 : undefined;
  return {
    content: [
      textContent({ ...payload, thumbnails: thumbnails.thumbnails, ...(canvas ? { canvas: { contentIndex: canvasContentIndex } } : {}) }),
      ...thumbnails.content,
      ...(canvas ? [canvas] : []),
    ],
  };
}

function errorContent(error: unknown): { content: [{ type: "text"; text: string }]; isError: true } {
  return { content: [textContent(errorToJson(error))], isError: true };
}

async function safely<T>(action: () => Promise<T>): Promise<T | ReturnType<typeof errorContent>> {
  try {
    return await action();
  } catch (error) {
    return errorContent(error);
  }
}

async function withPage<T>(
  manager: BrowserManager,
  url: string,
  action: (page: LoadedPage) => Promise<T>,
  options?: BrowserPageOptions,
): Promise<T> {
  const page = await manager.openPage(url, options);
  try {
    return await action(page);
  } finally {
    await page.close().catch(() => undefined);
  }
}

function readSummary(page: LoadedPage, includeAssets: boolean, includeNetworkResources = true, maxTextLength = 20_000): PageSummary {
  const assets = includeAssets
    ? extractAssets({
        html: page.html,
        assetMimeTypes: page.assetMimeTypes,
        assetMetadata: page.assetMetadata,
        performanceUrls: includeNetworkResources ? page.performanceUrls : [],
        responses: includeNetworkResources ? page.responses : [],
      })
    : [];
  return { ...readPageDom({
    url: page.url,
    title: page.title,
    text: page.text,
    links: page.links,
    viewport: page.viewport,
    assets,
    maxTextLength,
  }), ...partitionAssets(assets, Boolean(page.assetMetadata)) };
}

function pngDimensions(data: Buffer): { width: number; height: number } | null {
  if (data.length < 24 || data.readUInt32BE(0) !== 0x89504e47 || data.readUInt32BE(4) !== 0x0d0a1a0a) return null;
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20) };
}

function recognizedLinks(page: LoadedPage): Array<{ name: string; url: string; thumbnail?: string }> {
  const seen = new Set<string>();
  const links: Array<{ name: string; url: string; thumbnail?: string }> = [];
  for (const link of page.links) {
    try {
      const parsed = new URL(link.href, page.url);
      if (parsed.hostname !== new URL(page.url).hostname || seen.has(parsed.href)) continue;
      if (!/\/(?:item|project|page|screen|artboard)(?:[/?#]|$)/i.test(parsed.href)) continue;
      seen.add(parsed.href);
      links.push({ name: link.text || parsed.pathname.split("/").filter(Boolean).at(-1) || parsed.href, url: parsed.href });
    } catch {
      // Ignore malformed links extracted from a dynamic page.
    }
  }
  return links;
}

function projectIdFromUrl(rawUrl: string): string | undefined {
  const url = assertTrustedPageUrl(rawUrl);
  const query = new URLSearchParams(url.search);
  for (const [key, value] of new URLSearchParams(url.hash.split("?")[1] || "")) query.set(key, value);
  return query.get("pid") || query.get("project_id") || undefined;
}

function sidebarForPage(page: LoadedPage): SidebarSummary {
  const summary = extractSidebar({ pageUrl: page.url, responses: page.apiResponses || [] });
  const hasProjectResponse = (page.apiResponses || []).some((response) => response.status >= 200 && response.status < 300 && response.url.includes("/api/project/") && response.json && typeof response.json === "object");
  if (!hasProjectResponse || !summary.project.id || (!summary.pages.length && summary.warnings.includes("project images response missing"))) {
    throw new McpError("SIDEBAR_UNAVAILABLE", "蓝湖项目导航接口没有返回可解析数据。", "确认页面 URL、项目权限和登录态后重试，或先重新登录蓝湖。");
  }
  return summary;
}

function refreshFlow(flow: FlowDocument, sidebar: SidebarSummary, sourceUrl: string): FlowDocument {
  const pages = new Map(sidebar.pages.map((page) => [page.id, page]));
  return {
    ...flow,
    project: sidebar.project,
    sourceUrl,
    nodes: flow.nodes.map((node) => {
      const page = pages.get(node.pageId);
      return page ? { ...node, provider: node.provider || "lanhu", projectId: node.projectId || sidebar.project.id, pageId: page.id, name: page.name, pageUrl: page.pageUrl, thumbnailUrl: page.thumbnailUrl, groupPath: [...page.groupPath] } : node;
    }),
  };
}

function pageOrThrow(sidebar: SidebarSummary, pageId: string): SidebarPage {
  const page = sidebar.pages.find((item) => item.id === pageId);
  if (!page) {
    throw new McpError("PAGE_NOT_FOUND", `页面 ${pageId} 不属于当前项目。`, "先调用 lanhu_list_sidebar 选择页面 ID。", `当前项目共有 ${sidebar.pages.length} 个页面。`);
  }
  return page;
}

const providerSchema = z.enum(["auto", "lanhu", "figma", "mockplus"]).default("auto");

function resolveProvider(rawUrl: string, requested?: "auto" | DesignProviderId): DesignProviderId {
  const detected = detectProvider(rawUrl);
  if (!detected) throw new McpError("INVALID_URL", "页面 URL 不属于支持的设计平台。", "请传入 Lanhu、Figma 或 Mockplus 的 HTTPS 页面链接。");
  if (!requested || requested === "auto") return detected;
  assertProviderUrl(requested, rawUrl);
  return requested;
}

function designSidebarForPage(page: LoadedPage, sourceUrl: string, provider: DesignProviderId, options?: { includeThumbnails?: boolean; includeEmptyGroups?: boolean }): DesignSidebar {
  if (page.url !== sourceUrl && /(?:signin|login|auth)/i.test(page.url)) {
    throw new McpError("AUTH_REQUIRED", "设计平台页面跳转到了登录页。", "先用 DESIGN_AUTH_URL 和 DESIGN_AUTH_STORAGE_STATE 保存该平台登录态后重试。");
  }
  const adapter = getProvider(provider);
  const sourcePage = page.url === sourceUrl ? page : { ...page, url: sourceUrl } as LoadedPage;
  return adapter.extractSidebar({ page: sourcePage, ...options });
}

function legacySidebar(sidebar: DesignSidebar): SidebarSummary {
  return {
    sourceUrl: sidebar.sourceUrl,
    stageUrl: sidebar.sourceUrl,
    project: { id: sidebar.project.id, ...(sidebar.project.teamId ? { teamId: sidebar.project.teamId } : {}), ...(sidebar.project.name ? { name: sidebar.project.name } : {}) },
    activePageId: sidebar.activePageId,
    groups: sidebar.groups,
    pages: sidebar.pages.map((page) => ({
      id: page.id,
      name: page.name,
      pageUrl: page.pageUrl,
      ...(page.thumbnailUrl ? { thumbnailUrl: page.thumbnailUrl } : {}),
      ...(page.width === undefined ? {} : { width: page.width }),
      ...(page.height === undefined ? {} : { height: page.height }),
      groupId: page.groupPath.join("/") || "unassigned",
      groupPath: [...page.groupPath],
      selected: page.selected,
    })),
    warnings: [...sidebar.warnings],
  };
}

function designPageOrThrow(sidebar: DesignSidebar, pageId: string): DesignPage {
  const page = sidebar.pages.find((item) => item.id === pageId);
  if (!page) throw new McpError("PAGE_NOT_FOUND", `页面 ${pageId} 不属于当前项目。`, "先调用 design_list_pages 选择页面 ID。", `当前项目共有 ${sidebar.pages.length} 个页面。`);
  return page;
}

function designProjectIdFromUrl(rawUrl: string, provider: DesignProviderId): string | undefined {
  const url = assertProviderUrl(provider, rawUrl);
  if (provider === "figma") return url.pathname.match(/\/design\/([^/]+)/)?.[1];
  if (provider === "mockplus") return url.pathname.match(/\/app\/([^/]+)/)?.[1];
  const query = new URLSearchParams(url.search);
  for (const [key, value] of new URLSearchParams(url.hash.split("?")[1] || "")) query.set(key, value);
  return query.get("pid") || query.get("project_id") || undefined;
}

export function createMcpServer(deps: ServerDependencies = {}): McpServer {
  const config = deps.config || loadConfig();
  const manager = deps.manager || createBrowserManager(config);
  const server = new McpServer({ name: "lanhu-mcp", version: "0.1.0" });
  const figmaBridge = createFigmaBridgeClient(config);

  server.registerTool("design_figma_bridge_status", {
    title: "准备并检查 Figma 本地插件连接",
    description: "启动可跨 MCP 进程和热更新复用的本机桥接服务，生成已配对的 Figma 开发插件，返回安装路径与实际连接文件。默认通过插件读取，不请求 REST API 或 403 网页。安装文件包含本机配对信息，请勿提交或分享。",
    inputSchema: { url: pageUrlSchema.optional() },
  }, async ({ url }) => safely(async () => ({ content: [textContent(await figmaBridge.preparePlugin(url))] })));

  let editor: import("./flow-editor.js").FlowEditor | undefined;
  let startingEditor: Promise<import("./flow-editor.js").FlowEditor> | undefined;
  const closeServer = server.close.bind(server);
  server.close = async () => {
    if (startingEditor) await startingEditor.catch(() => undefined);
    await editor?.close();
    await closeServer();
  };

  server.registerTool("lanhu_open_flow_editor", {
    title: "打开蓝湖交互式流程编辑器",
    description: "启动本机缩略图画布：选择真实蓝湖页面、拖拽画线、编辑模块/页面/跳转说明并保存为 AI 可读的本地流程。",
    inputSchema: { projectUrl: pageUrlSchema.optional() },
  }, async ({ projectUrl }) => safely(async () => {
    if (!editor) {
      startingEditor ||= import("./flow-editor.js").then(({ startFlowEditor }) => startFlowEditor({ manager, config }));
      try { editor = await startingEditor; } finally { startingEditor = undefined; }
    }
    const url = new URL(editor.url);
    if (projectUrl) url.searchParams.set("projectUrl", projectUrl);
    return { content: [textContent({ url: url.toString(), instructions: "打开网址后，选择左侧缩略图加入画布。从页面右侧连接点拖到另一页面，或切换连线模式点击起点和终点。右侧可填写模块需求、页面说明、连线条件，点击保存后 AI 可读取。" })] };
  }));

  server.registerTool("lanhu_list_elements", {
    title: "列出蓝湖标注图层",
    description: "从具体蓝湖设计标注页列出图层 ID、浏览器视口坐标和可见范围，供元素检查工具选择。",
    inputSchema: {
      url: pageUrlSchema,
      limit: z.number().int().min(1).max(1_000).default(200),
      offset: z.number().int().min(0).default(0),
    },
  }, async ({ url, limit, offset }) => safely(async () => withPage(manager, url, async (page) => ({
    content: [textContent(await page.listElements(limit, offset))],
  }), { waitForProjectNavigation: false })));

  server.registerTool("lanhu_inspect_element", {
    title: "读取蓝湖元素标注样式",
    description: "点击指定图层 ID 或浏览器视口坐标，切换 Web/px 并读取右侧真实标注：位置、尺寸、字体、字重、字号、行高、字距、颜色和原文。可逐字段点击复制并核对，缺失字段不推测。禁止截图识别替代。",
    inputSchema: {
      url: pageUrlSchema,
      layerId: z.string().regex(/^[\w:.-]{1,200}$/).optional().describe("当前设计版本的图层 ID；与 point 二选一"),
      point: z.object({ x: z.number().finite().nonnegative(), y: z.number().finite().nonnegative() }).optional().describe("浏览器视口 CSS 像素坐标，不是设计稿逻辑坐标"),
      copyFields: z.array(z.enum(copyableFields)).max(copyableFields.length).default([]).describe("额外点击右侧字段并核对复制值；结束后恢复浏览器剪贴板"),
    },
  }, async ({ url, layerId, point, copyFields }) => safely(async () => {
    if (Boolean(layerId) === Boolean(point)) throw new McpError("ELEMENT_INVALID", "必须且只能提供 layerId 或 point 其中一个。", "先调用 lanhu_list_elements 获取图层 ID，或传入视口坐标。");
    return withPage(manager, url, async (page) => ({ content: [textContent(await page.inspectElement({ layerId, point, copyFields }))] }), { waitForProjectNavigation: false });
  }));

  server.registerTool("lanhu_inspect_elements", {
    title: "批量读取蓝湖元素标注样式",
    description: "在同一个稳定蓝湖画布会话中按传入顺序读取多个图层的真实标注面板，返回字体 CSS、尺寸、原文、切片信息和相交图层堆叠关系；缺少任一图层时整批报错，不返回部分结果。",
    inputSchema: {
      url: pageUrlSchema,
      layerIds: z.array(z.string().regex(/^[\w:.-]{1,200}$/)).min(1).max(100).describe("当前设计版本的图层 ID，顺序会保留"),
      copyFields: z.array(z.enum(copyableFields)).max(copyableFields.length).default([]).describe("对每个元素额外点击并核对相同字段；结束后恢复浏览器剪贴板"),
    },
  }, async ({ url, layerIds, copyFields }) => safely(async () => withPage(manager, url, async (page) => ({
    content: [textContent(await page.inspectElements(layerIds, copyFields))],
  }), { waitForProjectNavigation: false })));

  server.registerTool("lanhu_read_page", {
    title: "读取蓝湖页面",
    description: "读取蓝湖页面的标题、文本、链接、尺寸和资源摘要。",
    inputSchema: {
      url: pageUrlSchema,
      includeAssets: z.boolean().default(true),
      maxTextLength: z.number().int().min(1).max(100_000).default(20_000),
    },
  }, async ({ url, includeAssets, maxTextLength }) => safely(async () => withPage(manager, url, async (page) => ({
    content: [textContent(readSummary(page, includeAssets, true, maxTextLength))],
  }))));

  server.registerTool("lanhu_capture_page", {
    title: "截取蓝湖页面",
    description: "返回蓝湖页面的实际渲染 PNG，让视觉模型直接看到页面。",
    inputSchema: {
      url: pageUrlSchema,
      fullPage: z.boolean().default(true),
      width: z.number().int().min(320).max(4096).optional(),
      height: z.number().int().min(320).max(4096).optional(),
    },
  }, async ({ url, fullPage, width, height }) => safely(async () => withPage(
    manager,
    url,
    async (page) => {
    const screenshot = await page.screenshot(fullPage);
    const dimensions = pngDimensions(screenshot);
    return {
      content: [
        textContent({ url: page.url, title: page.title, viewport: { width, height }, screenshot: dimensions }),
        { type: "image" as const, data: screenshot.toString("base64"), mimeType: "image/png" },
      ],
    };
    },
    { viewport: { width: width ?? config.viewport.width, height: height ?? config.viewport.height } },
  )));

  server.registerTool("lanhu_list_assets", {
    title: "列出蓝湖页面资源",
    description: "发现页面使用的图片、SVG、字体、背景和网络资源，便于选择图标下载。",
    inputSchema: {
      url: pageUrlSchema,
      kinds: z.array(assetKinds).optional(),
      includeNetworkResources: z.boolean().default(true),
    },
  }, async ({ url, kinds, includeNetworkResources }) => safely(async () => withPage(manager, url, async (page) => {
    const assets = extractAssets({
      html: page.html,
      performanceUrls: includeNetworkResources ? page.performanceUrls : [],
      responses: includeNetworkResources ? page.responses : [],
    });
    return { content: [textContent({ url: page.url, assets: filterAssets(assets, kinds as AssetKind[] | undefined) })] };
  })));

  server.registerTool("lanhu_download_asset", {
    title: "下载蓝湖资源",
    description: "使用页面登录态把一个蓝湖图片、SVG 或字体资源保存到本地下载目录。",
    inputSchema: {
      pageUrl: pageUrlSchema,
      assetUrl: z.string().url(),
      filename: z.string().max(200).optional(),
      overwrite: z.boolean().default(false),
    },
  }, async ({ pageUrl, assetUrl, filename, overwrite }) => safely(async () => ({
    content: [textContent(await downloadAsset({ manager, pageUrl, assetUrl, filename, overwrite, config }))],
  })));

  server.registerTool("lanhu_open_page", {
    title: "打开蓝湖页面",
    description: "一次返回蓝湖页面摘要、资源清单和 PNG 截图。",
    inputSchema: {
      url: pageUrlSchema,
      screenshot: z.boolean().default(true),
      fullPage: z.boolean().default(true),
      includeAssets: z.boolean().default(true),
    },
  }, async ({ url, screenshot, fullPage, includeAssets }) => safely(async () => withPage(manager, url, async (page) => {
    const summary = readSummary(page, includeAssets);
    const content: Array<{ type: "text"; text: string } | { type: "image"; data: string; mimeType: "image/png" }> = [textContent(summary)];
    if (includeAssets) content.push(textContent({ assets: summary.assets }));
    if (screenshot) {
      const image = await page.screenshot(fullPage);
      content.push({ type: "image", data: image.toString("base64"), mimeType: "image/png" });
    }
    return { content };
  })));

  server.registerTool("lanhu_list_projects", {
    title: "列出蓝湖项目",
    description: "从已登录蓝湖首页提取可识别的项目链接；页面结构变化时返回 warnings。",
    inputSchema: { teamId: z.string().optional() },
  }, async () => safely(async () => withPage(manager, "https://lanhuapp.com/web/#/home", async (page) => {
    const projects = recognizedLinks(page);
    return { content: [textContent({ projects, warnings: projects.length ? [] : ["首页没有识别到项目链接，请直接传入蓝湖页面 URL。"] })] };
  })));

  server.registerTool("lanhu_list_pages", {
    title: "列出蓝湖项目页面",
    description: "从已登录蓝湖项目页面提取页面/画板链接。",
    inputSchema: { projectUrl: pageUrlSchema },
  }, async ({ projectUrl }) => safely(async () => withPage(manager, projectUrl, async (page) => {
    const pages = recognizedLinks(page);
    return { content: [textContent({ projectUrl: page.url, pages, warnings: pages.length ? [] : ["项目页没有识别到画板链接，请直接传入目标页面 URL。"] })] };
  })));

  server.registerTool("lanhu_list_sidebar", {
    title: "读取蓝湖左侧页面树",
    description: "读取蓝湖设计页左侧分组、页面顺序、缩略图和可直接打开的页面链接。",
    inputSchema: {
      url: pageUrlSchema,
      includeThumbnails: z.boolean().default(true),
      includeEmptyGroups: z.boolean().default(true),
    },
  }, async ({ url, includeThumbnails, includeEmptyGroups }) => safely(async () => withPage(manager, url, async (page) => {
    const sidebar = extractSidebar({ pageUrl: page.url, responses: page.apiResponses || [], includeThumbnails, includeEmptyGroups });
    const hasProjectResponse = (page.apiResponses || []).some((response) => response.status >= 200 && response.status < 300 && response.url.includes("/api/project/") && response.json && typeof response.json === "object");
    if (!hasProjectResponse || !sidebar.project.id) {
      throw new McpError("SIDEBAR_UNAVAILABLE", "蓝湖项目导航接口没有返回可解析数据。", "确认页面 URL、项目权限和登录态后重试，或先重新登录蓝湖。");
    }
    const thumbnailChecks = includeThumbnails !== false
      ? await verifyExtractedThumbnails(manager, sidebar.pages, sidebar.sourceUrl, config.maxDownloadBytes)
      : undefined;
    return { content: [textContent({ ...sidebar, ...(thumbnailChecks ? { thumbnailChecks } : {}) })] };
  })));

  server.registerTool("lanhu_connect_pages", {
    title: "连接蓝湖页面",
    description: "使用两个蓝湖页面各自的真实缩略图建立本地流程并保存说明；缺图或下载失败直接报错，禁止截图或其他图片替代。",
    inputSchema: {
      projectUrl: pageUrlSchema,
      fromPageId: z.string().min(1),
      toPageId: z.string().min(1),
      label: z.string().max(200).optional(),
      description: z.string().max(5_000).optional(),
      condition: z.string().max(1_000).optional(),
      replace: z.boolean().default(false),
    },
  }, async ({ projectUrl, fromPageId, toPageId, label, description, condition, replace }) => safely(async () => withPage(manager, projectUrl, async (page) => {
    const sidebar = sidebarForPage(page);
    const fromPage = pageOrThrow(sidebar, fromPageId);
    const toPage = pageOrThrow(sidebar, toPageId);
    const { flow: base, revision } = await readFlowSnapshot(config.flowDir, sidebar.project.id, "lanhu");
    const flow = refreshFlow(base, sidebar, sidebar.sourceUrl);
    const updated = upsertFlowConnection(flow, fromPage, toPage, { label, description, condition, replace });
    const edge = updated.edges.find((item) => item.fromPageId === fromPage.id && item.toPageId === toPage.id && (item.label || "") === (label?.trim() || ""));
    const visualPages = updated.nodes.map((node) => ({ id: node.pageId, name: node.name, pageUrl: node.pageUrl, thumbnailUrl: node.thumbnailUrl }));
    const thumbnails = await flowThumbnailContent(manager, visualPages, sidebar.sourceUrl, config.maxDownloadBytes);
    const path = await writeFlow(config.flowDir, updated, revision);
    return flowVisualContent({ path, edge, nodes: updated.nodes, warnings: [...sidebar.warnings, ...thumbnails.warnings] }, visualPages, updated.edges, thumbnails);
  })));

  server.registerTool("lanhu_get_flow", {
    title: "读取蓝湖页面流程",
    description: "读取本地保存的页面连线，可选刷新蓝湖左侧页面元数据。",
    inputSchema: {
      projectUrl: pageUrlSchema,
      includeSidebar: z.boolean().default(true),
      pageIds: z.array(z.string().min(1)).optional(),
    },
  }, async ({ projectUrl, includeSidebar, pageIds }) => safely(async () => {
    if (includeSidebar !== false) {
      return withPage(manager, projectUrl, async (page) => {
        const sidebar = sidebarForPage(page);
        const flow = refreshFlow(await readFlow(config.flowDir, sidebar.project.id), sidebar, sidebar.sourceUrl);
        const context = buildFlowContext(flow, sidebar, pageIds);
        const thumbnailChecks = await verifyExtractedThumbnails(manager, context.pages, sidebar.sourceUrl, config.maxDownloadBytes);
        const visualPages = context.pages.filter((item) => flow.nodes.some((node) => node.pageId === item.id));
        const thumbnails = await flowThumbnailContent(manager, visualPages, sidebar.sourceUrl, config.maxDownloadBytes);
        return flowVisualContent({ ...flow, pages: context.pages, groups: context.groups, edges: context.edges, thumbnailChecks, warnings: [...context.warnings, ...thumbnails.warnings] }, visualPages, context.edges, thumbnails);
      });
    }
    const projectId = projectIdFromUrl(projectUrl);
    if (!projectId) throw new McpError("SIDEBAR_UNAVAILABLE", "URL 中缺少项目 ID。", "传入包含 pid 或 project_id 的蓝湖项目 URL。");
    const flow = await readFlow(config.flowDir, projectId);
    const visualPages = flow.nodes.map((node) => ({ id: node.pageId, name: node.name, pageUrl: node.pageUrl, thumbnailUrl: node.thumbnailUrl }));
    const thumbnails = await flowThumbnailContent(manager, visualPages, projectUrl, config.maxDownloadBytes);
    return flowVisualContent({ ...flow, warnings: thumbnails.warnings }, visualPages, flow.edges, thumbnails);
  }));

  server.registerTool("lanhu_get_flow_context", {
    title: "获取蓝湖开发流程上下文",
    description: "返回页面流程的 Mermaid 图和供 AI 使用的页面、跳转条件及自然语言说明。",
    inputSchema: {
      projectUrl: pageUrlSchema,
      includeSidebar: z.boolean().default(true),
      pageIds: z.array(z.string().min(1)).optional(),
    },
  }, async ({ projectUrl, includeSidebar, pageIds }) => safely(async () => {
    if (includeSidebar !== false) {
      return withPage(manager, projectUrl, async (page) => {
        const sidebar = sidebarForPage(page);
        const flow = refreshFlow(await readFlow(config.flowDir, sidebar.project.id), sidebar, sidebar.sourceUrl);
        const context = buildFlowContext(flow, sidebar, pageIds);
        const thumbnailChecks = await verifyExtractedThumbnails(manager, context.pages, sidebar.sourceUrl, config.maxDownloadBytes);
        const visualPages = context.pages.filter((item) => flow.nodes.some((node) => node.pageId === item.id));
        const thumbnails = await flowThumbnailContent(manager, visualPages, sidebar.sourceUrl, config.maxDownloadBytes);
        return flowVisualContent({ ...context, thumbnailChecks, warnings: [...context.warnings, ...thumbnails.warnings] }, visualPages, context.edges, thumbnails);
      });
    }
    const projectId = projectIdFromUrl(projectUrl);
    if (!projectId) throw new McpError("SIDEBAR_UNAVAILABLE", "URL 中缺少项目 ID。", "传入包含 pid 或 project_id 的蓝湖项目 URL。");
    const flow = await readFlow(config.flowDir, projectId);
    const context = buildFlowContext(flow, undefined, pageIds);
    const thumbnails = await flowThumbnailContent(manager, context.pages, projectUrl, config.maxDownloadBytes);
    return flowVisualContent({ ...context, warnings: [...context.warnings, ...thumbnails.warnings] }, context.pages, context.edges, thumbnails);
  }));

  server.registerTool("design_list_pages", {
    title: "读取设计平台页面",
    description: "统一读取 Lanhu、Figma 或 Mockplus 的页面树和页面选择信息。",
    inputSchema: {
      url: pageUrlSchema,
      provider: providerSchema,
      includeThumbnails: z.boolean().default(true),
      includeEmptyGroups: z.boolean().default(true),
    },
  }, async ({ url, provider, includeThumbnails, includeEmptyGroups }) => safely(async () => withPage(manager, url, async (page) => {
    const resolved = resolveProvider(url, provider);
    const sidebar = designSidebarForPage(page, url, resolved, { includeThumbnails, includeEmptyGroups });
    const thumbnailChecks = includeThumbnails !== false
      ? await verifyExtractedThumbnails(manager, sidebar.pages, sidebar.sourceUrl, config.maxDownloadBytes)
      : undefined;
    return { content: [textContent({ ...sidebar, ...(thumbnailChecks ? { thumbnailChecks } : {}) })] };
  }, { figma: { images: includeThumbnails === false ? "none" : "all", nodeContent: false } })));

  server.registerTool("design_read_page", {
    title: "读取设计平台页面",
    description: "统一读取 Lanhu、Figma 或 Mockplus 页面摘要、链接和资源。Figma 保留完整图层及隐藏原因，assets 为当前页面素材，hiddenAssets 为隐藏备用内容；隐藏节点可只读上下文。",
    inputSchema: {
      url: pageUrlSchema,
      provider: providerSchema,
      includeAssets: z.boolean().default(true),
      maxTextLength: z.number().int().min(1).max(100_000).default(20_000),
    },
  }, async ({ url, provider, includeAssets, maxTextLength }) => safely(async () => withPage(manager, url, async (page) => {
    const resolved = resolveProvider(url, provider);
    const summary = readSummary(page, includeAssets, true, maxTextLength);
    const designContext = await deliverDesignContext(page, config.projectRoot);
    if (page.designContext && summary.text.length < page.text.replace(/\s+/g, " ").trim().length) {
      summary.warnings.push(designContext && !designContext.contentComplete ? "节点超过消息大小限制；完整原始图层保存在 designContext.fullNodeFile，可通过子节点 URL 分开读取。" : "文本摘要已截断；完整 Figma 节点见 designContext.selectedNode，包含原始文字、样式和子图层。");
    }
    let selected = page.designContext?.selectedNodeImage;
    if (!selected && resolved !== "figma" && includeAssets !== false) {
      // Only an explicitly active platform page can provide the reference;
      // never choose the first directory item or an application screenshot.
      try {
        const sidebar = designSidebarForPage(page, url, resolved);
        const active = sidebar.pages.find(item => item.id === sidebar.activePageId);
        if (active?.thumbnailUrl) selected = { nodeId: active.id, sourceUrl: active.thumbnailUrl };
      } catch { /* Generic overview reads remain explicitly not-checked. */ }
    }
    const imageChecks = selected ? await verifyExtractedThumbnails(manager, [{ id: selected.nodeId, name: selected.nodeId, pageUrl: url, thumbnailUrl: selected.sourceUrl }], url, config.maxDownloadBytes, true) : undefined;
    const extractionHealth = { scope: "selected-original-only", status: imageChecks?.length ? imageChecks.some(check => check.imageInspectionSkipped) ? "not-checked" : imageChecks.some(check => check.imageHealth?.warnings.length) ? "needs-review" : "passed" : "not-checked", unchecked: ["全部当前素材需调用 design_validate_extraction", "实现字体/样式/还原度需调用 design_compare_implementation"] };
    return { content: [textContent({ provider: resolved, ...summary, ...(designContext ? { designContext, implementationGuide: buildImplementationGuide(page.designContext?.selectedNode, page.designContext?.layerVisibility, summary.assets) } : {}), ...(imageChecks ? { imageChecks } : {}), extractionHealth })] };
  }, { figma: { images: includeAssets === false ? "none" : "selected", nodeContent: true } })));

  server.registerTool("design_export_page", {
    title: "单独导出页面原图",
    description: "按链接中的精确节点单独导出并下载平台原图，不触发全文件导出。返回原图、文件路径和 SHA-256；隐藏、缺图或下载失败明确报错，禁止截图替代。",
    inputSchema: {
      url: pageUrlSchema,
      provider: providerSchema,
      pageId: z.string().min(1).optional().describe("蓝湖/摹客可指定页面 ID；Figma 使用 URL 中的 node-id"),
      filename: z.string().max(200).optional(),
      overwrite: z.boolean().default(false),
    },
  }, async ({ url, provider, pageId, filename, overwrite }) => safely(async () => withPage(manager, url, async (page) => {
    const resolved = resolveProvider(url, provider);
    const sidebar = designSidebarForPage(page, url, resolved);
    const id = pageId || (resolved === "figma" ? figmaRoute(url).nodeId : sidebar.activePageId);
    if (!id) throw new McpError("PAGE_NOT_FOUND", "请先选择要导出的页面。", "Figma 链接应包含画板 node-id；蓝湖/摹客可提供 pageId。");
    if (resolved === "figma" && id !== figmaRoute(url).nodeId) throw new McpError("INVALID_URL", "pageId 与链接中的 Figma node-id 不一致。", "使用目标画板的准确链接，不会导出其他节点。");
    const selected = sidebar.pages.find((item) => item.id === id);
    if (!selected) throw new McpError("PAGE_NOT_FOUND", `节点 ${id} 不是可导出的页面。`, "请在目录中选择具体画板，画布和分组不会冒充页面。");
    const verified = await flowThumbnailContent(manager, [selected], url, config.maxDownloadBytes);
    const original = verified.content[0];
    const body = Buffer.from(original.data, "base64");
    const asset = await downloadAsset({ manager: { requestAsset: async () => ({ status: 200, contentType: original.mimeType, body }) }, pageUrl: url, assetUrl: selected.thumbnailUrl!, filename: filename || `${resolved}-${id.replace(/[^a-zA-Z0-9_-]/g, "-")}`, overwrite, config });
    return { content: [textContent({ provider: resolved, pageId: id, name: selected.name, ...asset, contentIndex: 1, source: "platform-original" }), original] };
  }, { figma: { images: "selected", nodeContent: false } })));

  server.registerTool("design_capture_page", {
    title: "截取设计平台页面",
    description: "统一返回 Lanhu、Figma 或 Mockplus 页面实际渲染截图。",
    inputSchema: {
      url: pageUrlSchema,
      provider: providerSchema,
      fullPage: z.boolean().default(true),
      width: z.number().int().min(320).max(4096).optional(),
      height: z.number().int().min(320).max(4096).optional(),
    },
  }, async ({ url, provider, fullPage, width, height }) => safely(async () => withPage(manager, url, async (page) => {
    const resolved = resolveProvider(url, provider);
    const screenshot = await page.screenshot(fullPage);
    const dimensions = pngDimensions(screenshot);
    return { content: [textContent({ provider: resolved, url: page.url, title: page.title, screenshot: dimensions }), { type: "image" as const, data: screenshot.toString("base64"), mimeType: "image/png" }] };
  }, { viewport: { width: width ?? config.viewport.width, height: height ?? config.viewport.height } })));

  server.registerTool("design_list_assets", {
    title: "列出设计平台资源",
    description: "统一发现 Lanhu、Figma 或 Mockplus 页面资源。Figma assets 为当前使用素材，hiddenAssets 为保留隐藏原因的备用内容；完整图层不裁剪。",
    inputSchema: {
      url: pageUrlSchema,
      provider: providerSchema,
      kinds: z.array(assetKinds).optional(),
      includeNetworkResources: z.boolean().default(true),
    },
  }, async ({ url, provider, kinds, includeNetworkResources }) => safely(async () => withPage(manager, url, async (page) => {
    const resolved = resolveProvider(url, provider);
    const apiAssetUrls = includeNetworkResources ? (page.apiResponses || []).flatMap((response) => extractJsonAssetUrls(response.json)) : [];
    const assets = extractAssets({ html: page.html, assetMimeTypes: includeNetworkResources ? page.assetMimeTypes : undefined, assetMetadata: page.assetMetadata, performanceUrls: includeNetworkResources ? [...page.performanceUrls, ...apiAssetUrls] : [], responses: includeNetworkResources ? page.responses : [] });
    return { content: [textContent({ provider: resolved, url: page.url, ...partitionAssets(filterAssets(assets, kinds as AssetKind[] | undefined), Boolean(page.assetMetadata)) })] };
  }, { figma: { images: "selected", nodeContent: true } })));

  server.registerTool("design_download_asset", {
    title: "下载设计平台资源",
    description: "使用对应平台登录态把图片、SVG、字体或图标保存到本地。",
    inputSchema: {
      pageUrl: pageUrlSchema,
      assetUrl: z.string().url(),
      provider: providerSchema,
      filename: z.string().max(200).optional(),
      overwrite: z.boolean().default(false),
    },
  }, async ({ pageUrl, assetUrl, provider, filename, overwrite }) => safely(async () => {
    const resolved = resolveProvider(pageUrl, provider);
    return { content: [textContent({ provider: resolved, ...(await downloadAsset({ manager, pageUrl, assetUrl, filename, overwrite, config })) })] };
  }));

  server.registerTool("design_connect_pages", {
    title: "连接设计平台页面",
    description: "使用 Lanhu、Figma 或 Mockplus 页面各自的真实缩略图建立本地流程；缺图或下载失败直接报错，禁止截图、文件封面或其他图片替代。",
    inputSchema: {
      projectUrl: pageUrlSchema,
      provider: providerSchema,
      fromPageId: z.string().min(1),
      toPageId: z.string().min(1),
      label: z.string().max(200).optional(),
      description: z.string().max(5_000).optional(),
      condition: z.string().max(1_000).optional(),
      replace: z.boolean().default(false),
    },
  }, async ({ projectUrl, provider, fromPageId, toPageId, label, description, condition, replace }) => safely(async () => withPage(manager, projectUrl, async (page) => {
    const resolved = resolveProvider(projectUrl, provider);
    const sidebar = designSidebarForPage(page, projectUrl, resolved);
    const fromPage = designPageOrThrow(sidebar, fromPageId);
    const toPage = designPageOrThrow(sidebar, toPageId);
    const { flow: base, revision } = await readFlowSnapshot(config.flowDir, sidebar.project.id, resolved);
    const flow = { ...base, project: { id: sidebar.project.id, provider: resolved, name: sidebar.project.name, teamId: sidebar.project.teamId }, sourceUrl: sidebar.sourceUrl };
    const updated = upsertFlowConnection(flow, fromPage, toPage, { label, description, condition, replace });
    const edge = updated.edges.find((item) => item.fromPageId === fromPage.id && item.toPageId === toPage.id && (item.label || "") === (label?.trim() || ""));
    const visualPages = updated.nodes.map((node) => ({ id: node.pageId, name: node.name, pageUrl: node.pageUrl, thumbnailUrl: node.thumbnailUrl }));
    const thumbnails = await flowThumbnailContent(manager, visualPages, sidebar.sourceUrl, config.maxDownloadBytes);
    const path = await writeFlow(config.flowDir, updated, revision);
    return flowVisualContent({ provider: resolved, path, edge, nodes: updated.nodes, warnings: [...sidebar.warnings, ...thumbnails.warnings] }, visualPages, updated.edges, thumbnails);
  })));

  server.registerTool("design_get_flow", {
    title: "读取统一设计流程",
    description: "读取 Lanhu、Figma 或 Mockplus 的本地流程节点和连线。",
    inputSchema: { projectUrl: pageUrlSchema, provider: providerSchema, includeSidebar: z.boolean().default(true), pageIds: z.array(z.string().min(1)).optional() },
  }, async ({ projectUrl, provider, includeSidebar, pageIds }) => safely(async () => {
    const resolved = resolveProvider(projectUrl, provider);
    if (includeSidebar !== false) {
      return withPage(manager, projectUrl, async (page) => {
        const designSidebar = designSidebarForPage(page, projectUrl, resolved);
        const flow = await readFlow(config.flowDir, designSidebar.project.id, resolved);
        const context = buildFlowContext(flow, legacySidebar(designSidebar), pageIds);
        const thumbnailChecks = await verifyExtractedThumbnails(manager, context.pages, designSidebar.sourceUrl, config.maxDownloadBytes);
        const visualPages = context.pages.filter((item) => flow.nodes.some((node) => node.pageId === item.id));
        const thumbnails = await flowThumbnailContent(manager, visualPages, designSidebar.sourceUrl, config.maxDownloadBytes);
        return flowVisualContent({ ...flow, provider: resolved, pages: context.pages, groups: context.groups, edges: context.edges, thumbnailChecks, warnings: [...context.warnings, ...thumbnails.warnings] }, visualPages, context.edges, thumbnails);
      });
    }
    const projectId = designProjectIdFromUrl(projectUrl, resolved);
    if (!projectId) throw new McpError("PROVIDER_UNAVAILABLE", "URL 中缺少设计项目 ID。", "传入包含项目或文件 ID 的设计平台 URL。");
    const flow = await readFlow(config.flowDir, projectId, resolved);
    const visualPages = flow.nodes.map((node) => ({ id: node.pageId, name: node.name, pageUrl: node.pageUrl, thumbnailUrl: node.thumbnailUrl }));
    const thumbnails = await flowThumbnailContent(manager, visualPages, projectUrl, config.maxDownloadBytes);
    return flowVisualContent({ ...flow, provider: resolved, warnings: thumbnails.warnings }, visualPages, flow.edges, thumbnails);
  }));

  server.registerTool("design_get_flow_context", {
    title: "获取统一设计流程上下文",
    description: "返回跨设计平台页面流程的 Mermaid 图和 AI 开发上下文。",
    inputSchema: { projectUrl: pageUrlSchema, provider: providerSchema, includeSidebar: z.boolean().default(true), pageIds: z.array(z.string().min(1)).optional() },
  }, async ({ projectUrl, provider, includeSidebar, pageIds }) => safely(async () => {
    const resolved = resolveProvider(projectUrl, provider);
    if (includeSidebar !== false) {
      return withPage(manager, projectUrl, async (page) => {
        const designSidebar = designSidebarForPage(page, projectUrl, resolved);
        const flow = await readFlow(config.flowDir, designSidebar.project.id, resolved);
        const context = buildFlowContext(flow, legacySidebar(designSidebar), pageIds);
        const thumbnailChecks = await verifyExtractedThumbnails(manager, context.pages, designSidebar.sourceUrl, config.maxDownloadBytes);
        const visualPages = context.pages.filter((item) => flow.nodes.some((node) => node.pageId === item.id));
        const thumbnails = await flowThumbnailContent(manager, visualPages, designSidebar.sourceUrl, config.maxDownloadBytes);
        return flowVisualContent({ ...context, thumbnailChecks, warnings: [...context.warnings, ...thumbnails.warnings] }, visualPages, context.edges, thumbnails);
      });
    }
    const projectId = designProjectIdFromUrl(projectUrl, resolved);
    if (!projectId) throw new McpError("PROVIDER_UNAVAILABLE", "URL 中缺少设计项目 ID。", "传入包含项目或文件 ID 的设计平台 URL。");
    const flow = await readFlow(config.flowDir, projectId, resolved);
    const context = buildFlowContext(flow, undefined, pageIds);
    const thumbnails = await flowThumbnailContent(manager, context.pages, projectUrl, config.maxDownloadBytes);
    return flowVisualContent({ ...context, warnings: [...context.warnings, ...thumbnails.warnings] }, context.pages, context.edges, thumbnails);
  }));

  const visualTools = registerVisualTools(server, { config, manager, loadReference: async (url, pageId, includeImage = true) => withPage(manager, url, async page => {
    const provider = resolveProvider(url), summary = readSummary(page, true);
    const sidebar = designSidebarForPage(page, url, provider);
    const id = pageId || (provider === "figma" ? figmaRoute(url).nodeId : sidebar.activePageId);
    if (!id || (provider === "figma" && id !== figmaRoute(url).nodeId)) throw new McpError("PAGE_NOT_FOUND", "需提供准确页面 ID，Figma 必须与 node-id 一致。", "选择目标页面后再检查，不使用文件封面。");
    if (!includeImage) return { provider, body: Buffer.alloc(0), mimeType: "", sourceUrl: url, pageUrl: url, pageId: id, node: page.designContext?.selectedNode, layerVisibility: page.designContext?.layerVisibility, assets: summary.assets, hiddenAssets: summary.hiddenAssets || [], assetExclusions: page.designContext?.assetExclusions };
    const selectedImage = page.designContext?.selectedNodeImage;
    const selected = selectedImage?.nodeId === id ? { id, name: id, pageUrl: url, thumbnailUrl: selectedImage.sourceUrl } : sidebar.pages.find(item => item.id === id);
    if (!selected) throw new McpError("PAGE_NOT_FOUND", "未找到所选页面原图。", "使用准确画板链接，不使用其他节点或截图替代。");
    const verified = await flowThumbnailContent(manager, [selected], url, config.maxDownloadBytes), original = verified.content[0];
    return { provider, body: Buffer.from(original.data, "base64"), mimeType: original.mimeType, sourceUrl: selected.thumbnailUrl!, pageUrl: url, pageId: id, node: page.designContext?.selectedNode, layerVisibility: page.designContext?.layerVisibility, assets: summary.assets, hiddenAssets: summary.hiddenAssets || [], assetExclusions: page.designContext?.assetExclusions };
  // Resource handles are lazy: the guide needs exact fill URLs, but the
  // includeImage=false branch above never downloads or exports them.
  }, { figma: { images: "selected", nodeContent: true } }) });
  const closeWithEditor = server.close.bind(server);
  server.close = async () => { await visualTools.close(); await closeWithEditor(); };
  return server;
}

export async function startServer(): Promise<void> {
  const config = loadConfig();
  const manager = createBrowserManager(config);
  const server = createMcpServer({ config, manager });
  const transport = new StdioServerTransport();
  const close = async () => {
    await manager.close();
    await server.close().catch(() => undefined);
  };
  process.once("SIGINT", () => void close());
  process.once("SIGTERM", () => void close());
  server.server.setRequestHandler(z.object({ method: z.literal("lanhu/shutdown") }), async () => {
    await manager.close();
    return {};
  });
  await server.connect(transport);
}
