import type { BrowserElement, ImplementationResource } from "./implementation-browser.js";
import { classifyFigmaLayers } from "./figma-visibility.js";
import type { AssetSummary, LayerVisibility } from "./types.js";
import { cardBackground, type BackgroundImageLayer, type CardBackground } from "./card-background.js";
import { DEFAULT_CODE_RULES, type CodeRules } from "./code-rules/config.js";

export const IMPLEMENTATION_RULES = [
  "按业务语义组织 main/section/article/button 等元素；设计 GROUP/FRAME 不等于必须新增 DOM 容器。",
  "优先正常文档流、Flex/Grid、gap 和容器 padding；设计绝对坐标用于核对，不逐层复制成 absolute/top/left。",
  "卡片底色、渐变、边框和圆角优先写在卡片本身；真正覆盖的装饰/角标才使用 relative 容器和 absolute 子元素。",
  "卡片有启用的背景图片时优先下载并使用该节点原图（CSS/WXSS background-image 或等效图片层）；纯色只作为真实底色，不能用纯色/渐变替代背景原图。按设计 FILL/FIT/TILE/CROP、透明度和叠层顺序还原，找不到原图就报缺失。",
  "图片保持原始来源和宽高比，多图叠放只按真实层序、透明度和遮罩；不把整页原图当实现背景。",
  "可见矢量图标使用其自身 nodeId 导出的原 SVG 或同节点官方 PNG；多层填充的 SVG 出现灰边/叠色差异时优先核对同节点官方 PNG。保留两种原文件及SHA，不自行修改SVG或用截图替代；把 data-design-node-id 标在图标元素上，禁止用字符、图标库或手绘 CSS 近似替代。",
  "每个组件一组明确类名，公共色值/间距/字体使用 CSS 变量；避免重复覆盖、深层选择器和无意义包装层。",
  "关键元素写 data-design-node-id；对应 CSS 块写 /* design-node: <id>; role: <用途>; layout: <布局依据> */，便于核对节点和样式。",
  "字体核对实际渲染字体、字重、字号、行高和字距；未提供的值标未知，不用默认值冒充设计值。",
  "文字百分比字距/行高按该节点字号换算；保留两端对齐、首行缩进和真实文字内容。对照 styleAudit.textLayouts 的逐行内容/边界找换行偏差，不凭页面坐标逐字定位。",
  "每次改动按模块重新截图比较；达到 95% 像素相似度后，仍须通过局部偏差、资源及已映射样式检查。",
  "先规划组件树和业务目录；复用重复模块，避免所有脚本堆入同一文件夹；页面与组件、服务按职责组织。",
  "生成后用 design_audit_code 检查源码、定位用途、模板深度、样式备注和加载配置；具体阈值读取 design_get_code_rules 或页面包内规则。代码结构与视觉分别验收。",
];
export interface ExpectedElement {
  nodeId?: string; selector?: string; text?: string; role?: string;
  fontFamily?: string; fontStyleName?: string; fontFaceAliases?: Array<{ familyName: string; postScriptName: string; sourceStyle: string; sourceWeight: number; sourceSha256: string }>; fontSize?: number; fontWeight?: number; lineHeight?: number; letterSpacing?: number; textAlign?: string; textIndent?: number;
  referenceBounds?: { x: number; y: number; width: number; height: number };
  vectorAssets?: Array<{ nodeId: string; sourceUrl: string; sha256?: string; bytes?: number; mimeType?: string }>;
  color?: string; backgroundColor?: string; width?: number; height?: number; layoutMode?: string;
  gap?: number; paddingTop?: number; paddingRight?: number; paddingBottom?: number; paddingLeft?: number; borderRadius?: number; opacity?: number;
  backgroundImages?: BackgroundImageLayer[];
}
const rgb = (value: any) => value && [value.r, value.g, value.b].every(Number.isFinite) ? `rgb(${Math.round(value.r * 255)}, ${Math.round(value.g * 255)}, ${Math.round(value.b * 255)})` : undefined;
export function buildImplementationGuide(selectedNode: any, layerVisibility?: LayerVisibility[], assets: AssetSummary[] = []) {
  const nodes: Array<{ nodeId: string; name: string; type: string; usage: string; expected: ExpectedElement; suggestion: string; comment: string; background?: CardBackground }> = [];
  if (selectedNode?.id) {
    const visibility = layerVisibility ? new Map(layerVisibility.map(layer => [layer.nodeId, layer])) : classifyFigmaLayers(selectedNode);
    const rootBounds = selectedNode.absoluteBoundingBox;
    const rootWidth = typeof rootBounds?.width === "number" ? rootBounds.width : typeof selectedNode.width === "number" ? selectedNode.width : undefined;
    const rootHeight = typeof rootBounds?.height === "number" ? rootBounds.height : typeof selectedNode.height === "number" ? selectedNode.height : undefined;
    const visit = (node: any, parentOrigin: { x: number; y: number }) => {
      const style = node.style || node;
      const enabledFills = Array.isArray(node.fills) ? node.fills.filter((fill: any) => fill.visible !== false) : [];
      const fill = enabledFills.length === 1 && enabledFills[0].type === "SOLID" && (enabledFills[0].opacity === undefined || enabledFills[0].opacity === 1) ? enabledFills[0] : undefined;
      const autoLayout = ["HORIZONTAL", "VERTICAL"].includes(node.layoutMode);
      const backgroundNode = ["FRAME", "RECTANGLE", "COMPONENT", "INSTANCE", "COMPONENT_SET"].includes(node.type);
      const background = cardBackground(node, visibility, assets);
      const family = typeof style.fontFamily === "string" ? style.fontFamily : typeof node.fontName?.family === "string" ? node.fontName.family : undefined;
      const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : undefined;
      const vectorAssets = visibility.get(node.id)?.usage === "current-page" && ["VECTOR", "BOOLEAN_OPERATION", "ELLIPSE", "STAR", "POLYGON", "LINE"].includes(node.type)
        ? assets.filter(asset => asset.nodeId === node.id && ["vector-export", "vector-raster-export"].includes(asset.resourceRole || "") && asset.usage === "current-page").map(asset => ({ nodeId: node.id, sourceUrl: asset.sourceUrl || asset.url, sha256: asset.sha256, bytes: asset.bytes, mimeType: asset.mimeType }))
        : [];
      const absoluteBounds = node.absoluteBoundingBox;
      const rawReferenceBounds = {
        x: number(absoluteBounds?.x) !== undefined && number(rootBounds?.x) !== undefined ? absoluteBounds.x - rootBounds.x : parentOrigin.x + (number(node.x) ?? 0),
        y: number(absoluteBounds?.y) !== undefined && number(rootBounds?.y) !== undefined ? absoluteBounds.y - rootBounds.y : parentOrigin.y + (number(node.y) ?? 0),
        width: number(node.width) ?? number(absoluteBounds?.width) ?? 0,
        height: number(node.height) ?? number(absoluteBounds?.height) ?? 0,
      };
      const clippedX = Math.max(0, rawReferenceBounds.x), clippedY = Math.max(0, rawReferenceBounds.y);
      const clippedRight = rootWidth === undefined ? rawReferenceBounds.x + rawReferenceBounds.width : Math.min(rootWidth, rawReferenceBounds.x + rawReferenceBounds.width);
      const clippedBottom = rootHeight === undefined ? rawReferenceBounds.y + rawReferenceBounds.height : Math.min(rootHeight, rawReferenceBounds.y + rawReferenceBounds.height);
      const referenceBounds = { x: clippedX, y: clippedY, width: Math.max(0, clippedRight - clippedX), height: Math.max(0, clippedBottom - clippedY) };
      const fontSize = number(style.fontSize);
      const textMeasure = (value: any) => value?.unit === "PIXELS" ? number(value.value) : value?.unit === "PERCENT" && number(value.value) !== undefined && fontSize !== undefined ? value.value * fontSize / 100 : undefined;
      const lineHeight = number(style.lineHeightPx) ?? textMeasure(node.lineHeight);
      const letterSpacing = number(style.letterSpacing) ?? textMeasure(node.letterSpacing);
      const horizontalAlign = style.textAlignHorizontal ?? node.textAlignHorizontal;
      const textAlign = ({ LEFT: "left", RIGHT: "right", CENTER: "center", JUSTIFIED: "justify" } as Record<string, string>)[horizontalAlign];
      const expected: ExpectedElement = { nodeId: node.id, text: node.type === "TEXT" ? node.characters : undefined, fontFamily: family,
        ...(typeof node.fontName?.style === "string" ? { fontStyleName: node.fontName.style } : {}),
        fontSize, fontWeight: number(style.fontWeight), lineHeight, letterSpacing, referenceBounds, ...(vectorAssets.length ? { vectorAssets } : {}), ...(node.type === "TEXT" ? { textAlign, textIndent: number(node.paragraphIndent) ?? number(style.paragraphIndent) } : {}),
        ...(fill && (node.type === "TEXT" || backgroundNode) ? { [node.type === "TEXT" ? "color" : "backgroundColor"]: rgb(fill.color) } : {}),
        width: number(node.width) ?? number(node.absoluteBoundingBox?.width), height: number(node.height) ?? number(node.absoluteBoundingBox?.height), layoutMode: node.layoutMode,
        ...(autoLayout ? { gap: number(node.itemSpacing), paddingTop: number(node.paddingTop), paddingRight: number(node.paddingRight), paddingBottom: number(node.paddingBottom), paddingLeft: number(node.paddingLeft) } : {}), borderRadius: backgroundNode ? number(node.cornerRadius) : undefined, opacity: number(node.opacity), ...(background ? { backgroundImages: background.images } : {}) };
      let suggestion = ["HORIZONTAL", "VERTICAL"].includes(node.layoutMode) ? `Flex ${node.layoutMode === "HORIZONTAL" ? "row" : "column"}；保留真实 gap/padding` : node.type === "TEXT" ? "语义文字元素；按字体分段核对，不把所有文字转图片" : "按语义决定是否需要容器；坐标仅作核对，不自动生成定位样式";
      if (background) suggestion += "；优先使用背景原图，纯色仅作底色；按记录的缩放/裁剪/平铺和原始层序还原，不新增无意义定位容器";
      if (vectorAssets.length) suggestion = `使用 nodeId ${node.id} 的官方导出图，按比例放在对应卡片位置；将 data-design-node-id="${node.id}" 标在图标元素上。不要改画或换用近似图标；页面资料包提供 SHA-256 时须保持字节一致。`;
      if (vectorAssets.some(asset => asset.mimeType === "image/png")) suggestion = `此 Figma 矢量节点有多层填充，MCP 提供同 nodeId 的官方 PNG 和原始 SVG。优先用官方 PNG 保持 Figma 合成外观；若改用 SVG，需用同节点 ROI 重新核对，不能假定浏览器渲染完全相同。两个版本均为独立备选，禁止叠放、改色或用截图替代。将 data-design-node-id="${node.id}" 标在最终图标元素上，并按所选版本的 SHA-256 校验。`;
      nodes.push({ nodeId: node.id, name: node.name, type: node.type, usage: visibility.get(node.id)!.usage, expected, suggestion, ...(background ? { background } : {}), comment: `/* design-node: ${node.id}; role: ${String(node.name || node.type).replace(/\*\//g, "")}; layout: 请填写业务布局依据${background ? "; background: 使用节点原图，禁止纯色替代" : ""} */` });
      for (const child of node.children || []) visit(child, { x: referenceBounds.x, y: referenceBounds.y });
    }; visit(selectedNode, { x: 0, y: 0 });
  }
  return { rules: IMPLEMENTATION_RULES, nodes, styleSource: nodes.length ? "platform-node-json" : "not-available", unknown: nodes.length ? "未提供的字体/间距值保持缺失；混合文字需结合原始 styledSegments，不能用单一字体覆盖。" : "当前平台未提供结构化样式；传 expectedElements 或先读取元素标注，不推测样式。" };
}

export interface StyleIssue { code: string; severity: "error" | "warning"; selector?: string; nodeId?: string; expected?: unknown; actual?: unknown; message: string }
export function auditImplementation(elements: BrowserElement[], expected: ExpectedElement[], resources: ImplementationResource[] = [], layoutRules: CodeRules["layout"] = DEFAULT_CODE_RULES.layout) {
  const issues: StyleIssue[] = [], checked: Array<{ nodeId?: string; selector: string; properties: string[] }> = [], fontChecks: Array<Record<string, unknown>> = [];
  const family = (v: string) => v.toLowerCase().replace(/["']/g, "").trim();
  const numeric = ["fontSize", "fontWeight", "lineHeight", "letterSpacing", "textIndent", "width", "height", "gap", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "borderRadius", "opacity"] as const;
  const color = (value: string) => {
    const compact = value.replace(/\s/g, "").toLowerCase();
    const hex = /^#([0-9a-f]{3,8})$/.exec(compact)?.[1];
    if (hex && [3, 4, 6, 8].includes(hex.length)) {
      const full = hex.length <= 4 ? [...hex].map(c => c + c).join("") : hex;
      const rgb = [0, 2, 4].map(i => parseInt(full.slice(i, i + 2), 16)).join(",");
      const alpha = full.length === 8 ? parseInt(full.slice(6), 16) / 255 : 1;
      return alpha === 1 ? `rgb(${rgb})` : `rgba(${rgb},${alpha.toFixed(3)})`;
    }
    return ({ white: "rgb(255,255,255)", black: "rgb(0,0,0)", transparent: "rgba(0,0,0,0)" } as Record<string, string>)[compact] || compact;
  };
  for (const desired of expected) {
    const matches = elements.filter(element => desired.selector ? element.selector === desired.selector : desired.nodeId ? element.nodeId === desired.nodeId : desired.text ? element.text === desired.text.replace(/\s+/g, " ").trim() : false);
    if (matches.length !== 1) {
      issues.push({ code: "MAPPING_UNRESOLVED", severity: "error", nodeId: desired.nodeId, selector: desired.selector, message: `元素对应不存在或不唯一（${matches.length}），请提供 data-design-node-id 或唯一 selector。` });
      for (const nodeId of new Set((desired.vectorAssets || []).map(vector => vector.nodeId))) issues.push({ code: "VECTOR_ASSET_NODE_UNMAPPED", severity: "error", nodeId, selector: desired.selector, expected: { nodeId, alternatives: desired.vectorAssets!.filter(vector => vector.nodeId === nodeId) }, actual: [], message: "原设计图标没有精确映射到实现元素；为防止漏图或替换，按失败处理。" });
      continue;
    }
    const element = matches[0], properties: string[] = [];
    const actualFaces = element.actualFonts?.filter(font => font.glyphCount > 0) || [];
    const aliasStyleIdentity = Boolean(desired.fontStyleName && desired.fontFaceAliases?.length && actualFaces.length && actualFaces.every(font => desired.fontFaceAliases!.some(alias =>
      /^[0-9a-f]{64}$/i.test(alias.sourceSha256) && alias.sourceStyle === desired.fontStyleName && family(alias.familyName) === family(font.familyName) && family(alias.postScriptName) === family(font.postScriptName || "") && alias.sourceWeight === Number(element.style.fontWeight)
    )));
    const exactStyleFamilies = new Set(desired.fontFamily && desired.fontStyleName?.trim() ? ["-", " "].map(separator => family(`${desired.fontFamily}${separator}${desired.fontStyleName!.trim()}`)) : []);
    // A numeric conflict needs an explicit source mapping and actual rendered
    // face/weight evidence. The supplied hash is recorded, not authenticated.
    const exactStyleIdentity = aliasStyleIdentity;
    const mismatch = (key: string, want: unknown, actual: unknown) => issues.push({ code: "STYLE_MISMATCH", severity: "error", nodeId: desired.nodeId, selector: element.selector, expected: { [key]: want }, actual: { [key]: actual }, message: `${key} 与设计值不符` });
    if (desired.text !== undefined) {
      properties.push("text");
      const normalizeText = (value: string) => value.replace(/\s+/g, " ").trim();
      const actualText = element.renderedText ?? element.text;
      if (normalizeText(desired.text) !== normalizeText(actualText)) issues.push({ code: "TEXT_MISMATCH", severity: "error", nodeId: desired.nodeId, selector: element.selector, expected: { text: desired.text }, actual: { text: actualText }, message: "对应节点文字内容缺失或不同；保留原文和实际可见文本以便修正。" });
      if (element.textLayout?.truncated) issues.push({ code: "TEXT_LAYOUT_TRUNCATED", severity: "warning", nodeId: desired.nodeId, selector: element.selector, message: "逐行几何信息达到单节点2048字符或整页8192字符预算；文本内容仍按完整可见原文检查。" });
    }
    if (desired.textAlign) {
      properties.push("textAlign");
      const physicalAlign = (value: string) => value === "start" ? element.style.direction === "rtl" ? "right" : "left" : value === "end" ? element.style.direction === "rtl" ? "left" : "right" : value;
      if (physicalAlign(desired.textAlign) !== physicalAlign(element.style.textAlign)) mismatch("textAlign", desired.textAlign, element.style.textAlign);
    }
    if (desired.fontFamily) {
      properties.push("fontFamily");
      const fonts = element.actualFonts?.filter(font => font.glyphCount > 0).map(font => family(font.familyName));
      if (!fonts?.length) issues.push({ code: "FONT_UNVERIFIED", severity: "error", selector: element.selector, message: "未取得实际字体，不能仅凭 CSS 声明判定字体一致。" });
      else {
        const base = family(desired.fontFamily), accepted = new Set([base]);
        if (desired.fontStyleName?.trim()) for (const separator of ["-", " "]) accepted.add(family(`${desired.fontFamily}${separator}${desired.fontStyleName.trim()}`));
        const familyIdentityMatches = actualFaces.every(font => accepted.has(family(font.familyName)) || (aliasStyleIdentity && desired.fontFaceAliases!.some(alias => family(alias.familyName) === family(font.familyName))));
        fontChecks.push({ nodeId: desired.nodeId, selector: element.selector, expected: { family: desired.fontFamily, style: desired.fontStyleName, platformFontWeight: desired.fontWeight, fontFaceAliases: desired.fontFaceAliases || [] }, actual: { cssFontWeight: element.style.fontWeight, fontSynthesis: element.style.fontSynthesis, renderedFaces: actualFaces }, identity: aliasStyleIdentity ? "source-postscript-and-weight" : exactStyleFamilies.size && actualFaces.every(font => exactStyleFamilies.has(family(font.familyName))) ? "style-specific-family" : familyIdentityMatches ? "family-name" : "unverified" });
        if (!familyIdentityMatches) mismatch("actualFontFamily", desired.fontStyleName ? { family: desired.fontFamily, style: desired.fontStyleName } : desired.fontFamily, fonts);
        if (aliasStyleIdentity) issues.push({ code: "FONT_FACE_SOURCE_MAPPING", severity: "warning", nodeId: desired.nodeId, selector: element.selector, expected: { family: desired.fontFamily, style: desired.fontStyleName, declaredSource: desired.fontFaceAliases }, actual: actualFaces, message: "实际字体族、PostScript 名和字重与调用方来源映射匹配。来源散列仅记录，未在本工具中验证源字体字形；此项仍待复核。" });
      }
    }
    for (const key of numeric) if (desired[key] !== undefined) {
      properties.push(key); const actual = key === "width" || key === "height" ? element.rect[key] : ["letterSpacing", "gap"].includes(key) && element.style[key] === "normal" ? 0 : parseFloat(element.style[key]);
      const tolerance = key === "opacity" ? 0.01 : key === "fontSize" || key === "letterSpacing" ? 0.25 : 1;
      if (!Number.isFinite(actual) || Math.abs(actual - desired[key]!) > tolerance) {
        if (key === "fontWeight" && Number.isFinite(actual) && exactStyleIdentity && element.style.fontSynthesis === "none") {
          issues.push({ code: "FONT_WEIGHT_REVIEW", severity: "warning", nodeId: desired.nodeId, selector: element.selector, expected: { platformFontWeight: desired[key], fontStyleName: desired.fontStyleName }, actual: { computedCssFontWeight: actual, renderedFaces: actualFaces }, message: "已匹配设计指定的具体字体样式且禁用合成字重，但数值字重不同；请核对原字库元数据。保留两侧原值，此项待复核，不计为字重已通过。" });
        } else mismatch(key, desired[key], actual);
      }
    }
    for (const key of ["color", "backgroundColor"] as const) if (desired[key]) {
      properties.push(key); if (color(desired[key]!) !== color(element.style[key] || "")) mismatch(key, desired[key], element.style[key]);
    }
    if (desired.layoutMode && ["HORIZONTAL", "VERTICAL"].includes(desired.layoutMode)) {
      properties.push("layoutMode"); if (!["flex", "inline-flex", "grid", "inline-grid"].includes(element.style.display)) mismatch("layoutMode", "flex/grid", element.style.display);
      else if (element.style.display.includes("flex") && element.style.flexDirection !== (desired.layoutMode === "HORIZONTAL" ? "row" : "column")) mismatch("flexDirection", desired.layoutMode === "HORIZONTAL" ? "row" : "column", element.style.flexDirection);
    }
    if (desired.backgroundImages?.length) {
      properties.push("backgroundImages");
      const backgroundResources = resources.filter(resource => resource.uses.some(use => use.backgroundOwners?.includes(element.selector)));
      // Direct CSS URLs are enough to establish presence in a minimal caller;
      // browser-backed calls additionally verify decoded bytes and identity.
      const hasImage = /url\(/i.test(element.style.backgroundImage || "") || backgroundResources.length > 0;
      if (!hasImage) issues.push({ code: "BACKGROUND_IMAGE_MISSING", severity: "error", nodeId: desired.nodeId, selector: element.selector, message: "设计卡片含背景原图，实现却未使用背景图片；不能用纯色或渐变替代。" });
      else for (const image of desired.backgroundImages) {
        const match = backgroundResources.find(resource => resource.status === "passed" && (image.sha256 ? resource.sha256 === image.sha256 : image.sourceUrl ? resource.url === image.sourceUrl : false));
        if (match) continue;
        if (backgroundResources.length && (image.sha256 || image.sourceUrl)) issues.push({ code: "BACKGROUND_IMAGE_MISMATCH", severity: "error", nodeId: desired.nodeId, selector: element.selector, expected: image, actual: backgroundResources.map(resource => ({ url: resource.url, sha256: resource.sha256, status: resource.status })), message: "背景图片缺失、下载失败或与该设计节点原素材不一致。" });
        else issues.push({ code: "BACKGROUND_IMAGE_UNVERIFIED", severity: "warning", nodeId: desired.nodeId, selector: element.selector, expected: image, message: "存在图片但尚未核对该节点原素材；需下载原图并核对 SHA-256，不能仅凭颜色/文件名通过。" });
      }
    }
    if (desired.vectorAssets?.length) {
      properties.push("vectorAssets");
      const referenced = resources.filter(resource => resource.uses.some(use => use.nodeId === desired.nodeId && ["image", "backgroundImage", "backgroundImage::before", "backgroundImage::after"].includes(use.kind)));
      if (desired.referenceBounds) {
        const delta = { x: element.rect.x - desired.referenceBounds.x, y: element.rect.y - desired.referenceBounds.y, width: element.rect.width - desired.referenceBounds.width, height: element.rect.height - desired.referenceBounds.height };
        if (Object.values(delta).some(value => Math.abs(value) > 2)) issues.push({ code: "VECTOR_NODE_BOUNDS_MISMATCH", severity: "error", nodeId: desired.nodeId, selector: element.selector, expected: desired.referenceBounds, actual: element.rect, message: "矢量图标的位置或尺寸与 Figma 节点边界相差超过 2px；按节点布局调整后重新截图核对。" });
      }
      // SVG and official PNG are alternatives for the same node; never require
      // the implementation to paint both on top of each other.
      for (const nodeId of new Set(desired.vectorAssets.map(asset => asset.nodeId))) {
        const alternatives = desired.vectorAssets.filter(asset => asset.nodeId === nodeId);
        const source = referenced.find(resource => resource.status === "passed" && alternatives.some(vector => vector.sha256 ? resource.sha256 === vector.sha256 : vector.sourceUrl && resource.url === vector.sourceUrl));
        if (source) continue;
        const expected = { nodeId, alternatives };
        const actual = referenced.map(resource => ({ url: resource.url, sha256: resource.sha256, bytes: resource.bytes, status: resource.status }));
        if (referenced.length) issues.push({ code: "VECTOR_ASSET_MISMATCH", severity: "error", nodeId: desired.nodeId, selector: element.selector, expected, actual, message: "该节点图标与原始 SVG/同节点官方 PNG 的任何一个 SHA 都不符，或资源未成功下载。" });
        else issues.push({ code: "VECTOR_ASSET_MISSING", severity: "error", nodeId: desired.nodeId, selector: element.selector, expected, actual: [], message: "该节点图标未使用原 SVG 或同节点官方 PNG；不能以近似图标或空白占位替代。" });
      }
    }
    checked.push({ nodeId: desired.nodeId, selector: element.selector, properties });
  }
  for (const element of elements) {
    if (element.depth > 8) issues.push({ code: "DEEP_DOM", severity: "warning", selector: element.selector, message: `DOM 深度 ${element.depth}，检查是否照搬了设计容器。` });
    if (["absolute", "fixed"].includes(element.style.position)) {
      const roleComment = element.cssSources?.map(source => source.designComment || "").join(";") || "";
      const role = element.designRole || /(?:^|[;\s])role:\s*([^;\s]+)/.exec(roleComment)?.[1] || "";
      const reason = element.positionReason || /(?:^|[;\s])reason:\s*([^;*]+)/.exec(roleComment)?.[1]?.trim();
      if (layoutRules.contentPositionRoles.includes(role)) issues.push({ code: "CONTENT_ABSOLUTE", severity: "error", selector: element.selector, nodeId: element.nodeId, message: `内容角色 ${role} 使用定位，检查是否用坐标代替卡片布局。` });
      else if (!layoutRules.allowedPositionRoles.includes(role) || (layoutRules.requirePositionReason && !reason)) issues.push({ code: "POSITION_REVIEW", severity: "warning", selector: element.selector, message: "定位元素缺少叠层角色或原因，需核对是否为真实装饰/角标/固定栏。" });
    }
    if (element.nodeId && !element.cssSources?.length) issues.push({ code: "STYLE_SOURCE_MISSING", severity: "warning", selector: element.selector, nodeId: element.nodeId, message: "映射元素未取得对应 CSS 来源，请补充组件样式和 design-node 备注。" });
    else if (element.nodeId && !element.cssSources?.some(source => source.designComment)) issues.push({ code: "STYLE_COMMENT_MISSING", severity: "warning", selector: element.selector, nodeId: element.nodeId, message: "对应 CSS 缺少 design-node 备注，请说明节点用途和布局依据。" });
  }
  for (let index = 0; index < elements.length - 1; index++) {
    const parent = elements[index], child = elements[index + 1];
    if (parent.tag === "div" && !parent.text && parent.childCount === 1 && child.depth === parent.depth + 1 && ["static", "relative"].includes(parent.style.position) && parent.style.backgroundColor === "rgba(0, 0, 0, 0)" && parent.style.padding === "0px" && ["x", "y", "width", "height"].every(key => Math.abs((parent.rect as any)[key] - (child.rect as any)[key]) < 1)) issues.push({ code: "REDUNDANT_WRAPPER", severity: "warning", selector: parent.selector, message: "单子节点包装层与子节点边界一致且无背景/内边距，检查是否可合并。" });
  }
  if (!expected.length) issues.push({ code: "STYLES_UNVERIFIED", severity: "warning", message: "没有设计元素映射；像素结果不代表字体/布局逐项通过。" });
  const textLayouts = elements.filter(element => element.textLayout && expected.some(item => item.selector ? item.selector === element.selector : item.nodeId && item.nodeId === element.nodeId)).map(element => ({ nodeId: element.nodeId, selector: element.selector, ...element.textLayout }));
  return { checked, issues, fontChecks, textLayouts, mappingCount: expected.length, passed: !issues.some(issue => issue.severity === "error"), coverage: expected.length ? "explicit-mappings" : "unverified", rules: IMPLEMENTATION_RULES };
}
