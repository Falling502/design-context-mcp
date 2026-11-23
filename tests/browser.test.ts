import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, request, type Browser } from "playwright";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createBrowserManager, isProjectNavigationApi } from "../src/browser.js";
import { loadConfig } from "../src/config.js";

const temporaryDirectories: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function browserFixture() {
  const root = await mkdtemp(join(tmpdir(), "lanhu-browser-test-"));
  temporaryDirectories.push(root);
  const storageStatePath = join(root, "session.json");
  await writeFile(storageStatePath, JSON.stringify({ cookies: [], origins: [] }));
  const config = { ...loadConfig({ LANHU_PROJECT_ROOT: root }), storageStatePath };
  let currentUrl = "about:blank";
  let connected = true;
  let closed = false;
  const listeners = new Set<unknown>();
  const page = {
    isClosed: () => closed,
    setViewportSize: vi.fn(async () => undefined),
    viewportSize: () => config.viewport,
    url: () => currentUrl,
    on: vi.fn((_event, listener) => { listeners.add(listener); }),
    off: vi.fn((_event, listener) => { listeners.delete(listener); }),
    goto: vi.fn(async (url: string) => { currentUrl = url; return { status: () => 200 }; }),
    waitForLoadState: vi.fn(async () => undefined),
    waitForResponse: vi.fn(async () => ({ finished: async () => undefined })),
    content: async () => "<body>project</body>",
    title: async () => "project",
    locator: () => ({ innerText: async () => "project", evaluateAll: async () => [] }),
    evaluate: async () => [],
    close: vi.fn(async () => { closed = true; }),
  };
  const assetResponse = {
    headers: () => ({ "content-type": "image/png" }), status: () => 200,
    body: async () => Buffer.from("asset"), dispose: vi.fn(async () => undefined),
  };
  const context = {
    newPage: vi.fn(async () => { closed = false; return page; }),
    request: { get: vi.fn(async () => assetResponse) },
    close: vi.fn(async () => undefined),
  };
  const browser = {
    isConnected: () => connected,
    newContext: vi.fn(async () => context),
    close: vi.fn(async () => undefined),
  };
  const launch = vi.spyOn(chromium, "launch").mockImplementation(async () => {
    connected = true;
    return browser as unknown as Browser;
  });
  return { root, manager: createBrowserManager(config), page, context, browser, launch, listeners, assetResponse, setUrl: (url: string) => { currentUrl = url; },
    disconnect: () => { connected = false; } };
}

describe("BrowserManager", () => {
  it("recognizes only the three project navigation APIs", () => {
    expect(isProjectNavigationApi("https://lanhuapp.com/api/project/images?project_id=p")).toBe(true);
    expect(isProjectNavigationApi("https://lanhuapp.com/api/account/user_profile")).toBe(false);
  });

  it("reports an actionable error when storage state is absent", async () => {
    const manager = createBrowserManager({
      projectRoot: "D:/MCP/lanhu-mcp/.worktrees/lanhu-mcp-implementation",
      storageStatePath: "D:/missing/lanhu-storage-state.json",
      downloadDir: "D:/tmp/lanhu-downloads",
      headless: true,
      timeoutMs: 1000,
      maxDownloadBytes: 1024,
      viewport: { width: 1440, height: 900 },
    });
    await expect(manager.ensure()).rejects.toMatchObject({ code: "AUTH_REQUIRED" });
  });

  it("honors the API cooldown without reopening the retired Figma browser channel", async () => {
    const fixture = await browserFixture();
    const root = await mkdtemp(join(tmpdir(), "lanhu-figma-fallback-"));
    temporaryDirectories.push(root);
    const figmaState = join(root, "figma.json");
    await writeFile(figmaState, JSON.stringify({ cookies: [], origins: [] }));
    const config = { ...loadConfig({ LANHU_PROJECT_ROOT: root, FIGMA_TRANSPORT: "api", FIGMA_ACCESS_TOKEN: "test-only-token", FIGMA_STORAGE_STATE: figmaState }), storageStatePath: fixture.manager ? join(root, "missing.json") : figmaState };
    const apiResponse = { status: () => 429, headers: () => ({ "retry-after": "3600" }), json: async () => ({}), dispose: vi.fn(async () => undefined) };
    const apiContext = { get: vi.fn(async () => apiResponse), dispose: vi.fn(async () => undefined) };
    vi.spyOn(request, "newContext").mockResolvedValue(apiContext as any);
    const manager = createBrowserManager(config);
    const url = "https://www.figma.com/design/file-key/Coffee?node-id=1-2";
    await expect(manager.openPage(url)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE", message: expect.stringContaining("速率限制") });
    await expect(manager.openPage(url)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    expect(apiContext.get).toHaveBeenCalledTimes(1);
    expect(fixture.launch).not.toHaveBeenCalled();
    expect(fixture.page.goto).not.toHaveBeenCalled();
    await manager.close();
  });

  it("does not fall back to the generic session when a platform path was explicitly configured", async () => {
    const fixture = await browserFixture();
    const missing = join(fixture.root, "missing-figma.json");
    const config = { ...loadConfig({ LANHU_PROJECT_ROOT: fixture.root, FIGMA_TRANSPORT: "api", LANHU_STORAGE_STATE: join(fixture.root, "session.json"), FIGMA_STORAGE_STATE: missing, FIGMA_ACCESS_TOKEN: "test-only-token" }) };
    const apiResponse = { status: () => 429, headers: () => ({ "retry-after": "3600" }), json: async () => ({}), dispose: vi.fn(async () => undefined) };
    const apiContext = { get: vi.fn(async () => apiResponse), dispose: vi.fn(async () => undefined) };
    vi.spyOn(request, "newContext").mockResolvedValue(apiContext as any);
    const manager = createBrowserManager(config);
    await expect(manager.openPage("https://www.figma.com/design/file-key/Coffee?node-id=1-2")).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    expect(fixture.launch).not.toHaveBeenCalled();
    await manager.close();
  });

  it("does not reopen the Figma browser channel when no API credential is configured", async () => {
    const fixture = await browserFixture();
    const settings = loadConfig({ LANHU_PROJECT_ROOT: fixture.root, FIGMA_TRANSPORT: "api", FIGMA_STORAGE_STATE: join(fixture.root, "session.json") });
    const manager = createBrowserManager(settings);
    await expect(manager.openPage("https://www.figma.com/design/file-key/Test?node-id=1-2")).rejects.toMatchObject({ code: "AUTH_REQUIRED", recovery: expect.stringContaining("403") });
    expect(fixture.launch).not.toHaveBeenCalled();
    expect(fixture.page.goto).not.toHaveBeenCalled();
    await manager.close();
  });

  it("reuses one browser, session and tab across page reads and downloads", async () => {
    const fixture = await browserFixture();
    const { manager, page, context, launch, browser, listeners } = fixture;
    const url = "https://lanhuapp.com/web/#/project";
    await Promise.all([manager.ensure(), manager.ensure(), manager.requestAsset("https://lanhuapp.com/image.png", url)]);
    const first = await manager.openPage(url);
    expect(listeners.size).toBe(1);
    await first.close();
    expect(listeners.size).toBe(0);
    const second = await manager.openPage(url);
    await second.close();
    expect(launch).toHaveBeenCalledTimes(1);
    expect(browser.newContext).toHaveBeenCalledTimes(1);
    expect(context.newPage).toHaveBeenCalledTimes(1);
    expect(page.goto.mock.calls.map(([target]) => target)).toEqual([url]);
    expect(page.close).not.toHaveBeenCalled();
    expect(fixture.assetResponse.dispose).toHaveBeenCalledTimes(1);
    await manager.close();
    expect(context.close).toHaveBeenCalledTimes(1);
    expect(browser.close).toHaveBeenCalledTimes(1);
  });

  it("reuses captured project navigation data when the shared tab emits no second response", async () => {
    const { manager, page, context, listeners, setUrl } = await browserFixture();
    const url = "https://lanhuapp.com/web/#/item/project/stage?pid=project-1";
    const navigationResponse = {
      url: () => "https://lanhuapp.com/api/project/images?project_id=project-1",
      status: () => 200,
      headers: () => ({ "content-type": "application/json" }),
      json: async () => ({ project_id: "project-1", images: [] }),
      finished: async () => undefined,
    };
    page.waitForResponse.mockResolvedValue(navigationResponse);
    page.goto.mockImplementationOnce(async (target: string) => {
      setUrl(target);
      for (const listener of listeners) (listener as (response: unknown) => void)(navigationResponse);
      return { status: () => 200 };
    });
    const first = await manager.openPage(url);
    expect(first.apiResponses).toHaveLength(1);
    await first.close();

    const second = await manager.openPage(url);
    expect(second.apiResponses).toEqual(first.apiResponses);
    await second.close();
    expect(context.newPage).toHaveBeenCalledTimes(1);
    await manager.close();
  });

  it("queues page readers until their lease is released, including duplicate close calls", async () => {
    const { manager, page, context } = await browserFixture();
    const first = await manager.openPage("https://lanhuapp.com/web/#/first");
    const secondPending = manager.openPage("https://lanhuapp.com/web/#/second");
    await Promise.resolve();
    expect(page.goto).toHaveBeenCalledTimes(1);
    await first.close();
    const second = await secondPending;
    const thirdPending = manager.openPage("https://lanhuapp.com/web/#/third");
    await first.close();
    await Promise.resolve();
    expect(page.url()).toContain("/second");
    await second.close();
    const third = await thirdPending;
    expect(page.url()).toContain("/third");
    await third.close();
    expect(context.newPage).toHaveBeenCalledTimes(1);
    await manager.close();
  });

  it("releases a failed read and replaces the broken tab", async () => {
    const { manager, page, context, listeners } = await browserFixture();
    page.goto.mockRejectedValueOnce(new Error("connection interrupted"));
    await expect(manager.openPage("https://lanhuapp.com/web/#/first")).rejects.toMatchObject({ code: "PAGE_LOAD_FAILED" });
    expect(page.close).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(0);
    const recovered = await manager.openPage("https://lanhuapp.com/web/#/second");
    await recovered.close();
    expect(context.newPage).toHaveBeenCalledTimes(2);
    await manager.close();
  });

  it("restarts a disconnected browser on the next read", async () => {
    const { manager, launch, disconnect } = await browserFixture();
    const first = await manager.openPage("https://lanhuapp.com/web/#/first");
    await first.close();
    disconnect();
    const second = await manager.openPage("https://lanhuapp.com/web/#/second");
    await second.close();
    expect(launch).toHaveBeenCalledTimes(2);
    await manager.close();
  });

  it("waits for the replacement session before downloading after a disconnect", async () => {
    const { manager, browser, context, disconnect } = await browserFixture();
    await manager.ensure();
    disconnect();
    let resolveContext!: (value: typeof context) => void;
    browser.newContext.mockImplementationOnce(() => new Promise((resolve) => { resolveContext = resolve; }));
    const restarting = manager.ensure();
    await vi.waitFor(() => expect(browser.newContext).toHaveBeenCalledTimes(2));
    const download = manager.requestAsset("https://lanhuapp.com/image.png", "https://lanhuapp.com/web/");
    await Promise.resolve();
    expect(context.request.get).not.toHaveBeenCalled();
    resolveContext(context);
    await Promise.all([restarting, download]);
    expect(context.request.get).toHaveBeenCalledTimes(1);
    await manager.close();
  });
});
