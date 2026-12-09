import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerVisualTools } from "../src/visual-tools.js";
import { createImplementationBrowser, assertImplementationUrl } from "../src/implementation-browser.js";
import { auditImplementation, buildImplementationGuide } from "../src/implementation-guide.js";
import { createMcpServer } from "../src/server.js";
import { loadConfig } from "../src/config.js";
import { createHash } from "node:crypto";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="orange"/></svg>';
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "visual-check-")); cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const server = createServer((req, res) => {
    if (req.url === "/icon.svg") { res.writeHead(200, { "Content-Type": "image/svg+xml" }); res.end(svg); return; }
    if (req.url === "/bad.svg") { res.writeHead(200, { "Content-Type": "image/svg+xml" }); res.end("<html>bad mime</html>"); return; }
    if (req.url === "/bad.woff2") { res.writeHead(200, { "Content-Type": "font/woff2" }); res.end("wOF2truncated-invalid-font"); return; }
    if (req.url?.includes("missing")) { res.writeHead(404); res.end("missing"); return; }
    if (req.url === "/text-lines") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end('<!doctype html><style>body{margin:0;font:20px/30px Arial}h2{margin:0;font:inherit}small{font-size:14px}</style><h2 id="title" data-design-node-id="1:2"><span>Visual</span> <small>test</small><br><span>Second line</span><span hidden>Hidden reserve</span></h2>'); return;
    }
    if (req.url === "/bad-font") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end('<!doctype html><style>@font-face{font-family:BrokenOriginal;src:url(/bad.woff2)}#title{font:20px BrokenOriginal,Arial}</style><h2 id="title" data-design-node-id="1:2">Visual test</h2>'); return;
    }
    if (req.url === "/mapped-icon") {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end('<!doctype html><style>body{margin:0}/* design-node: icon:1; role: icon; layout: card corner */.icon{display:inline-block;width:20px;height:20px}</style><span class="icon" data-design-node-id="icon:1"><img src="/icon.svg" width="20" height="20"></span>'); return;
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    const bad = req.url?.includes("bad");
    const mode = req.url || "";
    res.end(`<!doctype html><html><style>
      * {box-sizing:border-box} body{margin:0;background:#fff;font-family:Arial,sans-serif}
      /* design-node: 1:2; role: heading; layout: normal flow */
      #title {font-family:${bad ? "MissingVisualFont,serif" : "Arial,sans-serif"};font-size:${bad ? 30 : 24}px;font-weight:400;margin:20px}
      .card{margin:20px;padding:16px;display:flex;gap:12px;background:#eee${mode.includes("card-image") ? " url(/icon.svg) center/cover" : mode.includes("card-gradient") ? " linear-gradient(red, blue)" : ""};border-radius:12px;position:relative}
      .icon{width:20px;height:20px;background:url(/icon.svg)}
      .card::before{content:"";display:block;width:20px;height:20px;background:url(/${bad ? "missing" : "icon"}.svg)}
      </style><main><h1 id="title" data-design-node-id="1:2">Visual test</h1><article class="card" id="card"><span class="icon"></span><p>内容 Details</p><img src="/${bad ? "bad" : "icon"}.svg" width="20" height="20"></article></main></html>`);
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  cleanups.push(() => new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())));
  const url = `http://127.0.0.1:${(server.address() as any).port}`;
  const config = loadConfig({ LANHU_PROJECT_ROOT: directory, LANHU_TIMEOUT_MS: "5000" });
  const browser = createImplementationBrowser(config); cleanups.push(() => browser.close());
  return { url, directory, config, browser };
}
describe("real Chromium visual checks", () => {
  it("adds the same optional model review beside the fixed audit and never lets it clear hard failures", async () => {
    const f = await fixture();
    const baseline = await f.browser.capture({ url: f.url + "/card-image", width: 480, height: 320 });
    const referencePath = join(f.directory, "judge-reference.png"); await writeFile(referencePath, baseline.screenshot);
    let request: any;
    const judgeServer = createServer(async (req, res) => {
      const parts: Buffer[] = [];
      for await (const part of req) parts.push(Buffer.from(part));
      request = JSON.parse(Buffer.concat(parts).toString("utf8"));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ model: "fixed-reviewer", choices: [{ message: { content: JSON.stringify({ summary: "卡片背景被替换。", findings: [{ category: "imagery", severity: "high", description: "原图纹理缺失。" }] }) } }] }));
    });
    judgeServer.listen(0, "127.0.0.1"); await once(judgeServer, "listening");
    cleanups.push(() => new Promise<void>((resolve, reject) => judgeServer.close(e => e ? reject(e) : resolve())));
    const server = new McpServer({ name: "visual-judge-integration", version: "1" });
    const visual = registerVisualTools(server, { config: { ...f.config, visualJudgeEnabled: true, visualJudgeBaseUrl: `http://127.0.0.1:${(judgeServer.address() as any).port}/v1`, visualJudgeModel: "fixed-reviewer" }, manager: {} as any, loadReference: async () => { throw new Error("platform loading is not used with referencePath"); } });
    cleanups.push(async () => { await visual.close(); await server.close(); });
    const handler = (server as any)._registeredTools.design_compare_implementation.handler;
    const response = await handler({ referencePath, implementationUrl: f.url + "/card-gradient", viewport: { width: 480, height: 320 }, expectedElements: [{ selector: "#card", backgroundImages: [{ nodeId: "fixture:card", fillIndex: 0, sha256: "a".repeat(64), origin: "node-fill" }] }] }, {});
    const report = JSON.parse(response.content[0].text);
    expect(report.visualJudge).toMatchObject({ status: "completed", model: "fixed-reviewer", findings: [{ category: "imagery", severity: "high" }] });
    expect(report.status).toBe("failed");
    expect(report.styleAudit.issues.some((issue: any) => issue.code === "BACKGROUND_IMAGE_MISSING")).toBe(true);
    expect(request.messages[1].content.filter((part: any) => part.type === "image_url")).toHaveLength(1);
    expect(request.messages[1].content.find((part: any) => part.type === "text").text).toContain("变化区域");
    expect(request.temperature).toBe(0);
  }, 20000);

  it("keeps platform background requirements for explicit mappings and fails unavailable source bytes", async () => {
    const f = await fixture();
    const original = await f.browser.capture({ url: f.url + "/card-image", width: 480, height: 320 });
    const hash = "b".repeat(40), sourceUrl = `https://figma.com/fill.svg?hash=${hash}`;
    const node = { id: "card-node", name: "Card", type: "FRAME", fills: [{ type: "IMAGE", imageHash: hash, scaleMode: "FILL" }] };
    let status = 200, contentType = "image/svg+xml";
    const requestAsset = vi.fn(async () => ({ status, contentType, body: Buffer.from(svg) }));
    const server = new McpServer({ name: "background-integration", version: "1" });
    const visual = registerVisualTools(server, { config: f.config, manager: { requestAsset } as any, loadReference: async () => ({ body: original.screenshot, mimeType: "image/png", pageId: node.id, pageUrl: "https://www.figma.com/design/test/Test", sourceUrl: "https://figma.com/page.png", node, assets: [{ nodeId: node.id, url: sourceUrl, resourceRole: "image-fill", usage: "current-page" }], hiddenAssets: [] } as any) });
    cleanups.push(async () => { await visual.close(); await server.close(); });
    const handler = (server as any)._registeredTools.design_compare_implementation.handler;
    const input = { designUrl: "https://www.figma.com/design/test/Test", implementationUrl: f.url + "/card-image", viewport: { width: 480, height: 320 }, expectedElements: [{ selector: "#card", nodeId: node.id, backgroundImages: [] }] };
    const verified = JSON.parse((await handler(input, {})).content[0].text);
    expect(verified.status).toBe("passed");
    expect(verified.styleAudit.backgroundSourceChecks[0].sha256).toBe(createHash("sha256").update(svg).digest("hex"));
    expect(verified.styleAudit.checked[0].properties).toContain("backgroundImages");
    expect(requestAsset).toHaveBeenCalledTimes(1);
    status = 404;
    const unavailable = JSON.parse((await handler(input, {})).content[0].text);
    expect(unavailable.status).toBe("failed");
    expect(unavailable.resourceErrors.some((error: any) => error.sourceUrl === sourceUrl)).toBe(true);
    status = 200; contentType = "application/octet-stream";
    const invalidMime = JSON.parse((await handler(input, {})).content[0].text);
    expect(invalidMime.status).toBe("failed");
    expect(invalidMime.resourceErrors.some((error: any) => error.sourceUrl === sourceUrl)).toBe(true);
  }, 20000);

  it("automatically carries Figma vector assets into comparison and reports the mapped icon region", async () => {
    const f = await fixture();
    const original = await f.browser.capture({ url: f.url + "/mapped-icon", width: 480, height: 320 });
    const sourceUrl = "https://www.figma.com/design/test/icon.svg", hash = createHash("sha256").update(svg).digest("hex");
    const node = { id: "page:1", name: "Page", type: "FRAME", width: 480, height: 320, absoluteBoundingBox: { x: 0, y: 0, width: 480, height: 320 }, children: [{ id: "icon:1", name: "Card icon", type: "VECTOR", x: 0, y: 0, width: 20, height: 20, absoluteBoundingBox: { x: 0, y: 0, width: 20, height: 20 } }] };
    const asset: any = { id: "asset-icon", url: sourceUrl, sourceUrl, kind: "svg", mimeType: "image/svg+xml", bytes: Buffer.byteLength(svg), sha256: hash, source: "network", downloadable: true, nodeId: "icon:1", nodeName: "Card icon", nodeType: "VECTOR", ownVisible: true, effectiveVisible: true, usage: "current-page", hiddenReasons: [], resourceRole: "vector-export" };
    const server = new McpServer({ name: "vector-assets-integration", version: "1" });
    const visual = registerVisualTools(server, { config: f.config, manager: { requestAsset: async () => ({ status: 200, contentType: "image/svg+xml", body: Buffer.from(svg) }) } as any, loadReference: async () => ({ provider: "figma", body: original.screenshot, mimeType: "image/png", sourceUrl: "https://www.figma.com/design/test/page.png", pageUrl: "https://www.figma.com/design/test/Test?node-id=1-1", pageId: node.id, node, assets: [asset], hiddenAssets: [] } as any) });
    cleanups.push(async () => { await visual.close(); await server.close(); });
    const handler = (server as any)._registeredTools.design_compare_implementation.handler;
    const response = await handler({ designUrl: "https://www.figma.com/design/test/Test?node-id=1-1", implementationUrl: f.url + "/mapped-icon", viewport: { width: 480, height: 320 } }, {});
    const report = JSON.parse(response.content[0].text);
    expect(report.styleAudit.vectorSourceChecks).toContainEqual(expect.objectContaining({ nodeId: "icon:1", sha256: hash, verifiedFrom: "platform-download" }));
    expect(report.styleAudit.issues.some((issue: any) => ["VECTOR_ASSET_MISSING", "VECTOR_ASSET_MISMATCH", "VECTOR_ASSET_NODE_UNMAPPED"].includes(issue.code))).toBe(false);
    expect(report.regionAudit).toContainEqual(expect.objectContaining({ nodeId: "icon:1", status: "measured", implementationMapping: "exact-node" }));
    const unmapped = JSON.parse((await handler({ designUrl: "https://www.figma.com/design/test/Test?node-id=1-1", implementationUrl: f.url, viewport: { width: 480, height: 320 } }, {})).content[0].text);
    expect(unmapped.styleAudit.issues).toContainEqual(expect.objectContaining({ nodeId: "icon:1", code: "VECTOR_ASSET_NODE_UNMAPPED", severity: "error" }));
    expect(unmapped.regionAudit).toContainEqual(expect.objectContaining({ nodeId: "icon:1", status: "measured", implementationMapping: "reference-position-unmapped" }));
  }, 20000);
  it("rejects replacing card backgrounds with solid/gradient despite unrelated icons and verifies the original bytes", async () => {
    const f = await fixture();
    const required = [{ selector: "#card", backgroundImages: [{ nodeId: "card-node", fillIndex: 0, origin: "node-fill" as const, sha256: createHash("sha256").update(svg).digest("hex") }] }];
    for (const route of ["/card-solid", "/card-gradient"]) {
      const captured = await f.browser.capture({ url: f.url + route, width: 480, height: 320, selectors: ["#card"] });
      const checked = auditImplementation(captured.elements, required, captured.resources);
      expect(checked.issues.some(issue => issue.code === "BACKGROUND_IMAGE_MISSING")).toBe(true);
    }
    const captured = await f.browser.capture({ url: f.url + "/card-image", width: 480, height: 320, selectors: ["#card"] });
    expect(auditImplementation(captured.elements, required, captured.resources).passed).toBe(true);
    const wrong = [{ ...required[0], backgroundImages: [{ ...required[0].backgroundImages[0], sha256: "a".repeat(64) }] }];
    expect(auditImplementation(captured.elements, wrong, captured.resources).issues.some(issue => issue.code === "BACKGROUND_IMAGE_MISMATCH")).toBe(true);
    expect(captured.browserLaunches).toBe(1);
  }, 20000);
  it("reuses the browser and verifies pseudo background bytes, actual fonts and CSS annotation", async () => {
    const f = await fixture();
    const good = await f.browser.capture({ url: f.url, width: 480, height: 320 });
    expect(good.resources.every(r => r.status === "passed")).toBe(true);
    expect(good.resources.some(r => r.uses.some(use => use.kind === "backgroundImage::before"))).toBe(true);
    const heading = good.elements.find(e => e.nodeId === "1:2")!;
    expect(heading.actualFonts?.some(font => font.glyphCount > 0)).toBe(true);
    expect(heading.cssSources?.some(source => source.designComment?.includes("design-node: 1:2"))).toBe(true);
    const font = heading.actualFonts!.find(font => font.glyphCount > 0)!.familyName;
    expect(auditImplementation(good.elements, [{ nodeId: "1:2", fontFamily: font, fontSize: 24, letterSpacing: 0, color: "#000" }]).passed).toBe(true);
    const bad = await f.browser.capture({ url: f.url + "/?bad", width: 480, height: 320 });
    expect(bad.browserLaunches).toBe(1);
    expect(bad.resources.filter(r => r.status === "failed")).toHaveLength(2);
    expect(bad.brokenImages.length).toBe(1);
    expect(auditImplementation(bad.elements, [{ nodeId: "1:2", fontFamily: "MissingVisualFont", fontSize: 24 }]).issues.filter(issue => issue.severity === "error").length).toBeGreaterThanOrEqual(2);
  }, 20000);
  it("returns rendered text and line geometry for mapped nodes and catches missing text", async () => {
    const f = await fixture();
    const captured = await f.browser.capture({ url: f.url, width: 150, height: 320, selectors: ["#title"] });
    const heading = captured.elements.find(element => element.nodeId === "1:2")!;
    expect(heading.renderedText).toBe("Visual test");
    expect(heading.textLayout?.coordinateSpace).toBe("capture");
    expect(heading.textLayout?.lines.length).toBeGreaterThanOrEqual(1);
    expect(heading.textLayout?.lines.every(line => line.width > 0 && line.height > 0)).toBe(true);
    expect(auditImplementation(captured.elements, [{ nodeId: "1:2", text: "Missing content" }]).issues).toContainEqual(expect.objectContaining({ code: "TEXT_MISMATCH", severity: "error" }));
    expect(auditImplementation(captured.elements, [{ nodeId: "1:2", text: "Visual test" }]).issues.some(issue => issue.code === "TEXT_MISMATCH")).toBe(false);
    const split = await f.browser.capture({ url: f.url + "/text-lines", width: 300, height: 150 });
    const title = split.elements.find(element => element.nodeId === "1:2")!;
    expect(title.textLayout?.lines.map(line => line.text)).toEqual(["Visual test", "Second line"]);
    expect(title.actualFonts?.some(font => font.glyphCount > 0)).toBe(true);
    expect(auditImplementation(split.elements, [{ nodeId: "1:2", text: "Visual test\nSecond line" }]).issues.some(issue => issue.code === "TEXT_MISMATCH")).toBe(false);
    expect(title.textLayout?.truncated).toBe(false);
    expect(auditImplementation(split.elements, [{ nodeId: "1:2", text: "Visual test Second line" }]).textLayouts[0].lines).toHaveLength(2);
  }, 20000);
  it("reports decode failures even when document.fonts says loaded and HTTP200 succeeds", async () => {
    const f = await fixture();
    const captured = await f.browser.capture({ url: f.url + "/bad-font", width: 300, height: 150 });
    expect(captured.fontFaceStatus).toBe("loaded");
    expect(captured.fontFaces).toContainEqual(expect.objectContaining({ family: "BrokenOriginal", status: "error" }));
    expect(captured.fontDiagnostics.some(message => message.includes("FONT_DECODE_FAILED"))).toBe(true);
    expect(auditImplementation(captured.elements, [{ nodeId: "1:2", fontFamily: "BrokenOriginal" }]).passed).toBe(false);
    const referencePath = join(f.directory, "failed-font-reference.png"); await writeFile(referencePath, captured.screenshot);
    const server = createMcpServer({ config: f.config, manager: {} as any }); cleanups.push(() => server.close());
    const response = await (server as any)._registeredTools.design_compare_implementation.handler({ referencePath, implementationUrl: f.url + "/bad-font", viewport: { width: 300, height: 150 } }, {});
    const report = JSON.parse(response.content[0].text);
    expect(report.visualPassed).toBe(true);
    expect(report.status).toBe("failed");
    expect(report.resourceErrors.some((error: any) => error.code === "FONT_DECODE_FAILED")).toBe(true);
  }, 20000);
  it("reports node-bound visual regions and spatial hotspots for exact data-design-node-id mappings", async () => {
    const f = await fixture();
    const reference = await f.browser.capture({ url: f.url, width: 480, height: 320 });
    const root = { id: "design:root", name: "Page", type: "FRAME", absoluteBoundingBox: { x: 0, y: 0, width: 480, height: 320 }, children: [{ id: "1:2", name: "Title", type: "TEXT", characters: "Visual test", fontName: { family: "Arial", style: "Regular" }, fontSize: 24, fontWeight: 400, absoluteBoundingBox: { x: 20, y: 20, width: 200, height: 32 } }] };
    const server = new McpServer({ name: "visual-region-audit", version: "1" });
    const visual = registerVisualTools(server, { config: f.config, manager: {} as any, loadReference: async () => ({ body: reference.screenshot, mimeType: "image/png", pageId: root.id, pageUrl: "https://www.figma.com/design/test/Test", sourceUrl: "https://figma.com/page.png", node: root, assets: [], hiddenAssets: [] } as any) });
    cleanups.push(async () => { await visual.close(); await server.close(); });
    const handler = (server as any)._registeredTools.design_compare_implementation.handler;
    const response = await handler({ designUrl: "https://www.figma.com/design/test/Test", implementationUrl: f.url + "/?bad", viewport: { width: 480, height: 320 } }, {});
    const report = JSON.parse(response.content[0].text);
    expect(report.status).toBe("failed");
    expect(report.spatialHotspots.length).toBeGreaterThan(0);
    expect(report.regionAudit).toContainEqual(expect.objectContaining({ nodeId: "1:2", status: "measured", changedPixelRatio: expect.any(Number), geometryDelta: expect.any(Object) }));
    expect(report.regionAudit.find((region: any) => region.nodeId === "1:2").changedPixelRatio).toBeGreaterThan(0);
    expect((await readFile(report.files.viewer, "utf8"))).toContain("节点和图标视觉检查");
  }, 20000);
  it("returns MCP diff artifacts and rejects ambiguous/missing target inputs", async () => {
    const f = await fixture();
    const good = await f.browser.capture({ url: f.url, width: 480, height: 320 });
    const referencePath = join(f.directory, "reference.png"); await writeFile(referencePath, good.screenshot);
    const server = createMcpServer({ config: f.config, manager: {} as any }); cleanups.push(() => server.close());
    const handler = (server as any)._registeredTools.design_compare_implementation.handler;
    const response = await handler({ referencePath, implementationUrl: f.url + "/?bad", expectedElements: [{ nodeId: "1:2", fontSize: 24, fontFamily: "Arial" }] }, {});
    expect(response.isError).not.toBe(true);
    const report = JSON.parse(response.content[0].text);
    expect(report.status).toBe("failed");
    expect(report.resourceErrors.length).toBeGreaterThan(0);
    expect(report.styleAudit.issues.some((issue: any) => issue.code === "STYLE_MISMATCH")).toBe(true);
    expect(report.thresholds.minSimilarity).toBe(95);
    expect(await readFile(report.files.reference)).toEqual(good.screenshot);
    expect((await readFile(report.files.viewer, "utf8"))).toContain("差异热图");
    expect(response.content.filter((c: any) => c.type === "image")).toHaveLength(3);
    const missing = await handler({ referencePath, implementationUrl: f.url, selector: ".does-not-exist" }, {});
    expect(missing.isError).toBe(true);
    const ambiguous = await handler({ referencePath, designUrl: "https://www.figma.com/design/file/test", implementationUrl: f.url }, {});
    expect(ambiguous.isError).toBe(true);
    expect(() => assertImplementationUrl("file:///etc/passwd")).toThrow();
  }, 20000);
  it("keeps design hierarchy as traceability data and provides explicit CSS comments and layout guidance", () => {
    const guide = buildImplementationGuide({ id: "1:1", name: "Card", type: "FRAME", layoutMode: "VERTICAL", children: [{ id: "1:2", name: "Title", type: "TEXT", characters: "hello", fontName: { family: "Arial" }, fontSize: 24 }, { id: "1:3", type: "RECTANGLE", name: "Reserve", visible: false }] });
    expect(guide.nodes).toHaveLength(3);
    expect(guide.nodes[0].suggestion).toContain("Flex column");
    expect(guide.nodes[1].expected.fontFamily).toBe("Arial");
    expect(guide.nodes[1].comment).toContain("design-node: 1:2");
    expect(guide.nodes[2].usage).toBe("hidden-reserve");
    expect(guide.rules.some(rule => rule.includes("不等于必须新增 DOM"))).toBe(true);
    const dormant = buildImplementationGuide({ id: "1:9", name: "Normal flow", type: "FRAME", layoutMode: "NONE", itemSpacing: 99, paddingLeft: 80 });
    expect(dormant.nodes[0].expected.gap).toBeUndefined();
    expect(dormant.nodes[0].expected.paddingLeft).toBeUndefined();
    const icon = buildImplementationGuide({ id: "1:10", name: "Vector", type: "VECTOR", fills: [{ type: "SOLID", color: { r: 1, g: 0, b: 0 } }] });
    expect(icon.nodes[0].expected.backgroundColor).toBeUndefined();
  });

  it("gives each visible vector node its exact asset and reports missing, replaced, or displaced card icons", () => {
    const sha = createHash("sha256").update(svg).digest("hex");
    const sourceUrl = "https://figma.com/export/icon:1.svg";
    const asset = { id: "asset-icon", url: sourceUrl, sourceUrl, kind: "svg" as const, mimeType: "image/svg+xml", bytes: Buffer.byteLength(svg), sha256: sha, source: "network" as const, downloadable: true, nodeId: "icon:1", nodeName: "Edit icon", nodeType: "VECTOR", ownVisible: true, effectiveVisible: true, usage: "current-page" as const, hiddenReasons: [], resourceRole: "vector-export" as const };
    const guide = buildImplementationGuide({ id: "page:1", name: "Page", type: "FRAME", width: 100, height: 100, absoluteBoundingBox: { x: 0, y: 0, width: 100, height: 100 }, children: [{ id: "icon:1", name: "Edit icon", type: "VECTOR", x: 70, y: 10, width: 20, height: 20, absoluteBoundingBox: { x: 70, y: 10, width: 20, height: 20 } }] }, undefined, [asset]);
    const expected = guide.nodes[1].expected;
    expect(expected.vectorAssets).toEqual([{ nodeId: "icon:1", sourceUrl, sha256: sha, bytes: Buffer.byteLength(svg), mimeType: "image/svg+xml" }]);
    expect(guide.nodes[1].suggestion).toContain("官方导出图");
    expect(guide.nodes[1].suggestion).toContain('data-design-node-id="icon:1"');

    const element: any = { selector: '[data-design-node-id="icon:1"]', nodeId: "icon:1", tag: "span", text: "", depth: 0, childCount: 1, rect: { x: 70, y: 10, width: 20, height: 20 }, style: { position: "static", backgroundColor: "rgba(0, 0, 0, 0)" }, cssSources: [{ selector: ".icon", designComment: "/* design-node: icon:1; role: icon; layout: card corner */" }] };
    const matching: any = [{ url: "/icon.svg", status: "passed", mimeType: "image/svg+xml", bytes: Buffer.byteLength(svg), sha256: sha, uses: [{ url: "/icon.svg", kind: "image", selector: "img", nodeId: "icon:1" }] }];
    expect(auditImplementation([element], [expected], matching).passed).toBe(true);
    const officialPng = { ...asset, id: "raster-icon", url: sourceUrl.replace(".svg", ".png"), sourceUrl: sourceUrl.replace(".svg", ".png"), kind: "image" as const, resourceRole: "vector-raster-export" as const, mimeType: "image/png", sha256: "f".repeat(64) };
    const alternatives = buildImplementationGuide({ id: "icon:1", name: "Layered icon", type: "VECTOR", width: 20, height: 20 }, undefined, [asset, officialPng]).nodes[0].expected;
    expect(alternatives.vectorAssets).toHaveLength(2);
    expect(buildImplementationGuide({ id: "icon:1", name: "Layered icon", type: "VECTOR", width: 20, height: 20 }, undefined, [asset, officialPng]).nodes[0].suggestion).toContain("优先用官方 PNG");
    expect(auditImplementation([], [alternatives]).issues.filter(issue => issue.code === "VECTOR_ASSET_NODE_UNMAPPED")).toHaveLength(1);
    expect(auditImplementation([element], [{ ...alternatives, referenceBounds: element.rect }], matching).passed).toBe(true);
    expect(auditImplementation([element], [{ ...alternatives, referenceBounds: element.rect }], [{ ...matching[0], sha256: officialPng.sha256, mimeType: "image/png" }]).passed).toBe(true);
    expect(auditImplementation([element], [expected], []).issues).toContainEqual(expect.objectContaining({ code: "VECTOR_ASSET_MISSING", severity: "error", nodeId: "icon:1" }));
    expect(auditImplementation([element], [expected], [{ ...matching[0], sha256: "0".repeat(64) }]).issues).toContainEqual(expect.objectContaining({ code: "VECTOR_ASSET_MISMATCH", severity: "error" }));
    expect(auditImplementation([{ ...element, rect: { ...element.rect, x: 64 } }], [expected], matching).issues).toContainEqual(expect.objectContaining({ code: "VECTOR_NODE_BOUNDS_MISMATCH", severity: "error" }));
    expect(auditImplementation([], [expected]).issues).toContainEqual(expect.objectContaining({ code: "VECTOR_ASSET_NODE_UNMAPPED", severity: "error", nodeId: "icon:1" }));
  });
});
