import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { createImplementationBrowser, assertImplementationUrl } from "../src/implementation-browser.js";
import { auditImplementation, buildImplementationGuide } from "../src/implementation-guide.js";
import { createMcpServer } from "../src/server.js";
import { loadConfig } from "../src/config.js";

const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const close of cleanups.splice(0).reverse()) await close(); });
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="orange"/></svg>';
async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), "visual-check-")); cleanups.push(() => rm(directory, { recursive: true, force: true }));
  const server = createServer((req, res) => {
    if (req.url === "/icon.svg") { res.writeHead(200, { "Content-Type": "image/svg+xml" }); res.end(svg); return; }
    if (req.url === "/bad.svg") { res.writeHead(200, { "Content-Type": "image/svg+xml" }); res.end("<html>bad mime</html>"); return; }
    if (req.url?.includes("missing")) { res.writeHead(404); res.end("missing"); return; }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    const bad = req.url?.includes("bad");
    res.end(`<!doctype html><html><style>
      * {box-sizing:border-box} body{margin:0;background:#fff;font-family:Arial,sans-serif}
      /* design-node: 1:2; role: heading; layout: normal flow */
      #title {font-family:${bad ? "MissingVisualFont,serif" : "Arial,sans-serif"};font-size:${bad ? 30 : 24}px;font-weight:400;margin:20px}
      .card{margin:20px;padding:16px;display:flex;gap:12px;background:#eee;border-radius:12px}
      .icon{width:20px;height:20px;background:url(/icon.svg)}
      .card::before{content:"";display:block;width:20px;height:20px;background:url(/${bad ? "missing" : "icon"}.svg)}
      </style><main><h1 id="title" data-design-node-id="1:2">Visual test</h1><article class="card"><span class="icon"></span><p>内容 Details</p><img src="/${bad ? "bad" : "icon"}.svg" width="20" height="20"></article></main></html>`);
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  cleanups.push(() => new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve())));
  const url = `http://127.0.0.1:${(server.address() as any).port}`;
  const config = loadConfig({ LANHU_PROJECT_ROOT: directory, LANHU_TIMEOUT_MS: "5000" });
  const browser = createImplementationBrowser(config); cleanups.push(() => browser.close());
  return { url, directory, config, browser };
}
describe("real Chromium visual checks", () => {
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
});
