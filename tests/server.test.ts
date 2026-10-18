import { describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMcpServer } from "../src/server.js";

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
  it("registers the page and asset tools", () => {
    const server = createMcpServer({
      manager: {} as any,
    });
    const names = Object.keys((server as any)._registeredTools);
    expect(names).toEqual(expect.arrayContaining([
      "lanhu_read_page", "lanhu_capture_page", "lanhu_list_assets",
      "lanhu_download_asset", "lanhu_open_page", "lanhu_list_projects", "lanhu_list_pages",
      "lanhu_list_sidebar", "lanhu_connect_pages", "lanhu_get_flow", "lanhu_get_flow_context",
      "design_list_pages", "design_read_page", "design_capture_page", "design_list_assets", "design_download_asset",
      "design_connect_pages", "design_get_flow", "design_get_flow_context",
    ]));
  });

  it("lists sidebar pages and persists a local connection", async () => {
    const flowDir = await mkdtemp(join(tmpdir(), "lanhu-mcp-server-flow-"));
    try {
      const server = createMcpServer({
        config: { projectRoot: flowDir, storageStatePath: "missing", downloadDir: flowDir, flowDir, headless: true, timeoutMs: 1000, maxDownloadBytes: 1000, viewport: { width: 1440, height: 900 } },
        manager: { openPage: async () => fakePage } as any,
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
      const thumbnail = Buffer.from([137, 80, 78, 71, 1, 2, 3]);
      const server = createMcpServer({
        config: { projectRoot: flowDir, storageStatePath: "missing", downloadDir: flowDir, flowDir, headless: true, timeoutMs: 1000, maxDownloadBytes: 1000, viewport: { width: 1440, height: 900 } },
        manager: {
          openPage: async () => fakePage,
          requestAsset: async () => ({ status: 200, contentType: "image/png", body: thumbnail }),
        } as any,
      });
      const result = await (server as any)._registeredTools.lanhu_connect_pages.handler({ projectUrl: fakePage.url, fromPageId: "page-a", toPageId: "page-b", label: "提交" }, {});
      const payload = JSON.parse(result.content[0].text);
      const images = result.content.filter((item: any) => item.type === "image");
      expect(payload.thumbnails).toEqual(expect.arrayContaining([
        expect.objectContaining({ pageId: "page-a", name: "首页" }),
        expect.objectContaining({ pageId: "page-b", name: "审核" }),
      ]));
      expect(payload.canvas).toMatchObject({ contentIndex: 3 });
      expect(images).toHaveLength(3);
      expect(images.slice(0, 2).every((item: any) => item.data === thumbnail.toString("base64"))).toBe(true);
      expect(images[2].mimeType).toBe("image/svg+xml");
      expect(Buffer.from(images[2].data, "base64").toString("utf8")).toContain("<svg");
    } finally {
      await rm(flowDir, { recursive: true, force: true });
    }
  });

  it("falls back to page screenshots when a provider has no thumbnail URL", async () => {
    const flowDir = await mkdtemp(join(tmpdir(), "lanhu-mcp-server-page-captures-"));
    try {
      const mockplusPage = {
        ...fakePage,
        url: "https://app.mockplus.cn/app/app-123/design",
        apiResponses: [{ url: "https://app.mockplus.cn/api/app/app-123/pages", status: 200, json: { pages: [{ id: "screen-a", name: "首页" }, { id: "screen-b", name: "详情" }] } }],
      };
      const server = createMcpServer({
        config: { projectRoot: flowDir, storageStatePath: "missing", downloadDir: flowDir, flowDir, headless: true, timeoutMs: 1000, maxDownloadBytes: 1000, viewport: { width: 1440, height: 900 } },
        manager: { openPage: async () => mockplusPage } as any,
      });
      const result = await (server as any)._registeredTools.design_connect_pages.handler({ projectUrl: mockplusPage.url, provider: "mockplus", fromPageId: "screen-a", toPageId: "screen-b" }, {});
      const payload = JSON.parse(result.content[0].text);
      expect(payload.thumbnails).toEqual(expect.arrayContaining([
        expect.objectContaining({ pageId: "screen-a", source: "page-screenshot" }),
        expect.objectContaining({ pageId: "screen-b", source: "page-screenshot" }),
      ]));
      expect(result.content.filter((item: any) => item.type === "image")).toHaveLength(3);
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

  it("uses the Figma file thumbnail when the editor canvas is still blank", async () => {
    const thumbnail = Buffer.from([137, 80, 78, 71, 1, 2, 3]);
    const figmaPage = {
      ...fakePage,
      url: "https://www.figma.com/design/file-123/Coffee?node-id=12-34",
      apiResponses: [{ url: "https://www.figma.com/api/files/file-123", status: 200, json: { meta: { thumbnail_url: "https://s3-alpha.figma.com/thumbnails/file.png" } } }],
      screenshot: async () => Buffer.from([137, 80, 78, 71]),
    };
    const server = createMcpServer({
      manager: {
        openPage: async () => figmaPage,
        requestAsset: async () => ({ status: 200, contentType: "image/png", body: thumbnail }),
      } as any,
    });
    const result = await (server as any)._registeredTools.design_capture_page.handler({ url: figmaPage.url, provider: "figma", fullPage: false }, {});
    const image = result.content.find((item: any) => item.type === "image");
    expect(image.data).toBe(thumbnail.toString("base64"));
  });
});
