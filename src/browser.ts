import { existsSync, mkdirSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { chromium, type APIResponse, type Browser, type BrowserContext, type Page, type Response } from "playwright";
import type { AppConfig } from "./config.js";
import { McpError } from "./errors.js";
import { assertTrustedAssetUrl, assertTrustedPageUrl } from "./security.js";
import type { ApiJsonResponse, AssetResponseRecord, PageLink } from "./types.js";
import { inspectElement, listElements, type ElementTarget } from "./element-inspector.js";

export interface AssetRequestResult {
  status: number;
  contentType?: string;
  contentLength?: number;
  body: Buffer;
}

export interface LoadedPage {
  url: string;
  title: string;
  html: string;
  text: string;
  links: PageLink[];
  viewport: { width: number; height: number };
  performanceUrls: string[];
  responses: AssetResponseRecord[];
  apiResponses: ApiJsonResponse[];
  listElements(limit?: number, offset?: number): ReturnType<typeof listElements>;
  inspectElement(input: ElementTarget): ReturnType<typeof inspectElement>;
  screenshot(fullPage: boolean): Promise<Buffer>;
  close(): Promise<void>;
}

export interface BrowserManager {
  ensure(): Promise<void>;
  openPage(url: string, options?: BrowserPageOptions): Promise<LoadedPage>;
  requestAsset(url: string, referer: string): Promise<AssetRequestResult>;
  close(): Promise<void>;
}

export interface BrowserPageOptions {
  viewport?: { width: number; height: number };
  waitForProjectNavigation?: boolean;
}

type ResponseLike = Pick<APIResponse, "headers" | "status" | "url">;

export function isProjectNavigationApi(rawUrl: string): boolean {
  try {
    const path = new URL(rawUrl).pathname;
    return path === "/api/project/project_sectors" || path === "/api/project/images" || path === "/api/project/multi_info";
  } catch {
    return false;
  }
}

function responseRecord(response: ResponseLike): AssetResponseRecord {
  const headers = response.headers();
  const rawLength = headers["content-length"];
  const bytes = rawLength && /^\d+$/.test(rawLength) ? Number(rawLength) : undefined;
  return {
    url: response.url(),
    status: response.status(),
    contentType: headers["content-type"],
    bytes,
  };
}

async function readPageData(page: Page, config: AppConfig, responses: AssetResponseRecord[], apiResponses: ApiJsonResponse[]): Promise<Omit<LoadedPage, "screenshot" | "close" | "listElements" | "inspectElement">> {
  const [html, title, text, links, performanceUrls] = await Promise.all([
    page.content(),
    page.title().catch(() => ""),
    page.locator("body").innerText({ timeout: config.timeoutMs }).catch(() => ""),
    page.locator("a[href]").evaluateAll((elements) => elements.map((element) => ({
      href: (element as HTMLAnchorElement).href,
      text: (element.textContent || "").replace(/\s+/g, " ").trim(),
    }))).catch(() => [] as PageLink[]),
    page.evaluate(() => performance.getEntriesByType("resource").map((entry) => (entry as PerformanceResourceTiming).name)).catch(() => [] as string[]),
  ]);
  const viewport = page.viewportSize() || { width: config.viewport.width, height: config.viewport.height };
  return { url: page.url(), title, html, text, links, viewport, performanceUrls, responses, apiResponses };
}

export function createBrowserManager(config: AppConfig): BrowserManager {
  let browser: Browser | undefined;
  let context: BrowserContext | undefined;
  let startup: Promise<void> | undefined;
  let sharedPage: Page | undefined;
  let pageQueue = Promise.resolve();

  const ensure = async (): Promise<void> => {
    if (startup) return startup;
    if (context && browser?.isConnected()) return;
    if (!existsSync(config.storageStatePath)) {
      throw new McpError("AUTH_REQUIRED", "没有找到蓝湖登录态。", "先运行 npm run auth 完成浏览器登录。");
    }
    startup = (async () => {
      try {
        const executablePath = config.browserExecutablePath || chromium.executablePath();
        const launchOptions: Parameters<typeof chromium.launch>[0] = { headless: config.headless };
        if (executablePath && existsSync(executablePath)) launchOptions.executablePath = executablePath;
        browser = await chromium.launch(launchOptions);
        context = await browser.newContext({
          storageState: config.storageStatePath,
          viewport: config.viewport,
        });
        sharedPage = undefined;
      } catch (error) {
        await browser?.close().catch(() => undefined);
        browser = undefined;
        context = undefined;
        throw new McpError("BROWSER_UNAVAILABLE", "无法启动 Chromium 浏览器。", "运行 npx playwright install chromium 后重试。", error instanceof Error ? error.message : undefined);
      }
    })();
    try {
      await startup;
    } finally {
      startup = undefined;
    }
  };

  const openPage = async (rawUrl: string, options?: BrowserPageOptions): Promise<LoadedPage> => {
    const url = assertTrustedPageUrl(rawUrl).toString();
    const previous = pageQueue;
    let release!: () => void;
    pageQueue = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    let page: Page;
    try {
      await ensure();
      if (!sharedPage || sharedPage.isClosed()) sharedPage = await context!.newPage();
      page = sharedPage;
      await page.setViewportSize(options?.viewport || config.viewport);
    } catch (error) { release(); throw error; }
    const responseRecords: AssetResponseRecord[] = [];
    const navigationResponsePromises: Promise<ApiJsonResponse | undefined>[] = [];
    const onResponse = (response: Response) => {
      const record = responseRecord(response);
      if (record.status >= 200 && record.status < 400) responseRecords.push(record);
      if (record.status >= 200 && record.status < 300 && isProjectNavigationApi(record.url)) {
        navigationResponsePromises.push((async () => {
          try {
            return { url: record.url, status: record.status, contentType: record.contentType, json: await response.json() };
          } catch {
            return undefined;
          }
        })());
      }
    };
    page.on("response", onResponse);
    const navigationReady = options?.waitForProjectNavigation !== false && new URL(url).hash.includes("/item/")
      ? page.waitForResponse((response) => response.status() === 200 && new URL(response.url()).pathname === "/api/project/images", { timeout: config.timeoutMs }).then((response) => response.finished()).catch(() => undefined)
      : Promise.resolve();
    try {
      // Reload the existing tab for same-document/hash routes so navigation APIs
      // are refreshed as well. The browser, context and tab remain the same.
      const current = new URL(page.url());
      const target = new URL(url);
      if (current.origin === target.origin && current.pathname === target.pathname && current.search === target.search) {
        await page.goto("about:blank", { timeout: config.timeoutMs });
      }
      const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: config.timeoutMs });
      if (response && response.status() >= 400) {
        throw new McpError("PAGE_LOAD_FAILED", `蓝湖页面返回 HTTP ${response.status()}。`, "确认当前账号有权限访问该页面。");
      }
      await page.waitForLoadState("networkidle", { timeout: Math.min(2_000, config.timeoutMs) }).catch(() => undefined);
      await navigationReady;
      const apiResponses = (await Promise.all(navigationResponsePromises)).filter((item): item is ApiJsonResponse => item !== undefined);
      const data = await readPageData(page, config, responseRecords, apiResponses);
      let released = false;
      return {
        ...data,
        listElements: (limit, offset) => listElements(page, config.timeoutMs, limit, offset),
        inspectElement: (input) => inspectElement(page, input, config.timeoutMs),
        screenshot: (fullPage) => page.screenshot({ type: "png", fullPage }),
        close: async () => {
          if (released) return;
          released = true;
          page.off("response", onResponse);
          release();
        },
      };
    } catch (error) {
      page.off("response", onResponse);
      await page.close().catch(() => undefined);
      if (sharedPage === page) sharedPage = undefined;
      release();
      if (error instanceof McpError) throw error;
      throw new McpError("PAGE_LOAD_FAILED", "蓝湖页面加载失败。", "确认 URL、网络和登录态后重试。", error instanceof Error ? error.message : undefined);
    }
  };

  const requestAsset = async (rawUrl: string, referer: string): Promise<AssetRequestResult> => {
    const url = assertTrustedAssetUrl(rawUrl).toString();
    assertTrustedPageUrl(referer);
    await ensure();
    let response: APIResponse;
    try {
      response = await context!.request.get(url, {
        headers: { referer },
        timeout: config.timeoutMs,
      });
    } catch (error) {
      throw new McpError("DOWNLOAD_FAILED", "资源请求失败。", "确认资源仍可访问后重试。", error instanceof Error ? error.message : undefined);
    }
    try {
      const headers = response.headers();
      const rawLength = headers["content-length"];
      const contentLength = rawLength && /^\d+$/.test(rawLength) ? Number(rawLength) : undefined;
      if (contentLength !== undefined && contentLength > config.maxDownloadBytes) {
        throw new McpError("DOWNLOAD_TOO_LARGE", "资源超过单文件大小限制。", "选择较小的资源或提高 LANHU_MAX_DOWNLOAD_BYTES。");
      }
      return { status: response.status(), contentType: headers["content-type"], contentLength, body: await response.body() };
    } finally { await response.dispose(); }
  };

  const close = async (): Promise<void> => {
    await startup?.catch(() => undefined);
    await context?.close().catch(() => undefined);
    await browser?.close().catch(() => undefined);
    context = undefined;
    browser = undefined;
    sharedPage = undefined;
  };

  return { ensure, openPage, requestAsset, close };
}

export async function runAuth(config: AppConfig): Promise<void> {
  mkdirSync(config.storageStatePath.replace(/[\\/][^\\/]+$/, ""), { recursive: true });
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({ viewport: config.viewport });
  const page = await context.newPage();
  try {
    await page.goto("https://lanhuapp.com/web/#/user/login", { waitUntil: "domcontentloaded", timeout: config.timeoutMs });
    console.error("请在打开的浏览器窗口中完成蓝湖登录，完成后回到终端按 Enter。登录态只保存到本地 .auth/storage-state.json。");
    const readline = createInterface({ input: process.stdin, output: process.stderr });
    await readline.question("");
    readline.close();
    await context.storageState({ path: config.storageStatePath });
    console.error(`蓝湖登录态已保存到 ${config.storageStatePath}`);
  } finally {
    await context.close();
    await browser.close();
  }
}
