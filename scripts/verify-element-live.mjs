import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createBrowserManager } from "../dist/browser.js";
import { loadConfig } from "../dist/config.js";
import { createMcpServer } from "../dist/server.js";

const url = process.argv[2] || process.env.LANHU_TEST_PAGE_URL;
assert(url, "Pass a real Lanhu design detail URL or set LANHU_TEST_PAGE_URL.");
const layerId = process.env.LANHU_TEST_LAYER_ID || "5";
const secondLayerId = process.env.LANHU_TEST_SECOND_LAYER_ID || "14";
const config = loadConfig();
const output = resolve(config.projectRoot, ".lanhu/acceptance", `elements-${new Date().toISOString().replace(/[:.]/g, "-")}`);
await mkdir(output, { recursive: true });
const browserUsage = { launches: 0, contexts: 0, tabs: 0, screenshots: 0 };
const originalLaunch = chromium.launch.bind(chromium);
chromium.launch = async (...args) => {
  browserUsage.launches++;
  const browser = await originalLaunch(...args);
  const originalContext = browser.newContext.bind(browser);
  browser.newContext = async (...args) => {
    browserUsage.contexts++;
    const context = await originalContext(...args);
    const originalPage = context.newPage.bind(context);
    context.newPage = async (...args) => {
      browserUsage.tabs++;
      const page = await originalPage(...args);
      page.screenshot = async () => { browserUsage.screenshots++; throw new Error("Screenshot substitution forbidden."); };
      return page;
    };
    return context;
  };
  return browser;
};
const manager = createBrowserManager(config);
const server = createMcpServer({ config, manager });
const client = new Client({ name: "lanhu-element-acceptance", version: "1.0.0" });
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
const call = async (name, args) => {
  const result = await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000 });
  assert(!result.isError, result.content[0].text);
  assert(result.content.every(item => item.type === "text"), "Inspection must not return screenshot/image content.");
  return JSON.parse(result.content[0].text);
};
try {
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const names = (await client.listTools()).tools.map(tool => tool.name);
  assert(names.includes("lanhu_inspect_element"));
  assert(names.includes("lanhu_list_elements"));
  const catalog = await call("lanhu_list_elements", { url, limit: 1000 });
  assert(catalog.total > 0);
  const selected = catalog.elements.find(element => element.layerId === layerId);
  assert(selected, `Layer ${layerId} not found.`);
  await writeFile(resolve(output, "catalog.json"), JSON.stringify(catalog, null, 2));
  console.log(JSON.stringify({ stage: "catalog", layers: catalog.total }));
  const inspection = await call("lanhu_inspect_element", { url, layerId, copyFields: ["width", "fontSize", "letterSpacing", "lineHeight", "content", "color"] });
  assert.equal(inspection.layerId, layerId);
  assert.equal(inspection.source, "lanhu-annotation-panel");
  assert.equal(inspection.typography.fontSize.unit, "px");
  assert(inspection.typography.fontFamily);
  assert.equal(inspection.copyChecks.length, 6);
  assert(inspection.copyChecks.every(check => check.verified && check.copiedValue.replace(/\r\n/g, "\n") === check.panelValue.replace(/\r\n/g, "\n")));
  await writeFile(resolve(output, "inspection.json"), JSON.stringify(inspection, null, 2));
  console.log(JSON.stringify({ stage: "inspection", layerId, typography: inspection.typography, copyChecks: inspection.copyChecks.length }));
  const second = await call("lanhu_inspect_element", { url, layerId: secondLayerId });
  assert.equal(second.layerId, secondLayerId);
  assert.notEqual(second.typography.content, inspection.typography.content);
  await writeFile(resolve(output, "second-layer.json"), JSON.stringify(second, null, 2));
  const point = { x: selected.bounds.x + selected.bounds.width / 2, y: selected.bounds.y + Math.min(selected.bounds.height / 2, 12) };
  assert(point.y < catalog.viewport.height && point.x < catalog.viewport.width, "Target must be visible for viewport-coordinate verification.");
  const byPoint = await call("lanhu_inspect_element", { url, point });
  assert.equal(byPoint.layerId, layerId);
  assert.deepEqual(byPoint.typography, inspection.typography);
  const missing = await client.callTool({ name: "lanhu_inspect_element", arguments: { url, layerId: "missing-layer" } }, undefined, { timeout: 120_000 });
  assert(missing.isError);
  assert.equal(JSON.parse(missing.content[0].text).code, "ELEMENT_NOT_FOUND");
  assert.deepEqual(browserUsage, { launches: 1, contexts: 1, tabs: 1, screenshots: 0 });
  const report = {
    checkedAt: new Date().toISOString(), url, layerId, secondLayerId,
    catalogLayers: catalog.total, verifiedCopies: inspection.copyChecks.length,
    nodeIdSelection: true, coordinateSelection: true, differentLayerSelection: true,
    missingLayerRejected: true, browserUsage, warnings: inspection.warnings,
  };
  await writeFile(resolve(output, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, report: resolve(output, "report.json") }));
} finally {
  await client.close();
  await server.close();
  await manager.close();
  chromium.launch = originalLaunch;
}
