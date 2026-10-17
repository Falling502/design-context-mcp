import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { createBrowserManager, type BrowserManager, type LoadedPage } from "./browser.js";
import { loadConfig, type AppConfig } from "./config.js";
import { downloadAsset } from "./downloads.js";
import { errorToJson } from "./errors.js";
import { extractAssets, filterAssets } from "./assets.js";
import { readPageDom } from "./page-reader.js";
import type { AssetKind, PageSummary } from "./types.js";

export interface ServerDependencies {
  manager?: BrowserManager;
  config?: AppConfig;
}

const pageUrlSchema = z.string().url().describe("蓝湖分享或页面 URL");
const assetKinds = z.enum(["image", "svg", "font", "background", "other"]);

function textContent(value: unknown): { type: "text"; text: string } {
  return { type: "text", text: JSON.stringify(value, null, 2) };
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
  options?: { viewport?: { width: number; height: number } },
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
        performanceUrls: includeNetworkResources ? page.performanceUrls : [],
        responses: includeNetworkResources ? page.responses : [],
      })
    : [];
  return readPageDom({
    url: page.url,
    title: page.title,
    text: page.text,
    links: page.links,
    viewport: page.viewport,
    assets,
    maxTextLength,
  });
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

export function createMcpServer(deps: ServerDependencies = {}): McpServer {
  const config = deps.config || loadConfig();
  const manager = deps.manager || createBrowserManager(config);
  const server = new McpServer({ name: "lanhu-mcp", version: "0.1.0" });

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
  await server.connect(transport);
}
