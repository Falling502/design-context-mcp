/* Read/export subset adapted from southleft/figma-console-mcp (MIT).
 * Copyright (c) 2025 Figma Console MCP Contributors.
 * See THIRD_PARTY_NOTICES.md for the full license and pinned source.
 * No EXECUTE_CODE, design writes, screenshots or automatic image scaling.
 */
function createDesignContextBridge(figma, emit) {
figma.skipInvisibleInstanceChildren = false;
var revision = 0;
var confirmedFileKey = null;
var identitySource = "plugin";
var activeRequest = false;
var nodeReferences = new Map();
function automaticFileKey() {
  // Some development plugins cannot read this restricted getter.
  try { return figma.fileKey || null; } catch (_) { return null; }
}
function fileKey() { return automaticFileKey() || confirmedFileKey; }
function fileInfo() {
  return { fileKey: fileKey(), fileName: figma.root.name, revision: revision, identitySource: identitySource };
}
function clone(value) {
  return JSON.parse(JSON.stringify(value, function (_key, item) { return typeof item === "symbol" ? "MIXED" : item; }));
}
var fields = [
  "visible", "locked", "opacity", "blendMode", "isMask", "maskType", "clipsContent",
  "x", "y", "width", "height", "rotation", "relativeTransform", "absoluteTransform", "absoluteBoundingBox", "absoluteRenderBounds",
  "layoutMode", "layoutWrap", "layoutPositioning", "layoutAlign", "layoutGrow", "layoutSizingHorizontal", "layoutSizingVertical", "constraints",
  "primaryAxisSizingMode", "counterAxisSizingMode", "primaryAxisAlignItems", "counterAxisAlignItems", "counterAxisAlignContent",
  "paddingLeft", "paddingRight", "paddingTop", "paddingBottom", "itemSpacing", "counterAxisSpacing", "minWidth", "maxWidth", "minHeight", "maxHeight",
  "fills", "strokes", "strokeWeight", "strokeAlign", "strokeCap", "strokeJoin", "dashPattern", "strokeTopWeight", "strokeRightWeight", "strokeBottomWeight", "strokeLeftWeight",
  "cornerRadius", "topLeftRadius", "topRightRadius", "bottomLeftRadius", "bottomRightRadius", "cornerSmoothing", "effects",
  "characters", "fontName", "fontSize", "fontWeight", "lineHeight", "letterSpacing", "textAlignHorizontal", "textAlignVertical", "textAutoResize", "textTruncation", "maxLines", "textCase", "textDecoration", "paragraphIndent", "paragraphSpacing",
  "textStyleId", "fillStyleId", "strokeStyleId", "effectStyleId", "gridStyleId", "boundVariables", "explicitVariableModes",
  "componentProperties", "componentPropertyDefinitions", "variantProperties", "exportSettings", "reactions", "vectorPaths", "booleanOperation"
];
function serializeNode(n, full) {
  // Keep the actual discovered node, including nested instance-child IDs.
  // Resolving those IDs again can require an unavailable Figma connection.
  nodeReferences.set(n.id, n);
  var result = { id: n.id, type: n.type === "PAGE" ? "CANVAS" : n.type, name: n.name };
  var errors = [];
  for (var i = 0; i < fields.length; i++) {
    var key = fields[i];
    try { if (key in n && n[key] !== undefined) result[key] = clone(n[key]); }
    catch (error) { errors.push({ property: key, message: String(error.message || error) }); }
  }
  // Upstream DEEP_GET_COMPONENT typography extraction, preserving mixed
  // per-character styles rather than guessing a single font for the layer.
  if (n.type === "TEXT") {
    try {
      var typoFields = ["fontName", "fontSize", "fontWeight", "textDecoration", "textCase", "lineHeight", "letterSpacing", "fills", "textStyleId", "fillStyleId"];
      result.styledSegments = n.getStyledTextSegments(typoFields).map(function (s) {
        var o = clone(s);
        if (s.fontName) { o.fontFamily = s.fontName.family; o.fontStyle = s.fontName.style; }
        return o;
      });
    } catch (error) { errors.push({ property: "styledSegments", message: String(error.message || error) }); }
  }
  if ("children" in n) {
    // Directory discovery walks grouping containers, stopping at the first
    // artboard; full node reads have no artificial depth/child limit.
    var expand = full || ["DOCUMENT", "PAGE", "SECTION", "GROUP"].indexOf(n.type) !== -1;
    if (expand) result.children = n.children.map(function (child) { return serializeNode(child, full); });
    else result.childrenOmitted = n.children.length;
  }
  if (errors.length) result.propertyErrors = errors;
  return result;
}
async function getNode(id) {
  if (!/^I?\d+:\d+(?:;\d+:\d+)*$/.test(id || "")) throw new Error("必须提供准确 node ID");
  var node = nodeReferences.get(id);
  if (node && node.removed === true) { nodeReferences.delete(id); node = null; }
  if (!node) node = figma.getNodeByIdAsync ? await figma.getNodeByIdAsync(id) : figma.getNodeById(id);
  if (!node || node.id !== id) throw new Error("目标节点不存在：" + id);
  nodeReferences.set(id, node);
  return node;
}
function assertUnchanged(expected) {
  if (expected !== revision) throw new Error("设计文件已修改，请重新读取页面");
}
function mimeForBytes(bytes) {
  if (bytes[0] === 137 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71) return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (bytes[0] === 71 && bytes[1] === 73 && bytes[2] === 70) return "image/gif";
  if (bytes[0] === 82 && bytes[1] === 73 && bytes[8] === 87 && bytes[9] === 69) return "image/webp";
  throw new Error("不支持的原始图片格式，不转换或替换原图");
}
async function execute(method, params) {
  if (!fileKey() || fileKey() !== params.fileKey) throw new Error("目标文件与运行插件的文件不一致");
  assertUnchanged(params.revision);
  var startedRevision = revision;
  var result;
  if (method === "GET_FILE_INFO") result = fileInfo();
  else if (method === "GET_DOCUMENT") {
    if (figma.loadAllPagesAsync) await figma.loadAllPagesAsync();
    result = { name: figma.root.name, document: serializeNode(figma.root, false) };
  } else if (method === "GET_NODE") {
    var selected = await getNode(params.nodeId);
    var ancestors = [], parentNode = selected.parent;
    while (parentNode) {
      var parentInfo = { id: parentNode.id, name: parentNode.name, type: parentNode.type };
      if (typeof parentNode.visible === "boolean") parentInfo.visible = parentNode.visible;
      ancestors.unshift(parentInfo);
      parentNode = parentNode.parent;
    }
    result = { node: serializeNode(selected, params.full !== false), ancestors: ancestors };
  } else if (method === "EXPORT_NODE" || method === "GET_IMAGE") {
    var node = await getNode(params.nodeId);
    var bytes, format, mimeType;
    if (method === "EXPORT_NODE") {
      if (params.format !== "PNG" && params.format !== "SVG") throw new Error("仅支持原始 PNG/SVG 官方导出");
      if (!("exportAsync" in node) || node.type === "PAGE" || node.type === "DOCUMENT") throw new Error("请指定单个画板或元素，不将整张画布作为页面替代");
      // Preserve the node and its visibility. Never clone, unhide, resize,
      // screenshot or fall back to another node when exportAsync fails.
      var ancestor = node;
      while (ancestor && ancestor.type !== "DOCUMENT") {
        if (ancestor.visible === false) throw new Error("目标节点或父级已隐藏，无法提取原图：" + node.id + "；隐藏层：" + ancestor.name + " (" + ancestor.id + ")；导出前检查，未调用 exportAsync");
        ancestor = ancestor.parent;
      }
      format = params.format;
      var exportSettings = format === "PNG" ? { format: "PNG", constraint: { type: "SCALE", value: 1 } } : { format: "SVG", svgOutlineText: false };
      bytes = await node.exportAsync(exportSettings);
      mimeType = format === "PNG" ? "image/png" : "image/svg+xml";
    } else {
      var fills = "fills" in node && Array.isArray(node.fills) ? node.fills : [];
      if (!fills.some(function (fill) { return fill.type === "IMAGE" && fill.imageHash === params.imageHash; })) throw new Error("图片不属于所选图层的填充");
      var image = figma.getImageByHash(params.imageHash);
      if (!image) throw new Error("节点原始图片不存在");
      bytes = await image.getBytesAsync();
      format = "IMAGE"; mimeType = mimeForBytes(bytes);
    }
    if (!bytes.length || bytes.length > params.maxBytes) throw new Error("原图为空或超过大小限制；不会自动缩图");
    result = { image: { base64: figma.base64Encode(bytes), byteLength: bytes.length, format: format, mimeType: mimeType, scale: 1, node: { id: node.id, name: node.name, type: node.type }, imageHash: method === "GET_IMAGE" ? params.imageHash : undefined } };
  } else throw new Error("不支持的只读命令");
  assertUnchanged(startedRevision);
  return Object.assign({}, result, fileInfo());
}
var receive = async function (msg) {
  if (msg.type === "IDENTIFY") {
    try {
      if (msg.fileKey && !/^[A-Za-z0-9_-]+$/.test(msg.fileKey)) throw new Error("文件标识格式无效");
      var actualFileKey = automaticFileKey();
      if (actualFileKey && msg.fileKey && actualFileKey !== msg.fileKey) throw new Error("粘贴的链接与当前文件不一致");
      confirmedFileKey = msg.fileKey || confirmedFileKey;
      identitySource = actualFileKey ? "plugin" : "user-confirmed";
      emit({ type: "FILE_INFO", data: fileInfo() });
    } catch (error) { emit({ type: "IDENTITY_ERROR", error: String(error.message || error) }); }
    return;
  }
  if (msg.type !== "COMMAND" || !msg.id) return;
  if (activeRequest) { emit({ id: msg.id, error: "插件忙，未执行请求" }); return; }
  activeRequest = true;
  try { emit({ id: msg.id, result: await execute(msg.method, msg.params || {}) }); }
  catch (error) { emit({ id: msg.id, error: String(error.message || error) }); }
  finally { activeRequest = false; }
};
// Dynamic-page plugins need all pages loaded before documentchange listeners.
function documentChanged() {
    revision++;
    nodeReferences.clear();
    emit({ type: "DOCUMENT_CHANGE", revision: revision });
}
Promise.resolve().then(function () { if (figma.loadAllPagesAsync) return figma.loadAllPagesAsync(); }).then(function () {
  figma.on("documentchange", documentChanged);
  emit({ type: "FILE_INFO", data: fileInfo() });
}).catch(function (error) { emit({ type: "IDENTITY_ERROR", error: String(error.message || error) }); });
return { receive: receive, close: function () { nodeReferences.clear(); if (figma.off) figma.off("documentchange", documentChanged); } };
}

// DESKTOP_ENTRY: the same read-only runtime is also used in Scripter on web.
figma.showUI(__html__, { width: 380, height: 330, themeColors: true });
var uiSession = null;
var runtime, startupError;
function sendToUI(message) {
  if (uiSession) figma.ui.postMessage(Object.assign({}, message, { uiSession: uiSession }));
}
figma.ui.onmessage = function (message) {
  if (!message || typeof message !== "object") return;
  if (message.type === "IDENTIFY" && /^[a-f0-9]{32}$/.test(message.uiSession || "")) uiSession = message.uiSession;
  if (!uiSession || message.uiSession !== uiSession) return;
  if (startupError) sendToUI({ type: "IDENTITY_ERROR", error: "插件初始化失败：" + startupError });
  else if (runtime) return runtime.receive(message);
};
try { runtime = createDesignContextBridge(figma, sendToUI); }
catch (error) { startupError = String(error.message || error); }
