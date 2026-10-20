import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createHash } from "node:crypto";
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
    const config = loadConfig({ ...process.env, LANHU_FLOW_DIR: flowDir, LANHU_DOWNLOAD_DIR: flowDir });
    const manager = createBrowserManager(config);
    try {
      const server = createMcpServer({ config, manager });
      const sidebarResult = await (server as any)._registeredTools.lanhu_list_sidebar.handler({ url: process.env.LANHU_TEST_PAGE_URL, includeThumbnails: true, includeEmptyGroups: true }, {});
      expect(sidebarResult.isError, sidebarResult.content[0].text).not.toBe(true);
      const sidebar = JSON.parse(sidebarResult.content[0].text);
      expect(sidebar.pages.length).toBeGreaterThanOrEqual(2);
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

describe.skipIf(!providerEnabled)("Design provider live smoke", () => {
  it.each([
    ["mockplus", "https://app.mockplus.cn/app/UE1EdquZG/design"],
    ["figma", "https://www.figma.com/design/emgYTUUESf6YZRi5MqOJrS/%25E5%2592%2596%25E5%2595%25A1%25E5%258D%25B7?node-id=338-4885&t=89mclgKouU2fucYm-0"],
  ] as const)("reads and downloads real page thumbnails from %s", async (provider, url) => {
    const { createMcpServer } = await import("../src/server.js");
    const { createBrowserManager } = await import("../src/browser.js");
    const { loadConfig } = await import("../src/config.js");
    const flowDir = await mkdtemp(join(tmpdir(), "design-mcp-live-flow-"));
    const config = { ...loadConfig(), flowDir, downloadDir: flowDir };
    const manager = createBrowserManager(config);
    const server = createMcpServer({ config, manager });
    try {
      const result = await (server as any)._registeredTools.design_list_pages.handler({ url, provider, includeThumbnails: true, includeEmptyGroups: true }, {});
      expect(result.isError, result.content[0].text).not.toBe(true);
      const sidebar = JSON.parse(result.content[0].text);
      expect(sidebar.provider).toBe(provider);
      expect(sidebar.pages.length).toBeGreaterThanOrEqual(2);
      if (provider === "figma") {
        const selected = sidebar.pages.find((page: any) => page.id === "338:4885");
        expect(selected, "Exact URL node must be returned").toBeTruthy();
        expect(selected.selected).toBe(true);
        expect(selected.thumbnailUrl).toBeTruthy();
        const original = await manager.requestAsset(selected.thumbnailUrl, url);
        expect(original.status).toBe(200);
        expect(original.contentType).toContain("image/png");
        expect(original.body.length).toBeGreaterThan(0);
      }
      for (const page of sidebar.pages.slice(0, 2)) {
        expect(page.thumbnailUrl, `${provider} page ${page.id} has no original thumbnail`).toBeTruthy();
        const downloaded = await (server as any)._registeredTools.design_download_asset.handler({ pageUrl: url, provider, assetUrl: page.thumbnailUrl }, {});
        expect(downloaded.isError, downloaded.content[0].text).not.toBe(true);
        const metadata = JSON.parse(downloaded.content[0].text);
        expect(metadata.bytes).toBeGreaterThan(0);
        expect(metadata.sha256).toBe(createHash("sha256").update(await readFile(metadata.path)).digest("hex"));
      }
      const connection = await (server as any)._registeredTools.design_connect_pages.handler({ projectUrl: url, provider, fromPageId: sidebar.pages[0].id, toPageId: sidebar.pages[1].id }, {});
      expect(connection.isError, connection.content[0].text).not.toBe(true);
      expect(connection.content.filter((item: any) => item.type === "image")).toHaveLength(3);
    } finally {
      await manager.close();
      await rm(flowDir, { recursive: true, force: true });
    }
  }, 180_000);
});
