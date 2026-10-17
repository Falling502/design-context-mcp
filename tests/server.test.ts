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

  it("returns a PNG image content block for capture", async () => {
    const server = createMcpServer({
      manager: { openPage: async () => fakePage },
    } as any);
    const tool = (server as any)._registeredTools.lanhu_capture_page;
    const result = await tool.handler({ url: fakePage.url }, {});
    expect(result.content.some((item: any) => item.type === "image" && item.mimeType === "image/png")).toBe(true);
  });
});
