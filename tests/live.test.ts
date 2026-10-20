import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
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
    const config = loadConfig({ ...process.env, LANHU_FLOW_DIR: flowDir, LANHU_DOWNLOAD_DIR: flowDir });
    const manager = createBrowserManager(config);
    try {
      const server = createMcpServer({ config, manager });
      const sidebarResult = await (server as any)._registeredTools.lanhu_list_sidebar.handler({ url: process.env.LANHU_TEST_PAGE_URL, includeThumbnails: true, includeEmptyGroups: true }, {});
      expect(sidebarResult.isError, sidebarResult.content[0].text).not.toBe(true);
      const sidebar = JSON.parse(sidebarResult.content[0].text);
      expect(sidebar.pages.length).toBeGreaterThanOrEqual(2);
      expect(sidebar.thumbnailChecks).toHaveLength(sidebar.pages.length);
      for (const [index, selected] of sidebar.pages.entries()) {
        expect(sidebar.thumbnailChecks[index].pageId).toBe(selected.id);
        expect(sidebar.thumbnailChecks[index].sourceUrl).toBe(selected.thumbnailUrl);
        expect(sidebar.thumbnailChecks[index].bytes).toBeGreaterThan(0);
        expect(sidebar.thumbnailChecks[index].sha256).toHaveLength(64);
      }
      if (sidebar.pages.length >= 2) {
        const connectResult = await (server as any)._registeredTools.lanhu_connect_pages.handler({
          projectUrl: process.env.LANHU_TEST_PAGE_URL,
          fromPageId: sidebar.pages[0].id,
          toPageId: sidebar.pages[1].id,
          label: "smoke",
          description: "live smoke flow",
          includeSidebar: true,
        }, {});
        expect(connectResult.isError, connectResult.content[0].text).not.toBe(true);
        const connection = JSON.parse(connectResult.content[0].text);
        expect(connection.thumbnails.length).toBe(2);
        expect(connection.canvas.contentIndex).toBe(3);
        expect(connectResult.content.filter((item: any) => item.type === "image")).toHaveLength(3);
        for (const [index, selected] of sidebar.pages.slice(0, 2).entries()) {
          const thumbnail = connection.thumbnails[index];
          expect(thumbnail.source).toBe("thumbnail-url");
          expect(thumbnail.sourceUrl).toBe(selected.thumbnailUrl);
          const original = await manager.requestAsset(selected.thumbnailUrl, process.env.LANHU_TEST_PAGE_URL!);
          expect(original.status).toBe(200);
          expect(thumbnail.sha256).toBe(createHash("sha256").update(original.body).digest("hex"));
          expect(connectResult.content[thumbnail.contentIndex].data).toBe(original.body.toString("base64"));
          const downloaded = await (server as any)._registeredTools.lanhu_download_asset.handler({ pageUrl: process.env.LANHU_TEST_PAGE_URL, assetUrl: selected.thumbnailUrl, filename: `verified-${index}.png` }, {});
          expect(downloaded.isError, downloaded.content[0].text).not.toBe(true);
          const metadata = JSON.parse(downloaded.content[0].text);
          expect((await readFile(metadata.path)).equals(original.body)).toBe(true);
        }
        const contextResult = await (server as any)._registeredTools.lanhu_get_flow_context.handler({ projectUrl: process.env.LANHU_TEST_PAGE_URL, includeSidebar: true }, {});
        expect(contextResult.isError).not.toBe(true);
        expect(JSON.parse(contextResult.content[0].text).mermaid).toContain("flowchart LR");
      }
    } finally {
      await manager.close();
      await rm(flowDir, { recursive: true, force: true });
    }
  }, 120_000);
});
