import type { AppConfig } from "../config.js";
import type { BrowserPageOptions, LoadedPage } from "../browser.js";
import type { FigmaBridgeClient } from "../figma-bridge-client.js";
import { bridgeAssetUrl } from "../figma-bridge-protocol.js";
import { McpError } from "../errors.js";
import { extractFigmaSidebar, figmaRoute, findFigmaNode } from "./figma.js";

export function createFigmaPluginProvider(config: AppConfig, bridge: FigmaBridgeClient) {
  return {
    openPage: async (url: string, viewport = config.viewport, options: BrowserPageOptions["figma"] = {}): Promise<LoadedPage> => {
      const { fileKey, nodeId } = figmaRoute(url);
      if (!/^[A-Za-z0-9_-]+$/.test(fileKey) || (nodeId && !/^I?\d+:\d+(?:;\d+:\d+)*$/.test(nodeId))) throw new McpError("INVALID_URL", "Figma 文件或节点标识格式无效。", "提供准确的 /design/<fileKey>?node-id=... 链接。");
      const snapshot = await bridge.command(fileKey, "GET_DOCUMENT");
      if (snapshot.document?.type !== "DOCUMENT" || !Array.isArray(snapshot.document.children)) throw new McpError("SIDEBAR_UNAVAILABLE", "Figma 插件没有返回完整页面目录。", "在目标文件重新运行插件。");
      let selected = nodeId ? findFigmaNode(snapshot.document, nodeId) : undefined;
      if (nodeId && (options.nodeContent !== false || !selected)) {
        const value = await bridge.command(fileKey, "GET_NODE", { nodeId, full: options.nodeContent !== false, session: snapshot.session, revision: snapshot.revision });
        if (value.node?.id !== nodeId) throw new McpError("PAGE_NOT_FOUND", "Figma 插件没有返回指定节点。", "确认节点仍存在；不会替换节点。");
        selected = value.node;
      }
      const unsupported = async (): Promise<never> => { throw new McpError("ELEMENT_UNAVAILABLE", "Figma 插件模式使用 design_read_page 读取节点样式。", "使用准确节点 URL 读取字体、间距、布局、填充和完整子图层。"); };
      const page: LoadedPage = {
        url, title: snapshot.fileName, html: "", text: "", links: [], viewport, performanceUrls: [], responses: [],
        // These records contain real Plugin API data, not network recordings.
        apiResponses: [{ url, status: 200, contentType: "application/json", json: { name: snapshot.fileName, document: snapshot.document } }],
        listElements: unsupported, inspectElement: unsupported, inspectElements: unsupported,
        screenshot: async () => { throw new McpError("PROVIDER_UNAVAILABLE", "插件模式仅提供节点官方导出，不提供浏览器截图。", "使用 design_export_page 或 design_download_asset。"); },
        close: async () => undefined,
      };
      if (selected) page.apiResponses.push({ url, status: 200, contentType: "application/json", json: { nodes: { [nodeId!]: { document: selected } } } });
      const sidebar = extractFigmaSidebar({ page, includeThumbnails: false });
      const mode = options.images || "all";
      const ids = mode === "none" ? [] : mode === "selected" ? selected && !["CANVAS", "DOCUMENT"].includes(String(selected.type)) ? [nodeId!] : [] : sidebar.pages.map(item => item.id);
      const makeAsset = (id: string, format: "PNG" | "SVG" | "IMAGE", imageHash?: string) => bridgeAssetUrl({ fileKey, nodeId: id, format, session: snapshot.session, revision: snapshot.revision, ...(imageHash ? { imageHash } : {}) });
      const images = Object.fromEntries(ids.map(id => [id, makeAsset(id, "PNG")]));
      page.apiResponses.push({ url, status: 200, contentType: "application/json", json: { images } });
      page.links = sidebar.pages.map(item => ({ href: item.pageUrl, text: item.name }));
      page.assetMimeTypes = {};
      for (const imageUrl of Object.values(images)) { page.performanceUrls.push(imageUrl); page.assetMimeTypes[imageUrl] = "image/png"; }
      const assetExclusions: NonNullable<NonNullable<LoadedPage["designContext"]>["assetExclusions"]> = [];
      const addNodeAssets = (node: any, booleanOwner?: string) => {
        if (mode === "none") return;
        for (const fill of Array.isArray(node.fills) ? node.fills : []) if (fill.type === "IMAGE" && typeof fill.imageHash === "string") {
          const asset = makeAsset(node.id, "IMAGE", fill.imageHash);
          if (!page.performanceUrls.includes(asset)) page.performanceUrls.push(asset);
          page.assetMimeTypes![asset] = "image/*";
        }
        if (["VECTOR", "BOOLEAN_OPERATION", "ELLIPSE", "STAR", "POLYGON", "LINE"].includes(node.type) || (Array.isArray(node.exportSettings) && node.exportSettings.some((setting: any) => setting.format === "SVG"))) {
          if (booleanOwner) assetExclusions.push({ nodeId: node.id, ownerNodeId: booleanOwner, reason: "boolean-operand" });
          else { const asset = makeAsset(node.id, "SVG"); page.performanceUrls.push(asset); page.assetMimeTypes![asset] = "image/svg+xml"; }
        }
        // Boolean operands remain in full node JSON and retain original
        // image fills. The Boolean icon has its own exact official SVG;
        // its construction paths are not independent rendered resources.
        const owner = booleanOwner || (node.type === "BOOLEAN_OPERATION" ? node.id : undefined);
        for (const child of Array.isArray(node.children) ? node.children : []) addNodeAssets(child, owner);
      };
      if (selected) addNodeAssets(selected);
      const finalSidebar = extractFigmaSidebar({ page });
      page.text = JSON.stringify({ source: "figma-local-plugin", fileKey, revision: snapshot.revision, pages: finalSidebar.pages, selectedNode: selected ?? null });
      page.designContext = { source: "figma-local-plugin", selectedNodeId: nodeId || null, selectedNode: selected ?? null, ...(nodeId && images[nodeId] ? { selectedNodeImage: { nodeId, sourceUrl: images[nodeId] } } : {}), ...(assetExclusions.length ? { assetExclusions } : {}), plugin: { fileKey, session: snapshot.session, revision: snapshot.revision, identitySource: snapshot.identitySource, schema: "figma-plugin-api" } };
      return page;
    },
  };
}
