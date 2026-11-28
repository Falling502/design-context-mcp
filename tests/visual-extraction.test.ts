import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import sharp from "sharp";
import { createMcpServer } from "../src/server.js";
import { loadConfig } from "../src/config.js";
import { verifyExtractedThumbnails } from "../src/flow-images.js";

describe("extraction visual health", () => {
  it("keeps a valid large original available while explicitly marking visual inspection as skipped", async () => {
    const png = await sharp({ create: { width: 2100, height: 2000, channels: 4, background: "white" } }).png().toBuffer();
    const manager = { requestAsset: async () => ({ status: 200, contentType: "image/png", body: png }) } as any;
    const checks = await verifyExtractedThumbnails(manager, [{ id: "large", name: "large", pageUrl: "https://lanhuapp.com/web/", thumbnailUrl: "https://alipic.lanhuapp.com/large.png" }], "https://lanhuapp.com/web/", 1_000_000, true);
    expect(checks[0].bytes).toBe(png.length);
    expect(checks[0].imageHealth).toBeUndefined();
    expect(checks[0].imageInspectionSkipped?.reason).toContain("像素");
  });
  it("inspects the already downloaded selected original without a second request, and keeps complete hidden layers", async () => {
    const root = await mkdtemp(join(tmpdir(), "visual-source-"));
    const png = await sharp({ create: { width: 120, height: 80, channels: 4, background: "#fff" } }).png().toBuffer();
    const sourceUrl = "https://figma.com/image.png", url = "https://www.figma.com/design/test/Test?node-id=1-2";
    const selectedNode = { id: "1:2", name: "Card", type: "FRAME", width: 120, height: 80, fills: [{ type: "IMAGE", imageHash: "a".repeat(40), scaleMode: "FILL" }], children: [{ id: "1:3", name: "Hidden", type: "TEXT", visible: false, characters: "keep" }] };
    const page = { url, title: "Test", text: "", html: "", links: [], viewport: { width: 120, height: 80 }, performanceUrls: [sourceUrl], responses: [], apiResponses: [], designContext: { source: "figma-local-plugin", selectedNodeId: "1:2", selectedNode, selectedNodeImage: { nodeId: "1:2", sourceUrl } }, close: async () => undefined };
    const requestAsset = vi.fn(async () => ({ status: 200, contentType: "image/png", body: png }));
    const server = createMcpServer({ config: loadConfig({ LANHU_PROJECT_ROOT: root }), manager: { openPage: async () => page, requestAsset } as any });
    try {
      const tools = (server as any)._registeredTools;
      const response = await tools.design_read_page.handler({ url, provider: "figma", includeAssets: true }, {});
      expect(response.isError).not.toBe(true);
      const data = JSON.parse(response.content[0].text);
      expect(data.extractionHealth.status).toBe("needs-review");
      expect(data.imageChecks[0].imageHealth).toMatchObject({ decodable: true, lowInformation: true, width: 120, height: 80 });
      expect(data.designContext.selectedNode).toEqual(selectedNode);
      expect(data.implementationGuide.nodes[1].usage).toBe("hidden-reserve");
      expect(data.implementationGuide.nodes[0].background.priority).toBe("image");
      expect(requestAsset).toHaveBeenCalledTimes(1);
    } finally { await server.close(); await rm(root, { recursive: true, force: true }); }
  });
  it("reports failed current assets explicitly and retains hidden reserve metadata", async () => {
    const root = await mkdtemp(join(tmpdir(), "visual-source-assets-"));
    const png = await sharp({ create: { width: 60, height: 40, channels: 4, background: "#fa7" } }).png().toBuffer();
    const original = "https://alipic.lanhuapp.com/original.png", missing = "https://alipic.lanhuapp.com/missing.png", url = "https://lanhuapp.com/web/#/item/test/page";
    const page = { url, title: "Test", text: "", html: "", links: [], viewport: { width: 60, height: 40 }, performanceUrls: [original, missing], responses: [], apiResponses: [
      { url: "https://lanhuapp.com/api/project/project_sectors?project_id=p", status: 200, json: { data: { sectors: [{ id: "g", name: "group", images: ["page"] }] } } },
      { url: "https://lanhuapp.com/api/project/images?project_id=p", status: 200, json: { data: { images: [{ id: "page", name: "page", url: original }] } } },
    ], close: async () => undefined };
    const server = createMcpServer({ config: loadConfig({ LANHU_PROJECT_ROOT: root }), manager: { openPage: async () => page, requestAsset: async (url: string) => ({ status: url === missing ? 404 : 200, contentType: "image/png", body: png }) } as any });
    try {
      const response = await (server as any)._registeredTools.design_validate_extraction.handler({ url, pageId: "page" }, {});
      expect(response.isError).toBe(true);
      const data = JSON.parse(response.content[0].text);
      expect(data.status).toBe("failed");
      expect(data.counts).toEqual({ expected: 2, passed: 1, failed: 1, hiddenReserve: 0 });
      expect(data.failures[0].sourceUrl).toBe(missing);
      expect(JSON.parse(await readFile(data.reportPath, "utf8")).status).toBe("failed");
    } finally { await server.close(); await rm(root, { recursive: true, force: true }); }
  });
});
