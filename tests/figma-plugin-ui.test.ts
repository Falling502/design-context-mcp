// Real Chromium UI/loopback test with a simulated Figma main thread.
// This is not live-file acceptance; it exercises the shipped desktop HTML.
import { chromium, type Browser, type Page, type Frame } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { runInNewContext } from "node:vm";
import { startFigmaBridge } from "../src/figma-bridge-server.js";
import { createFigmaBridgeClient } from "../src/figma-bridge-client.js";
import { loadConfig } from "../src/config.js";

let browser: Browser;
const cleanups: Array<() => Promise<unknown>> = [];
beforeAll(async () => {
  const executablePath = [process.env.FIGMA_TEST_BROWSER_PATH, chromium.executablePath(), "C:/Program Files/Google/Chrome/Application/chrome.exe"].find(path => path && existsSync(path));
  browser = await chromium.launch({ headless: true, executablePath });
});
afterAll(async () => { await browser?.close(); });
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function fixture(options: { delayMainThread?: number; respond?: boolean; restrictedFileKey?: boolean } = {}) {
  const folder = await mkdtemp(join(tmpdir(), "figma-ui-test-"));
  cleanups.push(() => rm(folder, { recursive: true, force: true }));
  const token = randomBytes(32).toString("hex");
  const bridge = await startFigmaBridge({ port: 0, token, heartbeatMs: 50 });
  cleanups.push(() => bridge.close());
  const credentials = join(folder, "bridge.json");
  await writeFile(credentials, JSON.stringify({ port: bridge.port, token }));
  await cp(new URL("../figma-plugin/", import.meta.url), join(folder, "figma-plugin"), { recursive: true });
  const client = createFigmaBridgeClient(loadConfig({ LANHU_PROJECT_ROOT: folder, FIGMA_BRIDGE_CONFIG_FILE: credentials }));
  await client.preparePlugin();
  const html = await readFile(join(folder, ".lanhu", "figma-plugin", "ui.html"), "utf8");
  const page = await browser.newPage();
  cleanups.push(() => page.close());
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  let frame: Frame | undefined;
  const waiting: any[] = [];
  const relay = async (message: unknown) => {
    if (!frame) { waiting.push(message); return; }
    await frame.evaluate(message => {
      // Native/plugin relays do not guarantee a WindowProxy source.
      window.dispatchEvent(new MessageEvent("message", { data: { pluginMessage: message }, source: null }));
    }, message).catch(() => undefined);
  };
  const figma: any = {
    fileKey: "ui-test-file", root: { id: "0:0", type: "DOCUMENT", name: "UI test file", children: [] },
    loadAllPagesAsync: async () => undefined, on: () => undefined, off: () => undefined,
    showUI: () => undefined,
    getNodeByIdAsync: async (id: string) => ({ id, type: "TEXT", name: "Title", characters: "Exact text" }),
    ui: { postMessage: (message: unknown) => { void relay(message); } },
  };
  if (options.restrictedFileKey) Object.defineProperty(figma, "fileKey", { get() { throw new Error("fileKey is restricted"); } });
  let ready = !options.delayMainThread;
  await page.exposeFunction("sendToPlugin", (message: unknown) => {
    if (ready && options.respond !== false) void figma.ui.onmessage?.(message);
  });
  await page.setContent('<iframe id="plugin"></iframe><script>window.addEventListener("message", event => {if (event.data.pluginMessage) window.sendToPlugin(event.data.pluginMessage);});</script>');
  frame = page.frames()[1];
  runInNewContext(await readFile(join(folder, "figma-plugin", "design-context", "code.js"), "utf8"), { figma, __html__: "" });
  await frame.setContent(html);
  for (const message of waiting.splice(0)) await relay(message);
  if (options.delayMainThread) setTimeout(() => { ready = true; }, options.delayMainThread);
  return { page, frame, errors, client, figma };
}

describe("shipped Figma desktop plugin UI", () => {
  it("connects through native-style null-source messages and completes a node read", async () => {
    const f = await fixture();
    await expect.poll(() => f.frame.locator("#status").innerText(), { timeout: 4000 }).toMatch(/已连接本机 MCP/);
    expect((await f.client.ensure()).files[0].fileKey).toBe("ui-test-file");
    const result = await f.client.command("ui-test-file", "GET_NODE", { nodeId: "1:2" });
    expect(result.node.characters).toBe("Exact text");
    await expect.poll(async () => (await f.client.ensure()).files[0]?.heartbeats?.applicationPongs).toBeGreaterThan(0);
    expect(f.errors).toEqual([]);
    await f.frame.evaluate(() => window.dispatchEvent(new MessageEvent("message", { data: { pluginMessage: { type: "IDENTITY_ERROR", uiSession: "wrong-session", error: "Unsolicited error" } }, source: null })));
    expect(await f.frame.locator("#status").innerText()).toMatch(/已连接本机 MCP/);
  });

  it("retries initialization when the main-thread handler was not ready for the first UI message", async () => {
    const f = await fixture({ delayMainThread: 150 });
    await expect.poll(() => f.frame.locator("#status").innerText(), { timeout: 4000 }).toMatch(/已连接本机 MCP/);
    expect(f.errors).toEqual([]);
  });

  it("replaces a silent initialization wait with a visible error and retry control", async () => {
    const f = await fixture({ respond: false });
    await expect.poll(() => f.frame.locator("#status").innerText(), { timeout: 4500 }).toMatch(/未收到.*响应/);
    expect(await f.frame.locator("#retry").isVisible()).toBe(true);
    expect((await f.client.ensure()).files).toEqual([]);
  });

  it("allows explicit file confirmation when Figma restricts the fileKey getter", async () => {
    const f = await fixture({ restrictedFileKey: true });
    await expect.poll(() => f.frame.locator("#status").innerText()).toMatch(/请确认当前文件链接/);
    expect((await f.client.ensure()).files).toEqual([]);
    await f.frame.locator("#url").fill("https://www.figma.com/design/ui-test-file/Test");
    await f.frame.locator("#confirm").click();
    await expect.poll(() => f.frame.locator("#status").innerText()).toMatch(/已连接本机 MCP/);
    expect((await f.client.ensure()).files[0].identitySource).toBe("user-confirmed");
    expect((await f.client.command("ui-test-file", "GET_NODE", { nodeId: "1:2" })).node.characters).toBe("Exact text");
    expect(f.errors).toEqual([]);
  });
});
