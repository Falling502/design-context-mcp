import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { createBrowserManager } from "../dist/browser.js";
import { loadConfig } from "../dist/config.js";
import { createMcpServer } from "../dist/server.js";

const url = process.env.LANHU_TEST_PAGE_URL;
assert(url, "Set LANHU_TEST_PAGE_URL to a real Lanhu project URL after saving its browser session.");
const base = loadConfig();
const output = resolve(base.projectRoot, ".lanhu/acceptance", `lanhu-${new Date().toISOString().replace(/[:.]/g, "-")}`);
const config = { ...base, flowDir: resolve(output, "flows"), downloadDir: resolve(output, "originals") };
await mkdir(output, { recursive: true });
const browserUsage = { launches: 0, contexts: 0, tabs: 0 };
const launchBrowser = chromium.launch.bind(chromium);
chromium.launch = async (...args) => {
  browserUsage.launches++;
  const browser = await launchBrowser(...args);
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...options) => {
    browserUsage.contexts++;
    const context = await newContext(...options);
    const newPage = context.newPage.bind(context);
    context.newPage = async (...pageOptions) => { browserUsage.tabs++; return newPage(...pageOptions); };
    return context;
  };
  return browser;
};
const manager = createBrowserManager(config);
const openPage = manager.openPage.bind(manager);
let screenshotCalls = 0;
manager.openPage = async (...args) => {
  const page = await openPage(...args);
  page.screenshot = async () => { screenshotCalls++; throw new Error("Screenshots are forbidden in original-image verification."); };
  return page;
};
const server = createMcpServer({ config, manager });
const call = async (name, args) => {
  const result = await server._registeredTools[name].handler(args, {});
  assert(!result.isError, result.content[0].text);
  return { result, data: JSON.parse(result.content[0].text) };
};
try {
  const { data: sidebar } = await call("lanhu_list_sidebar", { url, includeThumbnails: true, includeEmptyGroups: true });
  assert(sidebar.pages.length >= 3, "This flow acceptance requires at least three real pages.");
  assert.equal(sidebar.thumbnailChecks.length, sidebar.pages.length);
  await writeFile(resolve(output, "sidebar.json"), JSON.stringify(sidebar, null, 2));
  console.log(JSON.stringify({ stage: "extraction", pages: sidebar.pages.length, verifiedOriginals: sidebar.thumbnailChecks.length }));
  const downloads = [];
  let next = 0;
  let failed = false;
  const outcomes = await Promise.allSettled(Array.from({ length: 4 }, async () => {
    while (!failed) {
      const index = next++;
      if (index >= sidebar.pages.length) return;
      const page = sidebar.pages[index];
      try {
        const { data: asset } = await call("lanhu_download_asset", { pageUrl: url, assetUrl: page.thumbnailUrl, filename: `${page.id}.png` });
        const bytes = await readFile(asset.path);
        const digest = createHash("sha256").update(bytes).digest("hex");
        assert.equal(asset.sha256, digest);
        assert.equal(sidebar.thumbnailChecks[index].sha256, digest);
        assert.equal(sidebar.thumbnailChecks[index].sourceUrl, asset.sourceUrl);
        downloads[index] = { pageId: page.id, ...asset };
      } catch (error) { failed = true; throw error; }
    }
  }));
  for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;
  await writeFile(resolve(output, "downloads.json"), JSON.stringify(downloads, null, 2));
  console.log(JSON.stringify({ stage: "downloads", verifiedFiles: downloads.length }));
  const pages = sidebar.pages.slice(0, 3);
  await call("lanhu_connect_pages", { projectUrl: url, fromPageId: pages[0].id, toPageId: pages[1].id, label: "测试跳转", description: "原图连线验收，不代表正式业务逻辑。" });
  const { result, data: flow } = await call("lanhu_connect_pages", { projectUrl: url, fromPageId: pages[1].id, toPageId: pages[2].id, label: "继续", description: "验证增加连线后保留三个原图节点。" });
  assert.equal(flow.nodes.length, 3);
  assert.equal(flow.thumbnails.length, 3);
  for (const thumbnail of flow.thumbnails) {
    const asset = downloads.find((item) => item.pageId === thumbnail.pageId);
    assert(asset);
    assert.equal(thumbnail.sha256, asset.sha256);
    assert.equal(result.content[thumbnail.contentIndex].data, (await readFile(asset.path)).toString("base64"));
  }
  const svg = Buffer.from(result.content[flow.canvas.contentIndex].data, "base64").toString("utf8");
  assert.equal((svg.match(/<image /g) || []).length, 3);
  assert.equal((svg.match(/marker-end=/g) || []).length, 2);
  const canvas = resolve(output, "flow.svg");
  await writeFile(canvas, svg);
  await call("lanhu_get_flow", { projectUrl: url, includeSidebar: true, pageIds: pages.map((page) => page.id) });
  const { data: context } = await call("lanhu_get_flow_context", { projectUrl: url, includeSidebar: false });
  assert(context.mermaid.includes("flowchart LR"));
  assert.equal(context.edges.length, 2);
  assert.equal(screenshotCalls, 0);
  assert.deepEqual(browserUsage, { launches: 1, contexts: 1, tabs: 1 });
  const report = { checkedAt: new Date().toISOString(), provider: "lanhu", extractedOriginals: sidebar.thumbnailChecks.length, downloadedFiles: downloads.length, flowNodes: flow.nodes.length, flowEdges: context.edges.length, screenshotCalls, browserUsage, canvas };
  await writeFile(resolve(output, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, report: resolve(output, "report.json") }));
} finally {
  chromium.launch = launchBrowser;
  await manager.close();
  await server.close();
}
