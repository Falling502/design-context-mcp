import type { AppConfig } from "../config.js";
import type { BrowserPageOptions, LoadedPage } from "../browser.js";
import type { FigmaBridgeClient } from "../figma-bridge-client.js";
import { bridgeAssetUrl } from "../figma-bridge-protocol.js";
import { McpError } from "../errors.js";
import { extractFigmaSidebar, figmaRoute, findFigmaNode } from "./figma.js";
import { classifyFigmaLayers, findFigmaPath, type VisibilityNode } from "../figma-visibility.js";
import type { AssetMetadata, LayerVisibility } from "../types.js";

export function createFigmaPluginProvider(config: AppConfig, bridge: FigmaBridgeClient) {
  return {
    openPage: async (url: string, viewport = config.viewport, options: BrowserPageOptions["figma"] = {}): Promise<LoadedPage> => {
      const { fileKey, nodeId } = figmaRoute(url);
      if (!/^[A-Za-z0-9_-]+$/.test(fileKey) || (nodeId && !/^I?\d+:\d+(?:;\d+:\d+)*$/.test(nodeId))) throw new McpError("INVALID_URL", "Figma 文件或节点标识格式无效。", "提供准确的 /design/<fileKey>?node-id=... 链接。");
      const snapshot = await bridge.command(fileKey, "GET_DOCUMENT");
      if (snapshot.document?.type !== "DOCUMENT" || !Array.isArray(snapshot.document.children)) throw new McpError("SIDEBAR_UNAVAILABLE", "Figma 插件没有返回完整页面目录。", "在目标文件重新运行插件。");
      let selected = nodeId ? findFigmaNode(snapshot.document, nodeId) : undefined;
      let ancestors = nodeId ? findFigmaPath(snapshot.document, nodeId)?.slice(0, -1) : undefined;
      if (nodeId && (options.nodeContent !== false || !selected)) {
        const value = await bridge.command(fileKey, "GET_NODE", { nodeId, full: options.nodeContent !== false, session: snapshot.session, revision: snapshot.revision });
        if (value.node?.id !== nodeId) throw new McpError("PAGE_NOT_FOUND", "Figma 插件没有返回指定节点。", "确认节点仍存在；不会替换节点。");
        selected = value.node;
        if (Array.isArray(value.ancestors)) ancestors = value.ancestors;
      }
      if (selected && !ancestors) throw new McpError("PROVIDER_UNAVAILABLE", "当前插件未提供所选节点的父级可见性，无法可靠区分隐藏备用内容。", "重新生成并运行 Design Context Bridge，以读取准确祖先信息；不会猜测节点是否可见。");
      const layerVisibility = selected ? classifyFigmaLayers(selected as unknown as VisibilityNode, ancestors) : new Map<string, LayerVisibility>();
      const selectedVisibility = nodeId ? layerVisibility.get(nodeId) : undefined;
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
      page.assetMetadata = {};
      const directoryVisibility = classifyFigmaLayers(snapshot.document);
      const addAsset = (asset: string, mimeType: string, visibility: LayerVisibility, role: AssetMetadata["resourceRole"], fillHidden = false) => {
        if (!page.performanceUrls.includes(asset)) page.performanceUrls.push(asset);
        page.assetMimeTypes![asset] = mimeType;
        const hiddenReasons = [...visibility.hiddenReasons, ...(fillHidden ? [{ code: "fill-hidden" as const, nodeId: visibility.nodeId, nodeName: visibility.nodeName, nodeType: visibility.nodeType }] : [])];
        const current = page.assetMetadata![asset];
        // The same fill hash can occur more than once on a node. Keep the
        // resource current if at least one occurrence is actually enabled.
        const metadata: AssetMetadata = { ...visibility, resourceRole: role, hiddenReasons, effectiveVisible: hiddenReasons.length === 0, usage: hiddenReasons.length ? "hidden-reserve" : "current-page" };
        if (!current || current.usage === "hidden-reserve") page.assetMetadata![asset] = metadata;
      };
      for (const [id, imageUrl] of Object.entries(images)) {
        const visibility = layerVisibility.get(id) || directoryVisibility.get(id);
        if (!visibility) throw new McpError("ELEMENT_UNAVAILABLE", "页面图片缺少节点可见性信息：" + id, "重新读取完整页面目录。");
        addAsset(imageUrl, "image/png", visibility, "page-image");
      }
      const assetExclusions: NonNullable<NonNullable<LoadedPage["designContext"]>["assetExclusions"]> = [];
      const addNodeAssets = (node: any, booleanOwner?: string, parentId?: string) => {
        if (mode === "none") return;
        const visibility = layerVisibility.get(node.id)!;
        for (const fill of Array.isArray(node.fills) ? node.fills : []) if (fill.type === "IMAGE" && typeof fill.imageHash === "string") {
          const asset = makeAsset(node.id, "IMAGE", fill.imageHash);
          addAsset(asset, "image/*", visibility, "image-fill", fill.visible === false);
        }
        if (["VECTOR", "BOOLEAN_OPERATION", "ELLIPSE", "STAR", "POLYGON", "LINE"].includes(node.type) || (Array.isArray(node.exportSettings) && node.exportSettings.some((setting: any) => setting.format === "SVG"))) {
          if (node.isMask === true) assetExclusions.push({ nodeId: node.id, ownerNodeId: parentId || node.id, reason: "mask-definition" });
          else if (booleanOwner) assetExclusions.push({ nodeId: node.id, ownerNodeId: booleanOwner, reason: "boolean-operand" });
          else {
            const asset = makeAsset(node.id, "SVG"); addAsset(asset, "image/svg+xml", visibility, "vector-export");
            // Overlapping paints may rasterize differently in an external SVG
            // renderer. Preserve the original SVG and offer the exact node's
            // official PNG too; neither is a screenshot or a replacement node.
            if ((Array.isArray(node.fills) ? node.fills : []).filter((fill: any) => fill.visible !== false && fill.opacity !== 0).length > 1) {
              addAsset(makeAsset(node.id, "PNG"), "image/png", visibility, "vector-raster-export");
            }
          }
        }
        // Boolean operands remain in full node JSON and retain original
        // image fills. The Boolean icon has its own exact official SVG;
        // its construction paths are not independent rendered resources.
        const owner = booleanOwner || (node.type === "BOOLEAN_OPERATION" ? node.id : undefined);
        for (const child of Array.isArray(node.children) ? node.children : []) addNodeAssets(child, owner, node.id);
      };
      if (selected) addNodeAssets(selected);
      const finalSidebar = extractFigmaSidebar({ page });
      page.text = JSON.stringify({ source: "figma-local-plugin", fileKey, revision: snapshot.revision, pages: finalSidebar.pages, selectedNode: selected ?? null });
      page.designContext = { source: "figma-local-plugin", selectedNodeId: nodeId || null, selectedNode: selected ?? null, ...(nodeId && images[nodeId] && selectedVisibility?.effectiveVisible ? { selectedNodeImage: { nodeId, sourceUrl: images[nodeId] } } : {}), ...(selectedVisibility ? { selectedVisibility, layerVisibility: [...layerVisibility.values()] } : {}), ...(assetExclusions.length ? { assetExclusions } : {}), plugin: { fileKey, session: snapshot.session, revision: snapshot.revision, identitySource: snapshot.identitySource, schema: "figma-plugin-api" } };
      return page;
    },
  };
}
