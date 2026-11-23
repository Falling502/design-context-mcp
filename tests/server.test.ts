import { describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMcpServer } from "../src/server.js";
import { readFlow } from "../src/flow-store.js";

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
  it("exports a single original, validates the bytes and saves the identical image", async () => {
    const folder = await mkdtemp(join(tmpdir(), "design-export-test-"));
    try {
      const openPage = vi.fn(async () => fakePage);
      const requestAsset = vi.fn(async () => ({ status: 200, contentType: "image/png", body: png }));
      const server = createMcpServer({ config: { downloadDir: folder, maxDownloadBytes: 1000 } as any, manager: { openPage, requestAsset } as any });
      const result = await (server as any)._registeredTools.design_export_page.handler({ url: fakePage.url, provider: "lanhu", pageId: "page-a" }, {});
      expect(result.isError).not.toBe(true);
      const saved = JSON.parse(result.content[0].text);
      expect(saved.pageId).toBe("page-a");
      expect(saved.sha256).toBe(createHash("sha256").update(png).digest("hex"));
      expect(await readFile(saved.path)).toEqual(png);
      expect(result.content[saved.contentIndex].data).toBe(png.toString("base64"));
      expect(requestAsset).toHaveBeenCalledTimes(1);
      expect(openPage).toHaveBeenCalledWith(fakePage.url, { figma: { images: "selected", nodeContent: false } });
    } finally { await rm(folder, { recursive: true, force: true }); }
  });

  it("does not write an export when the platform returns invalid image bytes", async () => {
    const folder = await mkdtemp(join(tmpdir(), "design-export-invalid-"));
    try {
      const server = createMcpServer({ config: { downloadDir: folder, maxDownloadBytes: 1000 } as any, manager: { openPage: async () => fakePage, requestAsset: async () => ({ status: 200, contentType: "image/png", body: Buffer.from("not an image") }) } as any });
      const result = await (server as any)._registeredTools.design_export_page.handler({ url: fakePage.url, provider: "lanhu", pageId: "page-a" }, {});
      expect(result.isError).toBe(true);
      expect(await readdir(folder)).toEqual([]);
    } finally { await rm(folder, { recursive: true, force: true }); }
  });
  it("returns full structured Figma context when the text summary is truncated", async () => {
    const designContext = { source: "figma-official-api" as const, selectedNodeId: "12:34", selectedNode: {
      id: "12:34", type: "FRAME", children: [{ id: "12:35", type: "TEXT", characters: "Keep  two spaces\nand a new line", style: { fontFamily: "Inter", fontSize: 24 } }],
    } };
    const server = createMcpServer({ manager: { openPage: async () => ({ ...fakePage,
      url: "https://www.figma.com/design/file-123/Test?node-id=12-34",
      text: JSON.stringify(designContext), designContext,
    }) } as any });
    const result = await (server as any)._registeredTools.design_read_page.handler({
      url: "https://www.figma.com/design/file-123/Test?node-id=12-34", provider: "figma", includeAssets: false, maxTextLength: 20,
    }, {});
    const data = JSON.parse(result.content[0].text);
    expect(data.designContext).toEqual({ ...designContext, contentComplete: true });
    expect(data.text.length).toBeLessThanOrEqual(20);
    expect(data.warnings).toEqual(expect.arrayContaining([expect.stringContaining("designContext.selectedNode")]));
  });

  it("registers the page and asset tools", () => {
    const server = createMcpServer({
      manager: {} as any,
    });
    const names = Object.keys((server as any)._registeredTools);
    expect(names).toEqual(expect.arrayContaining([
      "lanhu_read_page", "lanhu_capture_page", "lanhu_list_assets",
      "lanhu_download_asset", "lanhu_open_page", "lanhu_list_projects", "lanhu_list_pages",
      "lanhu_list_sidebar", "lanhu_connect_pages", "lanhu_get_flow", "lanhu_get_flow_context", "lanhu_inspect_elements",
      "design_list_pages", "design_read_page", "design_capture_page", "design_list_assets", "design_download_asset",
      "design_connect_pages", "design_get_flow", "design_get_flow_context",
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

  it("rejects missing thumbnails without taking screenshots or saving a flow", async () => {
    const flowDir = await mkdtemp(join(tmpdir(), "lanhu-mcp-server-page-captures-"));
    try {
      const mockplusPage = {
        ...fakePage,
        url: "https://app.mockplus.cn/app/app-123/design",
        apiResponses: [{ url: "https://app.mockplus.cn/api/app/app-123/pages", status: 200, json: { pages: [{ id: "screen-a", name: "首页" }, { id: "screen-b", name: "详情" }] } }],
      };
      const screenshot = vi.fn();
      const openPage = vi.fn(async () => ({ ...mockplusPage, screenshot }));
      const server = createMcpServer({
        config: { projectRoot: flowDir, storageStatePath: "missing", downloadDir: flowDir, flowDir, headless: true, timeoutMs: 1000, maxDownloadBytes: 1000, viewport: { width: 1440, height: 900 } },
        manager: { openPage } as any,
      });
      const result = await (server as any)._registeredTools.design_connect_pages.handler({ projectUrl: mockplusPage.url, provider: "mockplus", fromPageId: "screen-a", toPageId: "screen-b" }, {});
      const payload = JSON.parse(result.content[0].text);
      expect(result.isError).toBe(true);
      expect(payload.code).toBe("THUMBNAIL_UNAVAILABLE");
      expect(result.content.filter((item: any) => item.type === "image")).toHaveLength(0);
      expect(openPage).toHaveBeenCalledTimes(1);
      expect(screenshot).not.toHaveBeenCalled();
      expect(await readdir(flowDir)).toEqual([]);
    } finally {
      await rm(flowDir, { recursive: true, force: true });
    }
  });

  it("routes the unified page-list tool to Figma and Mockplus adapters", async () => {
    const server = createMcpServer({ manager: { openPage: async () => fakePage } as any });
    const figma = await (server as any)._registeredTools.design_list_pages.handler({ url: "https://www.figma.com/design/file-123/Coffee?node-id=12-34", provider: "figma" }, {});
    expect(JSON.parse(figma.content[0].text)).toMatchObject({ provider: "figma", project: { id: "file-123" } });
    const mockplus = await (server as any)._registeredTools.design_list_pages.handler({ url: "https://app.mockplus.cn/app/app-123/design", provider: "mockplus" }, {});
    expect(JSON.parse(mockplus.content[0].text)).toMatchObject({ provider: "mockplus", project: { id: "app-123" } });
  });

  it("returns a PNG image content block for capture", async () => {
    const server = createMcpServer({
      manager: { openPage: async () => fakePage },
    } as any);
    const tool = (server as any)._registeredTools.lanhu_capture_page;
    const result = await tool.handler({ url: fakePage.url }, {});
    expect(result.content.some((item: any) => item.type === "image" && item.mimeType === "image/png")).toBe(true);
  });

  it("keeps an explicitly requested screenshot separate from the Figma file cover", async () => {
    const requestAsset = vi.fn();
    const figmaPage = {
      ...fakePage,
      url: "https://www.figma.com/design/file-123/Coffee?node-id=12-34",
      apiResponses: [{ url: "https://www.figma.com/api/files/file-123", status: 200, json: { meta: { thumbnail_url: "https://s3-alpha.figma.com/thumbnails/file.png" } } }],
      screenshot: async () => png,
    };
    const server = createMcpServer({
      manager: {
        openPage: async () => figmaPage,
        requestAsset,
      } as any,
    });
    const result = await (server as any)._registeredTools.design_capture_page.handler({ url: figmaPage.url, provider: "figma", fullPage: false }, {});
    const image = result.content.find((item: any) => item.type === "image");
    expect(image.data).toBe(png.toString("base64"));
    expect(requestAsset).not.toHaveBeenCalled();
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
