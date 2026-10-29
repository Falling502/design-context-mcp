import { existsSync, mkdirSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { chromium, request, type APIRequestContext, type APIResponse, type Browser, type BrowserContext, type Page, type Response } from "playwright";
import type { AppConfig } from "./config.js";
import { McpError } from "./errors.js";
import { assertTrustedAssetUrl, assertTrustedDesignPageUrl } from "./security.js";
import type { ApiJsonResponse, AssetResponseRecord, PageLink } from "./types.js";
import { assertProviderUrl, detectProvider, isProviderNavigationApi, navigationWaitUntil, normalizeProviderUrl } from "./providers/registry.js";
import { createFigmaApiClient } from "./providers/figma-api.js";
import { inspectElement, inspectElements, listElements, type CopyField, type ElementTarget } from "./element-inspector.js";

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
  assetMimeTypes?: Record<string, string>;
  listElements(limit?: number, offset?: number): ReturnType<typeof listElements>;
  inspectElement(input: ElementTarget): ReturnType<typeof inspectElement>;
  inspectElements(layerIds: string[], copyFields?: CopyField[]): ReturnType<typeof inspectElements>;
  screenshot(fullPage: boolean): Promise<Buffer>;
  close(): Promise<void>;
}

export interface BrowserManager {
  ensure(url?: string): Promise<void>;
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

function figmaFileKey(rawUrl: string): string | undefined {
  try {
    return new URL(rawUrl).pathname.match(/\/design\/([^/]+)/)?.[1];
  } catch {
    return undefined;
  }
}

async function readPageData(page: Page, config: AppConfig, responses: AssetResponseRecord[], apiResponses: ApiJsonResponse[]): Promise<Omit<LoadedPage, "screenshot" | "close" | "listElements" | "inspectElement" | "inspectElements">> {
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
  const contexts = new Map<string, BrowserContext>();
  const sharedPages = new Map<string, Page>();
  const navigationApiCache = new Map<string, ApiJsonResponse[]>();
  let ensureQueue = Promise.resolve();
  let pageQueue = Promise.resolve();
  let apiContext: Promise<APIRequestContext> | undefined;
  const getApiContext = (): Promise<APIRequestContext> => apiContext ||= request.newContext();
  const figmaApi = createFigmaApiClient(config, getApiContext);

  const storageStateFor = (rawUrl?: string): string => {
    const provider = rawUrl ? detectProvider(rawUrl) : undefined;
    if (provider === "figma") {
      const candidate = config.figmaStorageStatePath || config.storageStatePath;
      return config.figmaStorageStateConfigured || existsSync(candidate) ? candidate : config.storageStatePath;
    }
    if (provider === "mockplus") {
      const candidate = config.mockplusStorageStatePath || config.storageStatePath;
      return config.mockplusStorageStateConfigured || existsSync(candidate) ? candidate : config.storageStatePath;
    }
    return config.storageStatePath;
  };

  const ensure = async (rawUrl?: string, forceBrowser = false): Promise<void> => {
    if (!forceBrowser && rawUrl && detectProvider(rawUrl) === "figma" && figmaApi.available()) return;
    const storageStatePath = storageStateFor(rawUrl);
    if (!existsSync(storageStatePath)) {
      throw new McpError("AUTH_REQUIRED", "没有找到设计平台登录态。", "先运行 npm run auth 完成浏览器登录并保存对应平台会话。");
    }
    const previous = ensureQueue;
    let release!: () => void;
    ensureQueue = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      if (browser && !browser.isConnected()) {
        await Promise.all([...contexts.values()].map((context) => context.close().catch(() => undefined)));
        contexts.clear();
        sharedPages.clear();
        navigationApiCache.clear();
        browser = undefined;
      }
      if (contexts.has(storageStatePath)) return;
      const executablePath = config.browserExecutablePath || chromium.executablePath();
      const launchOptions: Parameters<typeof chromium.launch>[0] = { headless: config.headless };
      if (executablePath && existsSync(executablePath)) launchOptions.executablePath = executablePath;
      browser ||= await chromium.launch(launchOptions);
      contexts.set(storageStatePath, await browser.newContext({
        storageState: storageStatePath,
        viewport: config.viewport,
      }));
    } catch (error) {
      await browser?.close().catch(() => undefined);
      browser = undefined;
      contexts.clear();
      sharedPages.clear();
      navigationApiCache.clear();
      throw new McpError("BROWSER_UNAVAILABLE", "无法启动 Chromium 浏览器。", "运行 npx playwright install chromium 后重试。", error instanceof Error ? error.message : undefined);
    } finally { release(); }
  };

  const openPage = async (rawUrl: string, options?: BrowserPageOptions): Promise<LoadedPage> => {
    const provider = detectProvider(rawUrl);
    if (!provider) throw new McpError("INVALID_URL", "页面 URL 不属于支持的设计平台。", "请传入 Lanhu、Figma 或 Mockplus 的 HTTPS 页面链接。");
    const url = normalizeProviderUrl(provider, rawUrl).toString();
    if (provider === "figma" && figmaApi.available()) {
      try {
        return await figmaApi.openPage(url, options?.viewport);
      } catch (error) {
        // The official API is preferred, but a rate-limited or unavailable API
        // must not prevent a user who already logged in through the browser
        // from reading the same file. Keep semantic errors such as a missing
        // node on the API path so they remain actionable and deterministic.
        const fallbackState = storageStateFor(url);
        const canUseBrowser = error instanceof McpError
          && ["PROVIDER_UNAVAILABLE", "AUTH_REQUIRED"].includes(error.code)
          && existsSync(fallbackState);
        if (!canUseBrowser) {
          if (config.figmaStorageStateConfigured && !existsSync(fallbackState)) {
            throw new McpError("AUTH_REQUIRED", "Figma API 不可用，且显式配置的浏览器登录态不存在。", "检查 FIGMA_STORAGE_STATE 路径，或先运行 npm run auth 保存 Figma 会话。", fallbackState);
          }
          throw error;
        }
      }
    }
    const storageStatePath = storageStateFor(url);
    const previous = pageQueue;
    let release!: () => void;
    pageQueue = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    let page: Page;
    try {
      await ensure(url, provider === "figma" && figmaApi.available());
      page = sharedPages.get(storageStatePath)!;
      if (!page || page.isClosed()) {
        page = await contexts.get(storageStatePath)!.newPage();
        sharedPages.set(storageStatePath, page);
      }
      await page.setViewportSize(options?.viewport || config.viewport);
    } catch (error) { release(); throw error; }
    const responseRecords: AssetResponseRecord[] = [];
    const navigationResponsePromises: Promise<ApiJsonResponse | undefined>[] = [];
    // Element inspection and page reads can arrive as separate MCP calls. The
    // shared tab already contains the requested document in that case, so a
    // second navigation only adds network latency and can disturb the active
    // annotation selection. Navigate only when this tab is on a different URL.
    const alreadyLoaded = page.url() === url;
    const onResponse = (response: Response) => {
      const record = responseRecord(response);
      if (record.status >= 200 && record.status < 400) responseRecords.push(record);
      if (record.status >= 200 && record.status < 300 && isProviderNavigationApi(record.url) && record.contentType?.toLowerCase().includes("json")) {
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
    // Navigation JSON can arrive after the editor shell. Wait for the actual
    // page-tree response instead of sampling an incomplete list after 2 seconds.
    const needsNavigation = provider === "lanhu" ? new URL(url).hash.includes("/item/")
      : provider === "mockplus" && /\/app\/[^/]+\/design/.test(new URL(url).pathname);
    const navigationReady = alreadyLoaded || options?.waitForProjectNavigation === false || !needsNavigation ? Promise.resolve() : page.waitForResponse((response) => {
      const path = new URL(response.url()).pathname;
      return response.status() === 200 && (provider === "lanhu"
        ? path === "/api/project/images"
        : /^\/api\/v1\/app\/module\/[^/]+\/design$/.test(path));
    }, { timeout: config.timeoutMs }).then((response) => response.finished()).catch(() => undefined);
    try {
      if (!alreadyLoaded) {
        const response = await page.goto(url, { waitUntil: navigationWaitUntil(provider), timeout: config.timeoutMs });
        if (response && response.status() >= 400) {
          throw new McpError("PAGE_LOAD_FAILED", `设计平台页面返回 HTTP ${response.status()}。`, "确认当前账号有权限访问该页面，必要时为该平台保存独立登录态。");
        }
        await page.waitForLoadState("networkidle", { timeout: Math.min(2_000, config.timeoutMs) }).catch(() => undefined);
        await navigationReady;
      }
      const capturedApiResponses = (await Promise.all(navigationResponsePromises)).filter((item): item is ApiJsonResponse => item !== undefined);
      const navigationCacheKey = `${storageStatePath}:${provider}:${url}`;
      if (capturedApiResponses.length > 0) navigationApiCache.set(navigationCacheKey, capturedApiResponses);
      const apiResponses = capturedApiResponses.length > 0
        ? capturedApiResponses
        : navigationApiCache.get(navigationCacheKey) || [];
      if (provider === "figma") {
        const fileKey = figmaFileKey(url);
        if (fileKey) {
          try {
            const metadataUrl = new URL(`/api/files/${encodeURIComponent(fileKey)}`, url).toString();
            const metadataResponse = await contexts.get(storageStateFor(url))!.request.get(metadataUrl, { timeout: config.timeoutMs });
            if (metadataResponse.status() >= 200 && metadataResponse.status() < 300) {
              apiResponses.push({ url: metadataUrl, status: metadataResponse.status(), contentType: metadataResponse.headers()["content-type"], json: await metadataResponse.json() });
            }
          } catch {
            // Figma's metadata endpoint is optional; the page and asset probes can still continue.
          }
        }
      }
      const data = await readPageData(page, config, responseRecords, apiResponses);
      let released = false;
      return {
        ...data,
        listElements: (limit, offset) => listElements(page, config.timeoutMs, limit, offset),
        inspectElement: (input) => inspectElement(page, input, config.timeoutMs),
        inspectElements: (layerIds, copyFields) => inspectElements(page, layerIds, config.timeoutMs, copyFields),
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
      if (sharedPages.get(storageStatePath) === page) sharedPages.delete(storageStatePath);
      release();
      if (error instanceof McpError) throw error;
      throw new McpError("PAGE_LOAD_FAILED", "设计平台页面加载失败。", "确认 URL、网络和登录态后重试。", error instanceof Error ? error.message : undefined);
    }
  };

  const requestAsset = async (rawUrl: string, referer: string): Promise<AssetRequestResult> => {
    const url = assertTrustedAssetUrl(rawUrl).toString();
    const provider = detectProvider(referer);
    if (!provider) throw new McpError("INVALID_URL", "资源来源页面不属于支持的设计平台。", "请传入 Lanhu、Figma 或 Mockplus 页面链接。");
    assertProviderUrl(provider, referer);
    await ensure(referer);
    let response: APIResponse;
    try {
      // If a Figma page fell back to the logged-in browser, keep its cookies
      // for CDN requests too. Pure API mode has no browser context and uses
      // the token-free API request context as before.
      const browserRequest = contexts.get(storageStateFor(referer))?.request;
      const context = browserRequest || (provider === "figma" && figmaApi.available() ? await getApiContext() : undefined);
      if (!context) throw new Error("设计平台资源请求上下文不可用");
      response = await context.get(url, {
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
    await Promise.all([...contexts.values()].map((item) => item.close().catch(() => undefined)));
    contexts.clear();
    sharedPages.clear();
    navigationApiCache.clear();
    await browser?.close().catch(() => undefined);
    browser = undefined;
    if (apiContext) await (await apiContext).dispose();
    apiContext = undefined;
    figmaApi.clear();
  };

  return { ensure, openPage, requestAsset, close };
}

export async function runAuth(config: AppConfig): Promise<void> {
  const loginUrl = process.env.DESIGN_AUTH_URL || "https://lanhuapp.com/web/#/user/login";
  const storagePath = process.env.DESIGN_AUTH_STORAGE_STATE || config.storageStatePath;
  assertTrustedDesignPageUrl(loginUrl);
  mkdirSync(storagePath.replace(/[\\/][^\\/]+$/, ""), { recursive: true });
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({ viewport: config.viewport });
  const page = await context.newPage();
  try {
    await page.goto(loginUrl, { waitUntil: "domcontentloaded", timeout: config.timeoutMs });
    console.error(`请在打开的浏览器窗口中完成设计平台登录，完成后回到终端按 Enter。登录态只保存到本地 ${storagePath}。`);
    const readline = createInterface({ input: process.stdin, output: process.stderr });
    await readline.question("");
    readline.close();
    await context.storageState({ path: storagePath });
    console.error(`设计平台登录态已保存到 ${storagePath}`);
  } finally {
    await context.close();
    await browser.close();
  }
}
