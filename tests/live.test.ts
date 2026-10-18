import { describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const enabled = process.env.LANHU_LIVE_TEST === "1";
const providerEnabled = process.env.DESIGN_LIVE_TEST === "1";

describe.skipIf(!enabled)("Lanhu live smoke", () => {
  it("reads the left sidebar and persists a flow edge", async () => {
    const { createMcpServer } = await import("../src/server.js");
    const { createBrowserManager } = await import("../src/browser.js");
    const { loadConfig } = await import("../src/config.js");
    expect(process.env.LANHU_TEST_PAGE_URL).toBeTruthy();
    expect(process.env.LANHU_STORAGE_STATE).toBeTruthy();
    const flowDir = await mkdtemp(join(tmpdir(), "lanhu-mcp-live-flow-"));
    const config = loadConfig({ ...process.env, LANHU_FLOW_DIR: flowDir });
    const manager = createBrowserManager(config);
    try {
      const server = createMcpServer({ config, manager });
      const sidebarResult = await (server as any)._registeredTools.lanhu_list_sidebar.handler({ url: process.env.LANHU_TEST_PAGE_URL, includeThumbnails: true, includeEmptyGroups: true }, {});
      expect(sidebarResult.isError).not.toBe(true);
      const sidebar = JSON.parse(sidebarResult.content[0].text);
      expect(sidebar.pages.length).toBeGreaterThan(0);
      if (sidebar.pages.length >= 2) {
        const connectResult = await (server as any)._registeredTools.lanhu_connect_pages.handler({
          projectUrl: process.env.LANHU_TEST_PAGE_URL,
          fromPageId: sidebar.pages[0].id,
          toPageId: sidebar.pages[1].id,
          label: "smoke",
          description: "live smoke flow",
          includeSidebar: true,
        }, {});
        expect(connectResult.isError).not.toBe(true);
        const connection = JSON.parse(connectResult.content[0].text);
        expect(connection.thumbnails.length).toBe(2);
        expect(connection.canvas.contentIndex).toBe(3);
        expect(connectResult.content.filter((item: any) => item.type === "image")).toHaveLength(3);
        const contextResult = await (server as any)._registeredTools.lanhu_get_flow_context.handler({ projectUrl: process.env.LANHU_TEST_PAGE_URL, includeSidebar: true }, {});
        expect(contextResult.isError).not.toBe(true);
        expect(JSON.parse(contextResult.content[0].text).mermaid).toContain("flowchart LR");
      }
    } finally {
      await manager.close();
      await rm(flowDir, { recursive: true, force: true });
    }
  }, 60_000);
});

describe.skipIf(!providerEnabled)("Design provider live smoke", () => {
  it("probes the supplied Figma and Mockplus links", async () => {
    const { createMcpServer } = await import("../src/server.js");
    const { createBrowserManager } = await import("../src/browser.js");
    const { loadConfig } = await import("../src/config.js");
    const config = loadConfig();
    const manager = createBrowserManager(config);
    const server = createMcpServer({ config, manager });
    const cases = [
      ["mockplus", "https://app.mockplus.cn/app/UE1EdquZG/design"],
      ["figma", "https://www.figma.com/design/emgYTUUESf6YZRi5MqOJrS/%25E5%2592%25A1%25E5%2595%25A1%25E5%258D%25B7?node-id=338-4885&t=89mclgKouU2fucYm-0"],
    ] as const;
    try {
      for (const [provider, url] of cases) {
        const result = await (server as any)._registeredTools.design_list_pages.handler({ url, provider, includeThumbnails: true, includeEmptyGroups: true }, {});
        if (result.isError) {
          const error = JSON.parse(result.content[0].text);
          expect(["AUTH_REQUIRED", "PAGE_LOAD_FAILED", "PROVIDER_UNAVAILABLE"]).toContain(error.code);
        } else {
          const sidebar = JSON.parse(result.content[0].text);
          expect(sidebar.provider).toBe(provider);
          expect(sidebar.pages.length).toBeGreaterThan(0);
        }
      }
    } finally {
      await manager.close();
    }
  }, 60_000);
});
