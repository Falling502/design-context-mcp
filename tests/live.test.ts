import { describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const enabled = process.env.LANHU_LIVE_TEST === "1";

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
