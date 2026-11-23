import { afterEach, describe, expect, it, vi } from "vitest";
import { request, chromium } from "playwright";
import { createBrowserManager } from "../src/browser.js";
import { createFigmaApiClient } from "../src/providers/figma-api.js";
import { extractFigmaSidebar } from "../src/providers/figma.js";
import { loadConfig } from "../src/config.js";
import { extractAssets } from "../src/assets.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const url = "https://www.figma.com/design/test-file/Test?node-id=12-34";
const assetUrl = "https://figma-alpha-api.s3.us-west-2.amazonaws.com/images/selected";
const roots: string[] = [];
const config = () => {
  const root = mkdtempSync(join(tmpdir(), "figma-api-test-"));
  roots.push(root);
  return loadConfig({ LANHU_PROJECT_ROOT: root, FIGMA_TRANSPORT: "api", FIGMA_ACCESS_TOKEN: "test-only-token" });
};
const file = { name: "Actual file", document: { children: [
  { id: "0:1", name: "Page 1", type: "CANVAS", children: [{ id: "1:2", name: "Home", type: "FRAME" }] },
] } };

function response(json: unknown, status = 200, headers: Record<string, string> = { "retry-after": "20" }) {
  return { status: () => status, headers: () => headers, json: async () => json, dispose: vi.fn(async () => undefined) };
}

function transport(options: { selected?: unknown; exports?: unknown; status?: number } = {}) {
  return { get: vi.fn(async (rawUrl: string) => {
    const parsed = new URL(rawUrl);
    if (options.status) return response({}, options.status);
    if (parsed.pathname.endsWith("/nodes")) return response(options.selected ?? { nodes: { "12:34": { document: { id: "12:34", name: "Selected", type: "INSTANCE" } } } });
    if (parsed.pathname.startsWith("/v1/images/")) return response(options.exports ?? { images: { "12:34": assetUrl, "1:2": "https://s3-alpha.figma.com/home.png" } });
    return response(file);
  }), dispose: vi.fn(async () => undefined) };
}

afterEach(() => { vi.restoreAllMocks(); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

describe("Figma official API", () => {
  it("discovers the directory without exporting images or fetching the full Canvas", async () => {
    const context = transport();
    const api = createFigmaApiClient(config(), async () => context as any);
    const page = await api.openPage(url.replace("12-34", "0-1"), undefined, { images: "none", nodeContent: false });
    expect(context.get).toHaveBeenCalledTimes(1);
    expect(extractFigmaSidebar({ page, includeThumbnails: false }).pages.map(p => p.id)).toEqual(["1:2"]);
  });

  it("exports only the exact chosen node, independently of other hidden frames", async () => {
    const context = transport();
    const api = createFigmaApiClient(config(), async () => context as any);
    await api.openPage(url, undefined, { images: "selected", nodeContent: false });
    const exportRequests = context.get.mock.calls.filter(([raw]) => new URL(raw).pathname.startsWith("/v1/images/"));
    expect(exportRequests).toHaveLength(1);
    expect(new URL(exportRequests[0][0]).searchParams.get("ids")).toBe("12:34");
    expect(new URL(exportRequests[0][0]).searchParams.get("scale")).toBe("1");
  });

  it("reuses the real per-node export response when later building a full sidebar", async () => {
    const context = transport();
    const api = createFigmaApiClient(config(), async () => context as any);
    await api.openPage(url, undefined, { images: "selected" });
    const all = await api.openPage(url, undefined, { images: "all" });
    const requests = context.get.mock.calls.filter(([raw]) => new URL(raw).pathname.startsWith("/v1/images/"));
    expect(requests.map(([raw]) => new URL(raw).searchParams.get("ids"))).toEqual(["12:34", "1:2"]);
    expect(extractFigmaSidebar({ page: all }).pages.find(p => p.id === "12:34")?.thumbnailUrl).toBe(assetUrl);
  });

  it("fetches full descendants when the selected node is a shallow Canvas", async () => {
    const fullCanvas = { id: "0:1", type: "CANVAS", children: [{ id: "1:2", type: "FRAME", children: [{ id: "1:3", type: "TEXT", characters: "Title", style: { fontFamily: "Inter" } }] }] };
    const context = transport({ selected: { nodes: { "0:1": { document: fullCanvas } } } });
    const api = createFigmaApiClient(config(), async () => context as any);
    const page = await api.openPage(url.replace("12-34", "0-1"), undefined, { images: "selected" });
    expect(page.designContext?.selectedNode).toEqual(fullCanvas);
    expect(context.get.mock.calls.filter(([raw]) => new URL(raw).pathname.startsWith("/v1/images/"))).toHaveLength(0);
    expect(extractFigmaSidebar({ page }).pages.map(p => p.id)).not.toContain("0:1");
  });

  it("rejects a null exact-node export rather than returning another node's image", async () => {
    const context = transport({ exports: { images: { "12:34": null, "1:2": assetUrl } } });
    const api = createFigmaApiClient(config(), async () => context as any);
    await expect(api.openPage(url, undefined, { images: "selected" })).rejects.toMatchObject({ code: "THUMBNAIL_UNAVAILABLE" });
  });

  it("honors a persisted cooldown after recreating the API client", async () => {
    const settings = config();
    const context = transport({ status: 429 });
    const first = createFigmaApiClient(settings, async () => context as any);
    await expect(first.openPage(url)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    const restarted = createFigmaApiClient(settings, async () => context as any);
    await expect(restarted.openPage(url)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    expect(context.get).toHaveBeenCalledTimes(1);
  });
  it("reads real groups, verifies the URL node and maps exact exports, caching repeated requests", async () => {
    const context = transport();
    const api = createFigmaApiClient(config(), async () => context as any);
    expect(api.available()).toBe(true);
    const first = await api.openPage(url);
    const sidebar = extractFigmaSidebar({ page: first });
    expect(sidebar.project.name).toBe("Actual file");
    expect(sidebar.pages.find((item) => item.id === "12:34")).toMatchObject({ selected: true, thumbnailUrl: assetUrl });
    expect(first.designContext?.selectedNodeImage).toEqual({ nodeId: "12:34", sourceUrl: assetUrl });
    await api.openPage(url);
    expect(context.get).toHaveBeenCalledTimes(3);
    const fileRequest = (context.get.mock.calls as any[]).find(([rawUrl]) => new URL(rawUrl).pathname === "/v1/files/test-file");
    expect(new URL(fileRequest[0]).searchParams.get("depth")).toBe("2");
    for (const [rawUrl, options] of context.get.mock.calls as any) {
      expect(new URL(rawUrl).origin).toBe("https://api.figma.com");
      expect(options.maxRedirects).toBe(0);
      expect(options.headers["X-Figma-Token"]).toBe("test-only-token");
    }
    expect(first.html).toBe("");
    expect(extractAssets(first).find((item) => item.url === assetUrl)).toMatchObject({ kind: "image", mimeType: "image/png" });
    await expect(first.screenshot(true)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  });

  it("does not invent a missing URL node or use a file cover", async () => {
    const context = transport({ selected: { nodes: { "12:34": null } } });
    const api = createFigmaApiClient(config(), async () => context as any);
    await expect(api.openPage(url)).rejects.toMatchObject({ code: "PAGE_NOT_FOUND" });
    expect(context.get).toHaveBeenCalledTimes(2);
  });

  it("reuses a selected node already present in the file instead of consuming another nodes request", async () => {
    const actualFile = { name: "File", document: { children: [{ id: "0:1", name: "Page", type: "CANVAS", children: [
      { id: "1:2", type: "FRAME", children: [{ id: "12:34", name: "Nested selected", type: "INSTANCE", children: [] }] },
    ] }] } };
    const context = transport();
    const original = context.get.getMockImplementation()!;
    context.get.mockImplementation(async (rawUrl) => new URL(rawUrl).pathname === "/v1/files/test-file" ? response(actualFile) : original(rawUrl));
    const api = createFigmaApiClient(config(), async () => context as any);
    const page = await api.openPage(url);
    expect(extractFigmaSidebar({ page }).pages.find((item) => item.id === "12:34")).toMatchObject({ selected: true, thumbnailUrl: assetUrl });
    expect(context.get).toHaveBeenCalledTimes(2);
    expect(context.get.mock.calls.some(([rawUrl]) => new URL(rawUrl).pathname.endsWith("/nodes"))).toBe(false);
  });

  it.each([undefined, []])("fetches a full node tree when the depth-limited result has children %j", async (children) => {
    const shallowFile = { name: "File", document: { children: [{ id: "0:1", name: "Page", type: "CANVAS", children: [
      { id: "12:34", name: "Home", type: "FRAME", children },
    ] }] } };
    const context = transport({ selected: { nodes: { "12:34": { document: { id: "12:34", name: "Home", type: "FRAME", children: [
      { id: "12:35", name: "Title", type: "TEXT", style: { fontFamily: "Inter", fontSize: 24 } },
    ] } } } } });
    const original = context.get.getMockImplementation()!;
    context.get.mockImplementation(async (rawUrl) => new URL(rawUrl).pathname === "/v1/files/test-file" ? response(shallowFile) : original(rawUrl));
    const api = createFigmaApiClient(config(), async () => context as any);
    const page = await api.openPage(url);
    expect(context.get.mock.calls.some(([rawUrl]) => new URL(rawUrl).pathname.endsWith("/nodes"))).toBe(true);
    expect(page.text).toContain("Inter");
    expect(page.designContext).toMatchObject({ source: "figma-official-api", selectedNodeId: "12:34", selectedNode: {
      id: "12:34", children: [{ id: "12:35", style: { fontFamily: "Inter", fontSize: 24 } }],
    } });
  });

  it("caches the complete response when a depth-limited frame is genuinely empty", async () => {
    const context = transport({ selected: { nodes: { "12:34": { document: { id: "12:34", name: "Empty frame", type: "FRAME", children: [] } } } } });
    const original = context.get.getMockImplementation()!;
    const shallow = { document: { children: [{ id: "0:1", type: "CANVAS", children: [
      { id: "12:34", type: "FRAME", children: [] },
    ] }] } };
    context.get.mockImplementation(async (rawUrl) => new URL(rawUrl).pathname === "/v1/files/test-file" ? response(shallow) : original(rawUrl));
    const api = createFigmaApiClient(config(), async () => context as any);
    const first = await api.openPage(url);
    expect(JSON.parse(first.text).selectedNode).toMatchObject({ id: "12:34", name: "Empty frame", children: [] });
    await api.openPage(url);
    expect(context.get.mock.calls.filter(([rawUrl]) => new URL(rawUrl).pathname.endsWith("/nodes"))).toHaveLength(1);
  });

  it("keeps a null export missing, rather than using another node's image", async () => {
    const context = transport({ exports: { images: { "12:34": null, "1:2": "https://s3-alpha.figma.com/home.png" } } });
    const api = createFigmaApiClient(config(), async () => context as any);
    const page = await api.openPage(url);
    const sidebar = extractFigmaSidebar({ page });
    expect(sidebar.pages.find((item) => item.id === "12:34")?.thumbnailUrl).toBeUndefined();
    expect(page.designContext?.selectedNodeImage).toBeUndefined();
  });

  it.each([401, 403, 429, 302])("reports HTTP %s without exposing tokens and honors the rate limit cooldown", async (status) => {
    const context = transport({ status });
    const api = createFigmaApiClient(config(), async () => context as any);
    for (let attempt = 0; attempt < 2; attempt++) {
      try { await api.openPage(url); throw new Error("Expected failure"); }
      catch (error: any) {
        expect(error.code).toBe(status === 401 || status === 403 ? "AUTH_REQUIRED" : "PROVIDER_UNAVAILABLE");
        expect(JSON.stringify(error.toJSON())).not.toContain("test-only-token");
      }
    }
    expect(context.get).toHaveBeenCalledTimes(status === 429 ? 1 : 2);
  });

  it("honors HTTP-date Retry-After values instead of reducing them to one minute", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-10-27T07:00:00.000Z"));
      const retryAt = new Date(Date.now() + 5_000).toUTCString();
      let first = true;
      const context = { get: vi.fn(async (rawUrl: string) => {
        const parsed = new URL(rawUrl);
        if (first) { first = false; return response({}, 429, { "retry-after": retryAt }); }
        if (parsed.pathname.startsWith("/v1/images/")) return response({ images: { "1:2": assetUrl } });
        if (parsed.pathname.endsWith("/nodes")) return response({ nodes: { "12:34": { document: { id: "12:34", type: "INSTANCE" } } } });
        return response(file, 200, {});
      }), dispose: vi.fn(async () => undefined) };
      const api = createFigmaApiClient(config(), async () => context as any);
      await expect(api.openPage(url)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
      vi.advanceTimersByTime(4_000);
      await expect(api.openPage(url)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
      expect(context.get).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(2_000);
      await api.openPage(url);
      expect(context.get.mock.calls.length).toBeGreaterThan(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("allows an immediate retry when Retry-After is zero", async () => {
    let calls = 0;
    const context = { get: vi.fn(async () => { calls++; return response({}, 429, { "retry-after": "0" }); }), dispose: vi.fn(async () => undefined) };
    const api = createFigmaApiClient(config(), async () => context as any);
    await expect(api.openPage(url)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    await expect(api.openPage(url)).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
    expect(calls).toBe(2);
  });

  it("does not launch a browser or send the API token to asset CDN requests", async () => {
    const context = transport();
    const png = Buffer.from("89504e470d0a1a0a", "hex");
    const apiGet = context.get.getMockImplementation()!;
    context.get.mockImplementation(async (rawUrl: string) => rawUrl === assetUrl
      ? { status: () => 200, headers: () => ({ "content-type": "image/png" }), body: async () => png, dispose: async () => undefined } as any
      : apiGet(rawUrl));
    vi.spyOn(request, "newContext").mockResolvedValue(context as any);
    const launch = vi.spyOn(chromium, "launch");
    const manager = createBrowserManager(config());
    try {
      await manager.openPage(url);
      expect((await manager.requestAsset(assetUrl, url)).body).toEqual(png);
      const calls = context.get.mock.calls as any[];
      const assetOptions = calls.find(([candidate]) => candidate === assetUrl)[1];
      expect(assetOptions.headers).toEqual({ referer: url });
      expect(launch).not.toHaveBeenCalled();
    } finally { await manager.close(); }
    expect(context.dispose).toHaveBeenCalledOnce();
  });
});
