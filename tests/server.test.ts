import { describe, expect, it } from "vitest";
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
    ]));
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
