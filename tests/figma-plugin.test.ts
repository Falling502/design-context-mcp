// Protocol/Plugin API simulation, NOT evidence of a live Figma file.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cp, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { runInNewContext } from "node:vm";
import { once } from "node:events";
import { WebSocket } from "ws";
import { chromium, request } from "playwright";
import { startFigmaBridge } from "../src/figma-bridge-server.js";
import { createFigmaBridgeClient } from "../src/figma-bridge-client.js";
import { createBrowserManager } from "../src/browser.js";
import { loadConfig } from "../src/config.js";
import { extractFigmaSidebar } from "../src/providers/figma.js";
import { flowThumbnailContent, verifyExtractedThumbnails } from "../src/flow-images.js";
import { downloadAsset } from "../src/downloads.js";
import { extractAssets } from "../src/assets.js";
import { parseBridgeAsset } from "../src/figma-bridge-protocol.js";
import { createMcpServer } from "../src/server.js";

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jq1sAAAAASUVORK5CYII=", "base64");
const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h1v1"/></svg>');
const fileKey = "test-FileKey";
const url = `https://www.figma.com/design/${fileKey}/Test?node-id=1-2`;
const cleanups: Array<() => Promise<unknown>> = [];
afterEach(async () => { vi.restoreAllMocks(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function fixture(options: { hidden?: boolean; alter?: (message: any) => any; withPlugin?: boolean; timeoutMs?: number; heartbeatMs?: number; applicationHeartbeat?: boolean } = {}) {
  const folder = await mkdtemp(join(tmpdir(), "figma-plugin-test-"));
  cleanups.push(() => rm(folder, { recursive: true, force: true }));
  const token = randomBytes(32).toString("hex");
  const bridge = await startFigmaBridge({ port: 0, token, timeoutMs: options.timeoutMs, heartbeatMs: options.heartbeatMs });
  cleanups.push(() => bridge.close());
  const credentials = join(folder, "bridge.json");
  await writeFile(credentials, JSON.stringify({ token, port: bridge.port }));
  const config = loadConfig({ LANHU_PROJECT_ROOT: folder, FIGMA_BRIDGE_CONFIG_FILE: credentials, FIGMA_ACCESS_TOKEN: "unused-test-token" });
  const exports = vi.fn(async (settings: any) => settings.format === "SVG" ? svg : png);
  const font = { family: "Inter", style: "Regular" };
  const text = { id: "1:3", type: "TEXT", name: "Title", characters: "AB", fontName: Symbol("mixed"), fontSize: Symbol("mixed"), getStyledTextSegments: () => [{ start: 0, end: 1, characters: "A", fontName: font, fontSize: 12 }, { start: 1, end: 2, characters: "B", fontName: { family: "Noto Sans SC", style: "Bold" }, fontSize: 16 }] };
  const vector = { id: "1:4", type: "VECTOR", name: "icon", visible: true, exportAsync: exports };
  const photo = { id: "1:5", type: "RECTANGLE", name: "photo", fills: [{ type: "IMAGE", imageHash: "a".repeat(40) }] };
  const frame = { id: "1:2", type: "FRAME", name: "Home", visible: true, width: 3000, height: 900, paddingLeft: 0, itemSpacing: 0, layoutMode: "VERTICAL", children: [text, vector, photo], exportAsync: exports };
  const hidden = { id: "1:6", type: "FRAME", name: "Hidden", visible: false, children: [], exportAsync: exports };
  const section = { id: "1:1", type: "SECTION", name: "Module", children: [frame, ...(options.hidden ? [hidden] : [])] };
  const canvas = { id: "0:1", type: "PAGE", name: "Page 1", children: [section] };
  const root = { id: "0:0", type: "DOCUMENT", name: "Test document", children: [canvas] };
  const nodes = new Map<string, any>();
  const attach = (node: any, parent?: any) => { node.parent = parent; nodes.set(node.id, node); for (const child of node.children || []) attach(child, node); };
  attach(root);
  let ws: WebSocket | undefined;
  const events: Record<string, () => void> = {};
  const emitted: any[] = [];
  const figma: any = {
    fileKey, root, currentPage: canvas, mixed: Symbol("mixed"), showUI: vi.fn(), loadAllPagesAsync: async () => undefined,
    getNodeByIdAsync: async (id: string) => nodes.get(id), getImageByHash: (hash: string) => hash === "a".repeat(40) ? { getBytesAsync: async () => png } : null,
    base64Encode: (bytes: Uint8Array) => Buffer.from(bytes).toString("base64"), on: (name: string, callback: () => void) => { events[name] = callback; },
    ui: { postMessage: (message: any) => { emitted.push(message); if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(options.alter ? options.alter(message) : message)); } },
  };
  runInNewContext(await readFile(new URL("../figma-plugin/design-context/code.js", import.meta.url), "utf8"), { figma, __html__: "" });
  const uiSession = "b".repeat(32);
  await figma.ui.onmessage({ type: "IDENTIFY", uiSession });
  await new Promise(resolve => setImmediate(resolve));
  if (options.withPlugin !== false) {
    ws = new WebSocket(`ws://127.0.0.1:${bridge.port}/plugin?token=${token}`, { autoPong: !options.applicationHeartbeat });
    ws.on("message", raw => {
      const message = JSON.parse(raw.toString());
      if (message.type === "PING" && options.applicationHeartbeat) ws!.send(JSON.stringify({ type: "PONG" }));
      if (message.type === "SERVER_HELLO") figma.ui.postMessage({ type: "FILE_INFO", data: { fileKey, fileName: root.name, revision: 0, identitySource: "plugin" } });
      if (message.id) void figma.ui.onmessage({ ...message, type: "COMMAND", uiSession });
    });
    await once(ws, "open");
    for (let attempt = 0; attempt < 30; attempt++) {
      if ((await fetch(`http://127.0.0.1:${bridge.port}/status`, { headers: { authorization: `Bearer ${token}` } }).then(r => r.json()) as any).files.length) break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  }
  cleanups.push(async () => { if (ws && ws.readyState !== WebSocket.CLOSED) { const closed = once(ws, "close"); ws.terminate(); await closed; } });
  const client = createFigmaBridgeClient(config);
  const manager = createBrowserManager(config);
  cleanups.push(() => manager.close());
  return { folder, token, port: bridge.port, config, client, manager, figma, nodes, exports, events, emitted, ws };
}

describe("Figma plugin read/export bridge (simulated Plugin API, real local sockets)", () => {
  it("preserves the original SVG and offers a same-node official PNG for enabled layered paints", async () => {
    const f = await fixture();
    f.nodes.get("1:4").fills = [{ type: "SOLID", visible: true }, { type: "GRADIENT_LINEAR", visible: true }];
    const page = await f.manager.openPage(url, { figma: { images: "selected", nodeContent: true } });
    const icons = Object.entries(page.assetMetadata!).filter(([, metadata]) => metadata.nodeId === "1:4");
    expect(icons.map(([, metadata]) => metadata.resourceRole).sort()).toEqual(["vector-export", "vector-raster-export"]);
    expect(icons.map(([asset]) => parseBridgeAsset(asset).format).sort()).toEqual(["PNG", "SVG"]);
    expect(f.exports).not.toHaveBeenCalled();
    for (const [asset] of icons) {
      const downloaded = await downloadAsset({ manager: f.manager, pageUrl: url, assetUrl: asset, config: f.config });
      expect(downloaded.sha256).toBe(createHash("sha256").update(asset.includes(".png?") ? png : svg).digest("hex"));
    }
    f.nodes.get("1:4").fills[1].visible = false;
    const singlePaint = await f.manager.openPage(url, { figma: { images: "selected", nodeContent: true } });
    expect(Object.values(singlePaint.assetMetadata!).some(metadata => metadata.resourceRole === "vector-raster-export")).toBe(false);
  });

  it("uses the plugin by default without any REST or browser request; preserves sections and full mixed typography", async () => {
    const f = await fixture();
    const api = vi.spyOn(request, "newContext"); const browser = vi.spyOn(chromium, "launch");
    const page = await f.manager.openPage(url, { figma: { images: "selected", nodeContent: true } });
    expect(page.designContext?.source).toBe("figma-local-plugin");
    const node = page.designContext!.selectedNode as any;
    expect(node.paddingLeft).toBe(0); expect(node.itemSpacing).toBe(0);
    expect(node.children[0].styledSegments.map((s: any) => [s.characters, s.fontFamily, s.fontSize])).toEqual([["A", "Inter", 12], ["B", "Noto Sans SC", 16]]);
    expect(node.children[0].fontName).toBe("MIXED");
    expect(extractFigmaSidebar({ page }).pages.map(p => [p.id, p.groupPath])).toEqual([["1:2", ["Page 1", "Module"]]]);
    expect(api).not.toHaveBeenCalled(); expect(browser).not.toHaveBeenCalled();
  });

  it("exports exact original 1x PNG, SVG and original fill bytes through normal downloads with matching SHA-256", async () => {
    const f = await fixture();
    const page = await f.manager.openPage(url, { figma: { images: "selected" } });
    const sidebar = extractFigmaSidebar({ page });
    const images = await flowThumbnailContent(f.manager, sidebar.pages, url, 10000);
    expect(images.thumbnails[0].sha256).toBe(createHash("sha256").update(png).digest("hex"));
    expect(f.exports).toHaveBeenCalledWith({ format: "PNG", constraint: { type: "SCALE", value: 1 } });
    const assets = extractAssets({ html: page.html, performanceUrls: page.performanceUrls, responses: [], assetMimeTypes: page.assetMimeTypes });
    expect(assets).toHaveLength(3);
    for (const asset of assets) {
      const saved = await downloadAsset({ manager: f.manager, pageUrl: url, assetUrl: asset.url, config: f.config });
      const expected = asset.url.includes(".svg?") ? svg : png;
      expect(await readFile(saved.path)).toEqual(expected);
      expect(saved.sha256).toBe(createHash("sha256").update(expected).digest("hex"));
    }
    expect(f.nodes.get("1:2").width).toBe(3000);
    expect(f.nodes.get("1:2").visible).toBe(true);
  });

  it("exports a boolean icon under its own ID and describes its construction paths without advertising them as independent SVGs", async () => {
    const f = await fixture();
    const icon = f.nodes.get("1:4");
    icon.type = "BOOLEAN_OPERATION";
    const operand = { id: "1:7", type: "VECTOR", name: "Construction path", visible: true, parent: icon, fills: [{ type: "IMAGE", imageHash: "a".repeat(40) }] };
    icon.children = [operand]; f.nodes.set(operand.id, operand);
    const page = await f.manager.openPage(url);
    expect(page.performanceUrls.filter(asset => asset.includes(".svg?")).map(asset => parseBridgeAsset(asset).nodeId)).toEqual([icon.id]);
    expect(page.performanceUrls.some(asset => asset.includes(".image?") && parseBridgeAsset(asset).nodeId === operand.id)).toBe(true);
    expect(page.designContext?.assetExclusions).toEqual([{ nodeId: operand.id, ownerNodeId: icon.id, reason: "boolean-operand" }]);
    expect((page.designContext!.selectedNode as any).children[1].children[0].id).toBe(operand.id);
  });

  it("retains a mask definition and its raw fill without advertising a standalone SVG export", async () => {
    const f = await fixture();
    const mask = f.nodes.get("1:4"); mask.isMask = true; mask.maskType = "ALPHA";
    mask.vectorPaths = [{ windingRule: "NONZERO", data: "M0 0H10V10H0Z" }];
    mask.fills = [{ type: "IMAGE", imageHash: "a".repeat(40) }];
    const page = await f.manager.openPage(url);
    expect(page.performanceUrls.some(asset => asset.includes(".svg?") && parseBridgeAsset(asset).nodeId === mask.id)).toBe(false);
    expect(page.performanceUrls.some(asset => asset.includes(".image?") && parseBridgeAsset(asset).nodeId === mask.id)).toBe(true);
    expect(page.designContext?.assetExclusions).toContainEqual({nodeId: mask.id, ownerNodeId: "1:2", reason: "mask-definition"});
    const raw = (page.designContext!.selectedNode as any).children.find((child: any) => child.id === mask.id);
    expect(raw.isMask).toBe(true); expect(raw.vectorPaths).toEqual(mask.vectorPaths);
    expect(mask.visible).toBe(true);
  });

  it("separates current assets from hidden reserves with exact self/ancestor reasons without removing original layers", async () => {
    const f = await fixture();
    const vector = f.nodes.get("1:4"); vector.visible = false;
    const photo = f.nodes.get("1:5");
    const group = { id: "1:8", type: "GROUP", name: "备用图标", visible: false, parent: f.nodes.get("1:2"), children: [photo] };
    photo.parent = group;
    f.nodes.set(group.id, group);
    f.nodes.get("1:2").children = [f.nodes.get("1:3"), vector, group];
    const server = createMcpServer({ config: f.config, manager: f.manager });
    const call = async (name: string, args: any) => {
      const result = await (server as any)._registeredTools[name].handler(args, {});
      expect(result.isError).not.toBe(true);
      return JSON.parse(result.content[0].text);
    };
    const data = await call("design_read_page", { url, provider: "figma", includeAssets: true, maxTextLength: 20 });
    expect(data.assets.map((a: any) => a.nodeId)).toEqual(["1:2"]);
    expect(data.hiddenAssets.map((a: any) => a.nodeId).sort()).toEqual(["1:4", "1:5"]);
    const hiddenIcon = data.hiddenAssets.find((a: any) => a.nodeId === "1:4");
    expect(hiddenIcon.usage).toBe("hidden-reserve");
    expect(hiddenIcon.downloadable).toBe(false);
    expect(hiddenIcon.hiddenReasons).toEqual([{ code: "self-hidden", nodeId: "1:4", nodeName: "icon", nodeType: "VECTOR" }]);
    expect(data.hiddenAssets.find((a: any) => a.nodeId === "1:5").hiddenReasons).toEqual([{ code: "ancestor-hidden", nodeId: "1:8", nodeName: "备用图标", nodeType: "GROUP" }]);
    expect(data.hiddenAssets.find((a: any) => a.nodeId === "1:5").downloadable).toBe(true);
    const reserveFill = data.hiddenAssets.find((a: any) => a.nodeId === "1:5");
    const fillDownload = await downloadAsset({ manager: f.manager, pageUrl: url, assetUrl: reserveFill.url, config: f.config });
    expect(await readFile(fillDownload.path)).toEqual(png);
    expect(fillDownload.sha256).toBe(createHash("sha256").update(png).digest("hex"));
    expect(data.designContext.layerVisibility).toHaveLength(5);
    expect(data.designContext.selectedNode.children[1].visible).toBe(false);
    expect(data.designContext.selectedNode.children[2].children[0].id).toBe("1:5");
    expect(data.assetCounts).toEqual({ currentPage: 1, hiddenReserve: 2, total: 3 });
    const listed = await call("design_list_assets", { url, provider: "figma", includeNetworkResources: true });
    expect(listed.assets).toEqual(data.assets);
    expect(listed.hiddenAssets).toEqual(data.hiddenAssets);
    const noAssets = await call("design_read_page", { url, provider: "figma", includeAssets: false, maxTextLength: 100 });
    expect(noAssets.assets).toEqual([]);
    expect(noAssets.hiddenAssets).toEqual([]);
    expect(noAssets.designContext.layerVisibility).toHaveLength(5);
    expect(vector.visible).toBe(false); expect(group.visible).toBe(false);
  });

  it("reads a selected hidden descendant as metadata without triggering an image export", async () => {
    const f = await fixture();
    f.nodes.get("1:1").visible = false;
    const server = createMcpServer({ config: f.config, manager: f.manager });
    const nestedUrl = url.replace("1-2", "1-4");
    const result = await (server as any)._registeredTools.design_read_page.handler({ url: nestedUrl, provider: "figma", includeAssets: true, maxTextLength: 20000 }, {});
    expect(result.isError).not.toBe(true);
    const data = JSON.parse(result.content[0].text);
    expect(data.assets).toEqual([]);
    expect(data.hiddenAssets).toHaveLength(2);
    expect(data.designContext.selectedVisibility.hiddenReasons).toEqual([{ code: "ancestor-hidden", nodeId: "1:1", nodeName: "Module", nodeType: "SECTION" }]);
    expect(data.imageChecks).toBeUndefined();
    expect(f.exports).not.toHaveBeenCalled();
    const exported = await (server as any)._registeredTools.design_export_page.handler({ url: nestedUrl, provider: "figma" }, {});
    expect(exported.isError).toBe(true);
    const error = JSON.parse(exported.content[0].text);
    expect(JSON.parse(error.details)).toMatchObject({ nodeId: "1:4", usage: "hidden-reserve", stage: "before-export", exportAttempted: false });
    expect(f.exports).not.toHaveBeenCalled();
  });

  it("classifies disabled image fills separately and keeps a shared enabled fill in current assets", async () => {
    const f = await fixture();
    const photo = f.nodes.get("1:5");
    photo.fills = [
      { type: "IMAGE", imageHash: "a".repeat(40), visible: false },
      { type: "IMAGE", imageHash: "a".repeat(40), visible: true },
      { type: "IMAGE", imageHash: "b".repeat(40), visible: false },
    ];
    const page = await f.manager.openPage(url, { figma: { images: "selected" } });
    const fills = Object.entries(page.assetMetadata!).filter(([, value]) => value.resourceRole === "image-fill");
    expect(fills).toHaveLength(2);
    expect(fills.find(([key]) => key.includes("hash=" + "a".repeat(40)))![1].usage).toBe("current-page");
    expect(fills.find(([key]) => key.includes("hash=" + "b".repeat(40)))![1].hiddenReasons).toEqual([{ code: "fill-hidden", nodeId: photo.id, nodeName: photo.name, nodeType: photo.type }]);
    expect(page.designContext!.layerVisibility!.find(layer => layer.nodeId === photo.id)!.usage).toBe("current-page");
    expect((page.designContext!.selectedNode as any).children[2].fills).toEqual(photo.fills);
  });

  it("reports hidden ancestors outside a directly selected node, and refuses to guess with an old plugin response", async () => {
    let omitAncestors = false;
    const f = await fixture({ alter: message => {
      if (omitAncestors && message.result?.node) delete message.result.ancestors;
      return message;
    } });
    f.nodes.get("1:1").visible = false;
    f.nodes.get("1:4").visible = false;
    const nestedUrl = url.replace("1-2", "1-4");
    const page = await f.manager.openPage(nestedUrl, { figma: { images: "selected" } });
    expect(page.designContext!.selectedVisibility!.hiddenReasons.map(reason => [reason.code, reason.nodeId])).toEqual([["ancestor-hidden", "1:1"], ["self-hidden", "1:4"]]);
    omitAncestors = true;
    await expect(f.manager.openPage(nestedUrl, { figma: { images: "selected" } })).rejects.toThrow(/父级可见性/);
  });

  it("retains hidden pages and fails the whole image list; failed flow writes leave the existing file untouched", async () => {
    const f = await fixture({ hidden: true });
    const page = await f.manager.openPage(url, { figma: { nodeContent: false } });
    const sidebar = extractFigmaSidebar({ page });
    expect(sidebar.pages.map(p => [p.id, p.visible])).toEqual([["1:2", true], ["1:6", false]]);
    await expect(verifyExtractedThumbnails(f.manager, sidebar.pages, url, 10000)).rejects.toMatchObject({ message: expect.stringContaining("隐藏") });
    const server = createMcpServer({ config: f.config, manager: f.manager });
    const call = (name: string, args: any) => (server as any)._registeredTools[name].handler(args, {});
    const result = await call("design_list_pages", { url, provider: "figma", includeThumbnails: true });
    expect(result.isError).toBe(true);
    // Seed through the public tool, then try to add a node whose image fails.
    const initial = await call("design_connect_pages", { projectUrl: url, provider: "figma", fromPageId: "1:2", toPageId: "1:2", description: "" });
    expect(initial.isError).not.toBe(true);
    const data = JSON.parse(initial.content[0].text);
    const flowPath = data.path || data.flowPath;
    expect(flowPath).toBeTruthy();
    const before = await readFile(flowPath);
    const failure = await call("design_connect_pages", { projectUrl: url, provider: "figma", fromPageId: "1:2", toPageId: "1:6", description: "" });
    expect(failure.isError).toBe(true);
    expect(await readFile(flowPath)).toEqual(before);
  });

  it("rejects changed revisions, wrong-file references and disconnected session assets", async () => {
    const f = await fixture();
    const page = await f.manager.openPage(url);
    const asset = extractFigmaSidebar({ page }).pages[0].thumbnailUrl!;
    expect(() => parseBridgeAsset(asset, url.replace(fileKey, "other"))).toThrow();
    f.events.documentchange();
    await expect(f.manager.requestAsset(asset, url)).rejects.toThrow(/修改/);
    const current = await f.manager.openPage(url);
    const currentAsset = extractFigmaSidebar({ page: current }).pages[0].thumbnailUrl!;
    f.ws!.close(); await once(f.ws!, "close");
    await expect(f.manager.requestAsset(currentAsset, url)).rejects.toThrow(/未连接|没有连接/);
  });

  it.each(["wrong-node", "invalid-png", "wrong-mime", "scaled", "oversize"])("rejects %s export without substituting a resource", async (failure) => {
    const f = await fixture({ alter: message => {
      const image = message.result?.image;
      if (image) {
        if (failure === "wrong-node") image.node.id = "9:9";
        if (failure === "invalid-png") { image.base64 = Buffer.from("not png").toString("base64"); image.byteLength = 7; }
        if (failure === "wrong-mime") image.mimeType = "image/jpeg";
        if (failure === "scaled") image.scale = 0.5;
        if (failure === "oversize") image.base64 = "a".repeat(4 * Math.ceil(f.config.maxDownloadBytes / 3) + 4);
      }
      return message;
    } });
    const page = await f.manager.openPage(url);
    await expect(f.manager.requestAsset(extractFigmaSidebar({ page }).pages[0].thumbnailUrl!, url)).rejects.toThrow();
  });

  it("requires pairing and shares one broker between separate client instances", async () => {
    const f = await fixture();
    expect((await fetch(`http://127.0.0.1:${f.port}/status`)).status).toBe(401);
    const other = createFigmaBridgeClient(f.config);
    const one = await f.client.ensure(); const two = await other.ensure();
    expect(one.pid).toBe(two.pid); expect(one.files[0].session).toBe(two.files[0].session);
    expect(JSON.stringify(one)).not.toContain(f.token);
    await expect(other.command("wrong-file", "GET_DOCUMENT")).rejects.toThrow(/未连接/);
  });

  it("keeps an active native relay connected using application heartbeats when control pongs are unavailable", async () => {
    const f = await fixture({ heartbeatMs: 30, applicationHeartbeat: true });
    const initial = (await f.client.ensure()).files[0].session;
    await new Promise(resolve => setTimeout(resolve, 180));
    expect((await f.client.ensure()).files[0]?.session).toBe(initial);
    expect((await f.client.command(fileKey, "GET_NODE", { nodeId: "1:2", full: false })).node.id).toBe("1:2");
  });

  it("preserves exact instance-child IDs when downloading icons", async () => {
    const f = await fixture();
    const nestedId = "I1:20;3:40";
    const vector = f.nodes.get("1:4");
    f.nodes.delete(vector.id); vector.id = nestedId; f.nodes.set(nestedId, vector);
    const page = await f.manager.openPage(url);
    const asset = page.performanceUrls.find(value => value.includes(".svg?"))!;
    expect(parseBridgeAsset(asset).nodeId).toBe(nestedId);
    expect((await f.manager.requestAsset(asset, url)).body).toEqual(svg);
  });

  it("exports discovered instance children without another asynchronous ID resolution, and invalidates references on changes", async () => {
    const f = await fixture();
    const nestedId = "I1:20;3:40;5:60";
    const vector = f.nodes.get("1:4");
    f.nodes.delete(vector.id); vector.id = nestedId; f.nodes.set(nestedId, vector);
    const lookup = vi.fn(async (id: string) => {
      if (id === nestedId) throw new Error("Unable to establish connection to Figma after 10 seconds");
      return f.nodes.get(id);
    });
    f.figma.getNodeByIdAsync = lookup;
    const page = await f.manager.openPage(url);
    const asset = page.performanceUrls.find(value => value.includes(".svg?"))!;
    expect(parseBridgeAsset(asset).nodeId).toBe(nestedId);
    expect((await f.manager.requestAsset(asset, url)).body).toEqual(svg);
    expect(lookup).not.toHaveBeenCalledWith(nestedId);
    f.events.documentchange();
    await expect(f.client.command(fileKey, "GET_NODE", { nodeId: nestedId, full: false })).rejects.toThrow(/Unable to establish/);
    expect(lookup).toHaveBeenCalledWith(nestedId);
  });

  it("does not resolve a pending request with a response from another connected file", async () => {
    const f = await fixture({ alter: msg => msg.id ? { type: "IGNORED" } : msg, timeoutMs: 60 });
    const second = new WebSocket(`ws://127.0.0.1:${f.port}/plugin?token=${f.token}`);
    cleanups.push(async () => { second.terminate(); });
    await once(second, "open");
    second.send(JSON.stringify({ type: "FILE_INFO", data: { fileKey: "wrong-file", fileName: "Other", revision: 0, identitySource: "plugin" } }));
    f.ws!.on("message", raw => { const msg = JSON.parse(raw.toString()); if (msg.id) second.send(JSON.stringify({ id: msg.id, result: { fileKey, revision: 0, document: {} } })); });
    await expect(f.client.command(fileKey, "GET_DOCUMENT")).rejects.toThrow(/超时/);
    await expect(f.client.command(fileKey, "GET_DOCUMENT")).rejects.toThrow(/仍在处理/);
  });

  it("generates a development-only localhost allowlist matching the actual plugin connection, and repairs old install files", async () => {
    const f = await fixture({ withPlugin: false });
    await cp(new URL("../figma-plugin/", import.meta.url), join(f.folder, "figma-plugin"), { recursive: true });
    const prepared = await f.client.preparePlugin(url);
    const manifest = JSON.parse(await readFile(prepared.manifestPath, "utf8"));
    expect(manifest.networkAccess.allowedDomains).toEqual(["none"]);
    expect(manifest.networkAccess.devAllowedDomains).toEqual([`ws://localhost:${f.port}`]);
    const ui = await readFile(join(f.folder, ".lanhu", "figma-plugin", "ui.html"), "utf8");
    const installFiles = ["manifest.json", "code.js", "ui.html", "web-scripter.js", "web-setup.html"].map(name => join(f.folder, ".lanhu", "figma-plugin", name));
    const beforeStatus = await Promise.all(installFiles.map(async path => (await stat(path)).mtimeMs));
    await new Promise(resolve => setTimeout(resolve, 20));
    await f.client.preparePlugin(url);
    expect(await Promise.all(installFiles.map(async path => (await stat(path)).mtimeMs))).toEqual(beforeStatus);
    expect(ui).toContain("new WebSocket('ws://localhost:' + config.port");
    expect(ui).not.toContain("ws://127.0.0.1:");
    const socket = new WebSocket(`ws://localhost:${f.port}/plugin?token=${f.token}`);
    cleanups.push(async () => { if (socket.readyState !== WebSocket.CLOSED) { const closed = once(socket, "close"); socket.terminate(); await closed; } });
    socket.on("message", raw => {
      const message = JSON.parse(raw.toString());
      if (message.type === "SERVER_HELLO") socket.send(JSON.stringify({ type: "FILE_INFO", data: { fileKey, fileName: "Manifest regression", revision: 0, identitySource: "plugin" } }));
      if (message.id) socket.send(JSON.stringify({ id: message.id, result: { fileKey, revision: 0, node: { id: "1:2" } } }));
    });
    await once(socket, "open");
    for (let attempt = 0; attempt < 50 && !(await f.client.ensure()).files.length; attempt++) await new Promise(resolve => setTimeout(resolve, 5));
    expect((await f.client.command(fileKey, "GET_NODE", { nodeId: "1:2" })).node.id).toBe("1:2");
    const ipv4 = await fetch(`http://127.0.0.1:${f.port}/status`, { headers: { authorization: `Bearer ${f.token}` } }).then(response => response.json()) as any;
    const localhost = await fetch(`http://localhost:${f.port}/status`, { headers: { authorization: `Bearer ${f.token}` } }).then(response => response.json()) as any;
    expect(localhost.files).toEqual(ipv4.files);
    expect((await fetch(`http://localhost:${f.port}/status`)).status).toBe(401);
    const session = (await f.client.ensure()).files[0].session;
    await writeFile(prepared.manifestPath, JSON.stringify({ networkAccess: { allowedDomains: ["http://127.0.0.1:19431"] } }));
    const repaired = await f.client.preparePlugin(url);
    expect(JSON.parse(await readFile(repaired.manifestPath, "utf8")).networkAccess).toEqual(manifest.networkAccess);
    expect((await f.client.ensure()).files[0].session).toBe(session);
  });

  it("runs the generated Scripter web script with the documented window-worker interface, without showUI or manifest import", async () => {
    const f = await fixture({ withPlugin: false });
    await cp(new URL("../figma-plugin/", import.meta.url), join(f.folder, "figma-plugin"), { recursive: true });
    const prepared = await f.client.preparePlugin(url);
    expect(JSON.stringify(prepared)).not.toContain(f.token);
    const script = await readFile(prepared.web.scriptPath, "utf8");
    const html = await readFile(prepared.web.setupPath, "utf8");
    expect(html).toContain("复制完整桥接脚本");
    expect(script).not.toContain("figma.showUI");
    f.figma.showUI.mockClear();
    let workerSocket: WebSocket | undefined;
    const createWindow = (_options: unknown, workerFunction: (w: any) => Promise<void>) => {
      let release!: () => void;
      const windowPromise: any = new Promise<void>(resolve => { release = resolve; });
      const elements: Record<string, any> = { status: {}, url: { value: "" }, confirm: {} };
      let first: ((value: unknown) => void) | undefined;
      const queue: unknown[] = [];
      const w: any = {
        document: { body: {}, getElementById: (id: string) => elements[id] }, URL,
        WebSocket: class extends WebSocket { constructor(address: string) { super(address); workerSocket = this; } },
        send: (data: unknown) => windowPromise.onmessage?.({ data }),
        recv: () => queue.length ? Promise.resolve(queue.shift()) : new Promise(resolve => { first = resolve; }),
      };
      windowPromise.send = (data: unknown) => {
        if (first) { const done = first; first = undefined; done(data); }
        else if (w.onmessage) w.onmessage({ data });
        else queue.push(data);
      };
      windowPromise.close = () => { workerSocket?.terminate(); release(); };
      cleanups.push(async () => windowPromise.close());
      void workerFunction(w);
      return windowPromise;
    };
    const running = runInNewContext(`(async function(){${script}\n})()`, { figma: f.figma, createWindow, setTimeout, clearTimeout, URL, WebSocket });
    running.catch(() => undefined);
    for (let attempt = 0; attempt < 100 && !(await f.client.ensure()).files.length; attempt++) await new Promise(resolve => setTimeout(resolve, 5));
    const page = await f.manager.openPage(url, { figma: { images: "selected" } });
    const original = await f.manager.requestAsset(extractFigmaSidebar({ page }).pages[0].thumbnailUrl!, url);
    expect(original.body).toEqual(png);
    expect(page.designContext?.source).toBe("figma-local-plugin");
    expect(f.figma.showUI).not.toHaveBeenCalled();
    expect(f.exports).toHaveBeenCalledWith({ format: "PNG", constraint: { type: "SCALE", value: 1 } });
  });
});
