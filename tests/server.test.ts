import { describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMcpServer } from "../src/server.js";
import { readFlow } from "../src/flow-store.js";
import { McpError } from "../src/errors.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jq1sAAAAASUVORK5CYII=", "base64");

const fakePage = {
  title: "Demo",
  url: "https://lanhuapp.com/web/#/item/demo/page-42",
  html: "<main>Demo</main>",
  text: "Demo",
  links: [],
  viewport: { width: 1440, height: 900 },
  performanceUrls: [],
  responses: [],
  apiResponses: [
    { url: "https://lanhuapp.com/api/project/project_sectors?project_id=project-1", status: 200, json: { data: { sectors: [{ id: "g", name: "流程", images: ["page-a", "page-b"] }] } } },
    { url: "https://lanhuapp.com/api/project/images?project_id=project-1", status: 200, json: { data: { name: "Demo", images: [
      { id: "page-a", name: "首页", url: "https://alipic.lanhuapp.com/a.png" },
      { id: "page-b", name: "审核", url: "https://alipic.lanhuapp.com/b.png" },
    ] } } },
    { url: "https://lanhuapp.com/api/project/multi_info?project_id=project-1", status: 200, json: { result: { id: "project-1", team_id: "team-1", name: "Demo" } } },
  ],
  screenshot: async () => Buffer.from([137, 80, 78, 71]),
  close: async () => undefined,
};

describe("MCP server", () => {
  it("routes element selection and copy checks through the leased tab without screenshots", async () => {
    const payload = { source: "lanhu-annotation-panel", layerId: "5", typography: { fontSize: { value: 12, unit: "px" } } };
    const inspectElement = vi.fn(async () => payload);
    const close = vi.fn(async () => undefined);
    const screenshot = vi.fn();
    const openPage = vi.fn(async () => ({ ...fakePage, inspectElement, close, screenshot }));
    const server = createMcpServer({ manager: { openPage } as any });
    const handler = (server as any)._registeredTools.lanhu_inspect_element.handler;
    const result = await handler({ url: fakePage.url, layerId: "5", copyFields: ["fontSize"] }, {});
    expect(JSON.parse(result.content[0].text)).toEqual(payload);
    expect(openPage).toHaveBeenCalledWith(fakePage.url, { waitForProjectNavigation: false });
    expect(inspectElement).toHaveBeenCalledWith({ layerId: "5", point: undefined, copyFields: ["fontSize"] });
    expect(close).toHaveBeenCalledTimes(1);
    expect(screenshot).not.toHaveBeenCalled();
  });

  it("rejects ambiguous element selection before opening a browser and releases failed inspections", async () => {
    const close = vi.fn(async () => undefined);
    const openPage = vi.fn(async () => ({ ...fakePage, close, inspectElement: async () => { throw new McpError("ELEMENT_NOT_FOUND", "missing", "list again"); } }));
    const server = createMcpServer({ manager: { openPage } as any });
    const handler = (server as any)._registeredTools.lanhu_inspect_element.handler;
    const invalid = await handler({ url: fakePage.url, layerId: "5", point: { x: 10, y: 10 } }, {});
    expect(invalid.isError).toBe(true);
    expect(JSON.parse(invalid.content[0].text).code).toBe("ELEMENT_INVALID");
    expect(openPage).not.toHaveBeenCalled();
    const missing = await handler({ url: fakePage.url, layerId: "missing" }, {});
    expect(missing.isError).toBe(true);
    expect(JSON.parse(missing.content[0].text).code).toBe("ELEMENT_NOT_FOUND");
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("passes element catalog pagination through to the browser", async () => {
    const listElements = vi.fn(async () => ({ total: 3, elements: [{ layerId: "14" }] }));
    const close = vi.fn(async () => undefined);
    const server = createMcpServer({ manager: { openPage: async () => ({ ...fakePage, listElements, close }) } as any });
    const result = await (server as any)._registeredTools.lanhu_list_elements.handler({ url: fakePage.url, limit: 1, offset: 1 }, {});
    expect(JSON.parse(result.content[0].text).elements).toEqual([{ layerId: "14" }]);
    expect(listElements).toHaveBeenCalledWith(1, 1);
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("registers the page and asset tools", () => {
    const server = createMcpServer({
      manager: {} as any,
    });
    const names = Object.keys((server as any)._registeredTools);
    expect(names).toEqual(expect.arrayContaining([
      "lanhu_read_page", "lanhu_capture_page", "lanhu_list_assets",
      "lanhu_download_asset", "lanhu_open_page", "lanhu_list_projects", "lanhu_list_pages",
      "lanhu_list_sidebar", "lanhu_connect_pages", "lanhu_get_flow", "lanhu_get_flow_context",
      "lanhu_open_flow_editor",
      "lanhu_list_elements", "lanhu_inspect_element",
    ]));
  });

  it("lists sidebar pages and persists a local connection", async () => {
    const flowDir = await mkdtemp(join(tmpdir(), "lanhu-mcp-server-flow-"));
    try {
      const server = createMcpServer({
        config: { projectRoot: flowDir, storageStatePath: "missing", downloadDir: flowDir, flowDir, headless: true, timeoutMs: 1000, maxDownloadBytes: 1000, viewport: { width: 1440, height: 900 } },
        manager: { openPage: async () => fakePage, requestAsset: async () => ({ status: 200, contentType: "image/png", body: png }) } as any,
      });
      const sidebarResult = await (server as any)._registeredTools.lanhu_list_sidebar.handler({ url: "https://lanhuapp.com/web/#/item/project/stage?pid=project-1" }, {});
      const sidebar = JSON.parse(sidebarResult.content[0].text);
      expect(sidebar.pages).toHaveLength(2);
      expect(sidebar.thumbnailChecks).toHaveLength(2);
      expect(sidebar.thumbnailChecks[0]).toMatchObject({ pageId: "page-a", sourceUrl: "https://alipic.lanhuapp.com/a.png", sha256: createHash("sha256").update(png).digest("hex"), bytes: png.length });
      const connectResult = await (server as any)._registeredTools.lanhu_connect_pages.handler({ projectUrl: fakePage.url, fromPageId: "page-a", toPageId: "page-b", label: "提交", description: "校验后进入审核" }, {});
      const connected = JSON.parse(connectResult.content[0].text);
      expect(connected.nodes).toHaveLength(2);
      expect(connected.edge.label).toBe("提交");
      const contextResult = await (server as any)._registeredTools.lanhu_get_flow_context.handler({ projectUrl: fakePage.url, includeSidebar: true }, {});
      expect(JSON.parse(contextResult.content[0].text).mermaid).toContain("flowchart LR");
    } finally {
      await rm(flowDir, { recursive: true, force: true });
    }
  });

  it("returns thumbnail image blocks for both ends of a connection", async () => {
    const flowDir = await mkdtemp(join(tmpdir(), "lanhu-mcp-server-thumbnails-"));
    try {
      const thumbnail = png;
      const otherThumbnail = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><circle cx="16" cy="16" r="10"/></svg>');
      const screenshot = vi.fn();
      const requestAsset = vi.fn(async (url: string) => ({ status: 200, contentType: url.endsWith("a.png") ? "image/png" : "image/svg+xml", body: url.endsWith("a.png") ? thumbnail : otherThumbnail }));
      const server = createMcpServer({
        config: { projectRoot: flowDir, storageStatePath: "missing", downloadDir: flowDir, flowDir, headless: true, timeoutMs: 1000, maxDownloadBytes: 1000, viewport: { width: 1440, height: 900 } },
        manager: {
          openPage: async () => ({ ...fakePage, screenshot }),
          requestAsset,
        } as any,
      });
      const result = await (server as any)._registeredTools.lanhu_connect_pages.handler({ projectUrl: fakePage.url, fromPageId: "page-a", toPageId: "page-b", label: "提交" }, {});
      const payload = JSON.parse(result.content[0].text);
      const images = result.content.filter((item: any) => item.type === "image");
      expect(payload.thumbnails).toEqual(expect.arrayContaining([
        expect.objectContaining({ pageId: "page-a", name: "首页", source: "thumbnail-url", sourceUrl: "https://alipic.lanhuapp.com/a.png", sha256: createHash("sha256").update(thumbnail).digest("hex") }),
        expect.objectContaining({ pageId: "page-b", name: "审核", source: "thumbnail-url", sourceUrl: "https://alipic.lanhuapp.com/b.png", sha256: createHash("sha256").update(otherThumbnail).digest("hex") }),
      ]));
      expect(payload.canvas).toMatchObject({ contentIndex: 3 });
      expect(images).toHaveLength(3);
      expect(images[0].data).toBe(thumbnail.toString("base64"));
      expect(images[1].data).toBe(otherThumbnail.toString("base64"));
      expect(images[2].mimeType).toBe("image/svg+xml");
      expect(Buffer.from(images[2].data, "base64").toString("utf8")).toContain("<svg");
      expect(requestAsset.mock.calls.map(([url]) => url)).toEqual(["https://alipic.lanhuapp.com/a.png", "https://alipic.lanhuapp.com/b.png"]);
      expect(screenshot).not.toHaveBeenCalled();
    } finally {
      await rm(flowDir, { recursive: true, force: true });
    }
  });

  it("returns a PNG image content block for capture", async () => {
    const server = createMcpServer({
      manager: { openPage: async () => fakePage },
    } as any);
    const tool = (server as any)._registeredTools.lanhu_capture_page;
    const result = await tool.handler({ url: fakePage.url }, {});
    expect(result.content.some((item: any) => item.type === "image" && item.mimeType === "image/png")).toBe(true);
  });

  it("rejects a missing original image during sidebar extraction and creates no flow", async () => {
    const flowDir = await mkdtemp(join(tmpdir(), "lanhu-mcp-extraction-missing-"));
    try {
      const screenshot = vi.fn();
      const missingPage = { ...fakePage, screenshot, apiResponses: fakePage.apiResponses.map((response) => ({ ...response, json: structuredClone(response.json) })) };
      const imageResponse = missingPage.apiResponses.find((response) => response.url.includes("/api/project/images"))!;
      delete (imageResponse.json as any).data.images[1].url;
      const server = createMcpServer({
        config: { projectRoot: flowDir, storageStatePath: "missing", downloadDir: flowDir, flowDir, headless: true, timeoutMs: 1000, maxDownloadBytes: 1000, viewport: { width: 1440, height: 900 } },
        manager: { openPage: async () => missingPage, requestAsset: async () => ({ status: 200, contentType: "image/png", body: png }) } as any,
      });
      const result = await (server as any)._registeredTools.lanhu_list_sidebar.handler({ url: fakePage.url }, {});
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.content[0].text)).toMatchObject({ code: "THUMBNAIL_UNAVAILABLE" });
      expect(JSON.parse(result.content[0].text).pages).toBeUndefined();
      expect(result.content).toHaveLength(1);
      expect(screenshot).not.toHaveBeenCalled();
      expect(await readdir(flowDir)).toEqual([]);
    } finally { await rm(flowDir, { recursive: true, force: true }); }
  });

  it("keeps all connected original image nodes on the canvas when extending a flow", async () => {
    const flowDir = await mkdtemp(join(tmpdir(), "lanhu-mcp-three-nodes-"));
    try {
      const screenshot = vi.fn();
      const threePages = { ...fakePage, screenshot, apiResponses: fakePage.apiResponses.map((response) => ({ ...response, json: structuredClone(response.json) })) };
      const images = (threePages.apiResponses.find((response) => response.url.includes("/api/project/images"))!.json as any).data.images;
      images.push({ id: "page-c", name: "结果", url: "https://alipic.lanhuapp.com/c.png" });
      const server = createMcpServer({
        config: { projectRoot: flowDir, storageStatePath: "missing", downloadDir: flowDir, flowDir, headless: true, timeoutMs: 1000, maxDownloadBytes: 1000, viewport: { width: 1440, height: 900 } },
        manager: { openPage: async () => threePages, requestAsset: async () => ({ status: 200, contentType: "image/png", body: png }) } as any,
      });
      const handler = (server as any)._registeredTools.lanhu_connect_pages.handler;
      await handler({ projectUrl: fakePage.url, fromPageId: "page-a", toPageId: "page-b" }, {});
      const result = await handler({ projectUrl: fakePage.url, fromPageId: "page-b", toPageId: "page-c", condition: "审核通过", description: "展示结果" }, {});
      expect(result.isError).not.toBe(true);
      const payload = JSON.parse(result.content[0].text);
      expect(payload.thumbnails.map((thumbnail: any) => thumbnail.pageId)).toEqual(["page-a", "page-b", "page-c"]);
      expect(result.content.filter((item: any) => item.type === "image")).toHaveLength(4);
      const svg = Buffer.from(result.content[payload.canvas.contentIndex].data, "base64").toString("utf8");
      expect(svg.match(/<image /g)).toHaveLength(3);
      expect(svg.match(/marker-end=/g)).toHaveLength(2);
      expect(screenshot).not.toHaveBeenCalled();
    } finally { await rm(flowDir, { recursive: true, force: true }); }
  });

  it.each([
    ["HTTP error", { status: 403, contentType: "image/png", body: png }],
    ["empty image", { status: 200, contentType: "image/png", body: Buffer.alloc(0) }],
    ["login page", { status: 200, contentType: "text/html", body: Buffer.from("<html>Login</html>") }],
    ["missing content type", { status: 200, body: png }],
    ["HTML advertised as image", { status: 200, contentType: "image/png", body: Buffer.from("<html>Login</html>") }],
    ["network failure", new Error("connection reset")],
  ])("rejects %s at the second node and leaves the existing flow unchanged", async (_name, response) => {
    const flowDir = await mkdtemp(join(tmpdir(), "lanhu-mcp-strict-flow-"));
    try {
      const screenshot = vi.fn();
      let failing = false;
      const server = createMcpServer({
        config: { projectRoot: flowDir, storageStatePath: "missing", downloadDir: flowDir, flowDir, headless: true, timeoutMs: 1000, maxDownloadBytes: 1000, viewport: { width: 1440, height: 900 } },
        manager: {
          openPage: async () => ({ ...fakePage, screenshot }),
          requestAsset: async (url: string) => {
            if (failing && url.endsWith("b.png")) {
              if (response instanceof Error) throw response;
              return response;
            }
            return { status: 200, contentType: "image/png", body: png };
          },
        } as any,
      });
      const handler = (server as any)._registeredTools.lanhu_connect_pages.handler;
      const args = { projectUrl: fakePage.url, fromPageId: "page-a", toPageId: "page-b", label: "original" };
      const saved = await handler(args, {});
      expect(saved.isError).not.toBe(true);
      const path = JSON.parse(saved.content[0].text).path;
      const original = await readFile(path, "utf8");
      failing = true;
      const extracted = await (server as any)._registeredTools.lanhu_list_sidebar.handler({ url: fakePage.url }, {});
      expect(extracted.isError).toBe(true);
      expect(JSON.parse(extracted.content[0].text).code).toBe("THUMBNAIL_UNAVAILABLE");
      expect(JSON.parse(extracted.content[0].text).pages).toBeUndefined();
      const result = await handler({ ...args, label: "must not persist" }, {});
      expect(result.isError).toBe(true);
      expect(JSON.parse(result.content[0].text).code).toBe("THUMBNAIL_UNAVAILABLE");
      expect(result.content).toHaveLength(1);
      expect(await readFile(path, "utf8")).toBe(original);
      expect(screenshot).not.toHaveBeenCalled();
      expect((await readFlow(flowDir, "project-1")).edges).toHaveLength(1);
    } finally {
      await rm(flowDir, { recursive: true, force: true });
    }
  });
});
