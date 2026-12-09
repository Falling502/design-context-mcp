import { z } from "zod";
import sharp from "sharp";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import type { AppConfig } from "./config.js";
import type { AssetSummary, LayerVisibility } from "./types.js";
import type { BrowserManager, LoadedPage } from "./browser.js";
import type { DesignProviderId } from "./providers/types.js";
import { errorToJson, McpError } from "./errors.js";
import { createImplementationBrowser } from "./implementation-browser.js";
import { buildImplementationGuide, auditImplementation, type ExpectedElement } from "./implementation-guide.js";
import { compareImages, DEFAULT_VISUAL_THRESHOLDS, inspectImage } from "./visual-image.js";
import { downloadAsset } from "./downloads.js";
import { judgeVisualPair } from "./visual-judge.js";
import { preparePagePackage, loadPagePackage } from "./page-package.js";
import { registerCodeTools } from "./code-rules/tools.js";
import { auditCode } from "./code-rules/audit.js";
import { codeRulesPrompt, loadCodeRules, type CodeRules, type CodeTarget } from "./code-rules/config.js";

export interface VisualReference { codeRules?: CodeRules; assetExclusions?: NonNullable<LoadedPage["designContext"]>["assetExclusions"]; provider?: DesignProviderId; body: Buffer; mimeType: string; sourceUrl: string; pageUrl: string; pageId: string; node?: any; layerVisibility?: LayerVisibility[]; assets: AssetSummary[]; hiddenAssets: AssetSummary[]; localAssets?: Array<{sourceUrl: string; path: string; sha256: string; bytes: number; mimeType?: string}>; packageIdentity?: {packageId: string; manifestPath: string; target: string} }
export interface VisualDependencies { config: AppConfig; manager: BrowserManager; loadReference: (url: string, pageId?: string, includeImage?: boolean) => Promise<VisualReference> }
const text = (value: unknown) => ({ type: "text" as const, text: JSON.stringify(value, null, 2) });
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const backgroundImageSchema = z.object({ nodeId: z.string(), fillIndex: z.number().int().nonnegative(), imageHash: z.string().optional(), sourceUrl: z.string().optional(), sha256: z.string().regex(/^[a-f0-9]{64}$/i).optional(), scaleMode: z.string().optional(), opacity: z.number().min(0).max(1).optional(), origin: z.enum(["node-fill", "backmost-covering-child"]).default("node-fill") });
const vectorAssetSchema = z.object({ nodeId: z.string(), sourceUrl: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/i).optional(), bytes: z.number().int().positive().optional(), mimeType: z.string().optional() });
const expectedSchema = z.object({ nodeId: z.string().optional(), selector: z.string().optional(), text: z.string().optional(), role: z.string().optional(), fontFamily: z.string().optional(), fontStyleName: z.string().max(100).optional(), fontFaceAliases: z.array(z.object({ familyName: z.string().min(1).max(120), postScriptName: z.string().min(1).max(120), sourceStyle: z.string().min(1).max(100), sourceWeight: z.number().min(1).max(1000), sourceSha256: z.string().regex(/^[0-9a-f]{64}$/i) }).strict()).max(20).optional().describe("调用方提供的原字体来源映射；字体族/PostScript、样式和字重均须匹配，且禁用合成字重。SHA仅记录供外部字库验证，不能冒充本工具核验了原字体字形。保留原平台值和警告。"), fontSize: z.number().positive().optional(), fontWeight: z.number().optional(), lineHeight: z.number().optional(), letterSpacing: z.number().optional(), textAlign: z.enum(["left", "right", "center", "justify"]).optional(), textIndent: z.number().optional(), color: z.string().optional(), backgroundColor: z.string().optional(), width: z.number().nonnegative().optional(), height: z.number().nonnegative().optional(), layoutMode: z.string().optional(), gap: z.number().optional(), paddingTop: z.number().nonnegative().optional(), paddingRight: z.number().nonnegative().optional(), paddingBottom: z.number().nonnegative().optional(), paddingLeft: z.number().nonnegative().optional(), borderRadius: z.number().nonnegative().optional(), opacity: z.number().min(0).max(1).optional(), backgroundImages: z.array(backgroundImageSchema).max(50).optional(), vectorAssets: z.array(vectorAssetSchema).max(50).optional() });

async function localImage(path: string, maxBytes: number) {
  if (!isAbsolute(path)) throw new McpError("INVALID_PATH", "图片路径必须为绝对路径。", "传入已下载的原图/实现图路径。");
  const info = await stat(path);
  if (!info.isFile() || info.size === 0 || info.size > maxBytes) throw new McpError("VISUAL_INVALID", "本地图片为空或超过限制。", "使用真实、完整的图片文件。");
  return readFile(path);
}
export function registerVisualTools(server: McpServer, deps: VisualDependencies) {
  registerCodeTools(server, deps.config);
  const capture = createImplementationBrowser(deps.config);
  const safely = (action: () => Promise<any>) => action().catch(error => ({ content: [text(errorToJson(error))], isError: true }));
  const reportFolder = async () => { const path = join(deps.config.projectRoot, ".lanhu/visual-reports", randomUUID()); await mkdir(path, { recursive: true }); return path; };

  server.registerTool("design_prepare_page", {
    title: "准备供不同模型共用的页面资料包",
    description: "一次读取准确页面的原图、完整节点、当前素材并全部下载校验，输出带 SHA-256 的页面资料包和 web/微信小程序/uni-app 实现约定。任何素材失败不发布部分资料包；不同生成模型使用相同 packageId，目标平台未知项保留，不把原始设计层级直接生成布局。",
    inputSchema: { url: z.string().url(), pageId: z.string().optional(), target: z.enum(["web", "wechat-miniprogram", "uniapp"]).default("web"), sourceProjectPath: z.string().optional().describe("实现项目的绝对路径；读取其中 design-code-rules.json 并快照入包，省略时读取 MCP 项目规则。") },
  }, ({ url, pageId, target, sourceProjectPath }) => safely(async () => {
    const reference = await deps.loadReference(url, pageId);
    const prepared = await preparePagePackage({ reference, target, config: deps.config, manager: deps.manager, sourceProjectPath });
    const inlineImage = reference.body.length <= 3 * 1024 * 1024;
    return { content: [text({ ...prepared, inlineImage, note: inlineImage ? "附加同一页面原图内容块。" : "原图超过消息预算，使用 originalPath 打开完整原图；不缩图。" }), ...(inlineImage ? [{ type: "image" as const, mimeType: reference.mimeType, data: reference.body.toString("base64") }] : [])] };
  }));

  server.registerTool("design_get_implementation_guide", {
    title: "读取设计实现与样式规范",
    description: "从原始节点生成设计节点、语义布局建议、准确样式值、CSS 备注模板；不把设计层级照搬成 DOM，不猜缺失字体/间距。",
    inputSchema: { url: z.string().url(), pageId: z.string().optional(), sourceProjectPath: z.string().optional(), target: z.enum(["web", "wechat-miniprogram", "uniapp"]).default("web") },
  }, ({ url, pageId, sourceProjectPath, target }) => safely(async () => {
    const reference = await deps.loadReference(url, pageId, false), guide = buildImplementationGuide(reference.node, reference.layerVisibility, reference.assets);
    const codeRules = await loadCodeRules(sourceProjectPath || deps.config.projectRoot);
    const result = { ...guide, codeRules, codePrompt: codeRulesPrompt(codeRules.rules, target) };
    const folder = await reportFolder(), path = join(folder, "implementation-guide.json");
    await writeFile(path, JSON.stringify(result, null, 2));
    return { content: [text({ provider: reference.provider, pageId: reference.pageId, sourceUrl: reference.sourceUrl, path, ...result })] };
  }));

  server.registerTool("design_validate_extraction", {
    title: "检查设计提取是否完整",
    description: "实际下载全部当前素材，验证格式、解码、大小、SHA-256；检查所选页面原图尺寸和疑似空图。保留隐藏备用内容，白色/透明信号不冒充确定缺图。",
    inputSchema: { url: z.string().url(), pageId: z.string().optional() },
  }, ({ url, pageId }) => safely(async () => {
    const reference = await deps.loadReference(url, pageId), folder = await reportFolder();
    const imageHealth = await inspectImage(reference.body), checks: any[] = [], failures: any[] = [];
    const selected = reference.node;
    const expectedSize = selected && { width: selected.width ?? selected.absoluteBoundingBox?.width, height: selected.height ?? selected.absoluteBoundingBox?.height };
    const dimensionMismatch = expectedSize?.width && expectedSize?.height ? Math.abs(Math.ceil(expectedSize.width) - imageHealth.width) > 1 || Math.abs(Math.ceil(expectedSize.height) - imageHealth.height) > 1 : false;
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(4, reference.assets.length) }, async () => {
      while (next < reference.assets.length) {
        const asset = reference.assets[next++];
        try {
          const saved = asset.url === reference.sourceUrl ? { sourceUrl: asset.url, bytes: reference.body.length, sha256: sha(reference.body), mimeType: reference.mimeType } : await downloadAsset({ manager: deps.manager, pageUrl: url, assetUrl: asset.url, config: deps.config });
          const body = "path" in saved ? await readFile(saved.path as string) : reference.body;
          const image = saved.mimeType?.startsWith("image/") ? await inspectImage(body) : undefined;
          checks.push({ nodeId: asset.nodeId, ...saved, ...(image ? { imageHealth: image } : {}) });
        } catch (error) { failures.push({ nodeId: asset.nodeId, sourceUrl: asset.url, ...errorToJson(error) }); }
      }
    }));
    const report = { scope: "selected-page-current-assets", status: failures.length || dimensionMismatch ? "failed" : imageHealth.warnings.length ? "needs-review" : "passed", source: { provider: reference.provider, pageId: reference.pageId, sourceUrl: reference.sourceUrl, sha256: sha(reference.body), bytes: reference.body.length }, imageHealth, expectedSize, dimensionMismatch, assets: checks, failures, hiddenAssets: reference.hiddenAssets, counts: { expected: reference.assets.length, passed: checks.length, failed: failures.length, hiddenReserve: reference.hiddenAssets.length }, implementationGuide: buildImplementationGuide(reference.node, reference.layerVisibility, reference.assets), unverified: ["实现页还原度与实际字体需调用 design_compare_implementation；本工具不证明业务逻辑正确。"] };
    const path = join(folder, "extraction-report.json"); await writeFile(path, JSON.stringify(report, null, 2));
    return { content: [text({ ...report, reportPath: path })], ...(failures.length || dimensionMismatch ? { isError: true } : {}) };
  }));

  server.registerTool("design_compare_implementation", {
    title: "检测页面还原度与样式问题",
    description: "平台原图或明确本地参考图，对比实现 URL 的真实截图或实现图片。OpenCV输出整页相似度/SSIM、32×32空间热点、连通差异框；真实URL且精确data-design-node-id映射时另算节点局部差异和边界偏移，并关联该节点明确的字体/文字/布局/图片问题。PNG/JPEG输入无DOM映射时不会猜组件原因。查看spatial-hotspots.png定位，再按节点表修复；分区诊断不改变95%整页门槛。可选视觉模型只补充复核，不覆盖确定性失败。",
    inputSchema: {
      designUrl: z.string().url().optional(), pageId: z.string().optional(), referencePath: z.string().optional(), pagePackagePath: z.string().optional().describe("design_prepare_page 返回的绝对 manifestPath，校验原图、节点和全部素材后复用同一资料包。"),
      implementationUrl: z.string().url().optional(), implementationPath: z.string().optional(),
      sourceProjectPath: z.string().optional().describe("同时静态检查此实现项目；页面包有规则快照时按快照检查，不改变像素分数。"),
      sourceTarget: z.enum(["web", "wechat-miniprogram", "uniapp"]).optional(),
      selector: z.string().max(500).optional(), fullPage: z.boolean().default(false),
      viewport: z.object({ width: z.number().int().min(32).max(4096), height: z.number().int().min(32).max(8192) }).optional(),
      expectedElements: z.array(expectedSchema).max(200).optional(),
      useVisionJudge: z.boolean().optional().describe("显式调用本机配置的固定视觉评审模型；省略时遵循 LANHU_VISUAL_JUDGE_ENABLED。派生并排对比图会发送给所配置的服务，原图文件保持原样。"),
      thresholds: z.object({ minSimilarity: z.number().min(95).max(100).default(95), minSsim: z.number().min(0.95).max(1).default(0.95), pixelTolerance: z.number().int().min(0).max(16).default(16), maxLocalChangedRatio: z.number().min(0).max(0.15).default(0.15) }).optional(),
    },
  }, input => safely(async () => {
    if ([input.designUrl, input.referencePath, input.pagePackagePath].filter(Boolean).length !== 1 || Boolean(input.implementationUrl) === Boolean(input.implementationPath)) throw new McpError("VISUAL_INVALID", "参考图和实现图各需选择一个来源。", "designUrl/referencePath/pagePackagePath 三选一；implementationUrl/implementationPath 二选一。");
    const started = Date.now(), folder = await reportFolder();
    const reference = input.pagePackagePath ? await loadPagePackage(input.pagePackagePath, deps.config) : input.designUrl ? await deps.loadReference(input.designUrl, input.pageId) : undefined;
    const packageTarget = reference?.packageIdentity?.target as CodeTarget | undefined;
    if (input.sourceTarget && packageTarget && input.sourceTarget !== packageTarget) throw new McpError("CODE_RULES_INVALID", "源码检查目标与页面包不一致。", "使用包内 target 或重新准备页面包。");
    const codeAudit = input.sourceProjectPath ? await auditCode({ projectPath: input.sourceProjectPath, target: packageTarget || input.sourceTarget, rulesSnapshot: reference?.codeRules }) : { status: "not-checked", reason: "未提供 sourceProjectPath；图片对比不证明组件、目录与源码写法正确。" };
    const original = reference?.body || await localImage(input.referencePath!, deps.config.maxDownloadBytes);
    const health = await inspectImage(original);
    const guideAssets = reference?.assets.map(asset => {
      const sourceUrl = asset.sourceUrl || asset.url;
      const local = reference.localAssets?.find(item => item.sourceUrl === sourceUrl);
      return { ...asset, sourceUrl, ...(local ? { sha256: local.sha256, bytes: local.bytes, mimeType: local.mimeType } : {}) };
    }) || [];
    const guide = buildImplementationGuide(reference?.node, reference?.layerVisibility, guideAssets);
    const expected = (input.expectedElements || []).map(item => {
      const platform = guide.nodes.find(node => node.nodeId === item.nodeId && node.usage === "current-page");
      // Explicit selectors do not discard the platform's image requirement.
      return { ...item, ...(platform?.expected.backgroundImages ? { backgroundImages: platform.expected.backgroundImages } : {}), ...(platform?.expected.vectorAssets ? { vectorAssets: platform.expected.vectorAssets } : {}), ...(platform?.expected.referenceBounds ? { referenceBounds: platform.expected.referenceBounds } : {}) };
    });
    const browser = input.implementationUrl ? await capture.capture({ url: input.implementationUrl, width: input.viewport?.width ?? health.width, height: input.viewport?.height ?? health.height, selector: input.selector, fullPage: input.fullPage, selectors: expected.flatMap(item => item.selector ? [item.selector] : []) }) : undefined;
    const implementation = browser?.screenshot || await localImage(input.implementationPath!, deps.config.maxDownloadBytes);
    // Mapping is explicit: an exact data-design-node-id can inherit its raw
    // platform values. No nearest-coordinate or fuzzy-text guess is accepted.
    const inherited: ExpectedElement[] = browser ? guide.nodes.filter(node => node.usage === "current-page" && (browser.elements.some(element => element.nodeId === node.nodeId) || Boolean(node.expected.vectorAssets?.length)) && !expected.some(item => item.nodeId === node.nodeId)).map(node => node.expected) : [];
    const effectiveExpected: ExpectedElement[] = [...expected, ...inherited].map(item => ({ ...item, ...(item.backgroundImages ? { backgroundImages: item.backgroundImages.map(image => ({ ...image })) } : {}) }));
    const guideById = new Map(guide.nodes.map(node => [node.nodeId, node]));
    const diagnosticRegions = browser && !input.selector ? effectiveExpected.flatMap(item => {
      if (!item.nodeId) return [];
      const designNode = guideById.get(item.nodeId), element = browser.elements.find(candidate => candidate.nodeId === item.nodeId);
      const bounds = designNode?.expected.referenceBounds;
      const vectorNode = Boolean(designNode && ["VECTOR", "BOOLEAN_OPERATION", "ELLIPSE", "STAR", "POLYGON", "LINE"].includes(designNode.type));
      if (!designNode || !bounds || (!element && !vectorNode) || !["TEXT", "FRAME", "COMPONENT", "INSTANCE", "COMPONENT_SET", "RECTANGLE", "VECTOR", "BOOLEAN_OPERATION", "ELLIPSE", "STAR", "POLYGON", "LINE"].includes(designNode.type) || bounds.width <= 0 || bounds.height <= 0) return [];
      return [{ nodeId: item.nodeId, name: designNode.name, referenceBounds: bounds, implementationBounds: element?.rect || bounds, implementationMapping: element ? "exact-node" as const : "reference-position-unmapped" as const }];
    }) : [];
    const comparison = await compareImages(original, implementation, input.thresholds || DEFAULT_VISUAL_THRESHOLDS, diagnosticRegions);
    const backgroundSourceChecks: any[] = [], backgroundSourceErrors: any[] = [], vectorSourceChecks: any[] = [], vectorSourceErrors: any[] = [], downloaded = new Map<string, string>();
    if (reference && browser) for (const item of effectiveExpected) for (const image of item.backgroundImages || []) {
      if (!image.sourceUrl) continue;
      try {
        if (!downloaded.has(image.sourceUrl)) {
          const saved = reference.localAssets?.find(asset => asset.sourceUrl === image.sourceUrl) || await downloadAsset({ manager: deps.manager, pageUrl: reference.pageUrl, assetUrl: image.sourceUrl, config: deps.config });
          if (!saved.mimeType?.startsWith("image/")) throw new McpError("DOWNLOAD_FAILED", "背景原素材未返回图片 MIME。", "核对节点原图资源，不能使用其他类型文件或纯色替代。");
          downloaded.set(image.sourceUrl, saved.sha256); backgroundSourceChecks.push({ nodeId: image.nodeId, ...saved });
        }
        image.sha256 = downloaded.get(image.sourceUrl);
      } catch (error) { backgroundSourceErrors.push({ nodeId: image.nodeId, sourceUrl: image.sourceUrl, ...errorToJson(error) }); }
    }
    if (reference && browser) for (const item of effectiveExpected) for (const vector of item.vectorAssets || []) {
      try {
        if (!vector.sourceUrl) throw new McpError("DOWNLOAD_FAILED", "Figma 矢量节点没有原始资源链接。", "重新准备页面资料包，不使用近似图标替代。");
        const local = reference.localAssets?.find(asset => asset.sourceUrl === vector.sourceUrl);
        const saved = local || await downloadAsset({ manager: deps.manager, pageUrl: reference.pageUrl, assetUrl: vector.sourceUrl, config: deps.config });
        if (!["image/svg+xml", "image/png"].includes(saved.mimeType || "") || (vector.mimeType && vector.mimeType !== saved.mimeType)) throw new McpError("DOWNLOAD_FAILED", "图标原始素材的 MIME 与节点声明的 SVG/官方 PNG 不符。", "使用该 nodeId 的官方导出，不用截图或其他节点素材替代。");
        if (vector.sha256 && vector.sha256 !== saved.sha256) throw new McpError("DOWNLOAD_FAILED", "页面包中记录的原始 SVG 与当前下载内容 SHA-256 不一致。", "重新准备同一版本的页面资料包，不混用旧资源。");
        vector.sha256 = saved.sha256; vector.bytes = saved.bytes; vector.mimeType = saved.mimeType;
        vectorSourceChecks.push({ nodeId: vector.nodeId, ...saved, verifiedFrom: local ? "validated-page-package" : "platform-download" });
      } catch (error) { vectorSourceErrors.push({ nodeId: vector.nodeId, sourceUrl: vector.sourceUrl, ...errorToJson(error) }); }
    }
    const styles = auditImplementation(browser?.elements || [], effectiveExpected, browser?.resources, reference?.codeRules?.layout || ("ruleSet" in codeAudit ? codeAudit.ruleSet.rules.layout : undefined));
    const resourceErrors = browser ? [...backgroundSourceErrors, ...vectorSourceErrors, ...browser.networkErrors, ...browser.fontFaces.filter(font => font.status === "error").map(font => ({ code: "FONT_DECODE_FAILED", type: "font", ...font })), ...browser.brokenImages, ...browser.resources.filter(resource => resource.status !== "passed"), ...browser.resources.filter(resource => resource.sha256 === sha(original)).map(resource => ({ code: "REFERENCE_IMAGE_USED_IN_IMPLEMENTATION", url: resource.url, message: "实现页直接使用了整张参考原图，不能当作页面已实现。" }))] : [];
    const warnings = [...health.warnings, ...(browser?.fontDiagnostics || []), ...(browser?.truncated ? ["DOM 超过 2000 元素，样式/资源覆盖不完整。"] : []), ...(!browser ? ["输入为实现图片，未检查实际字体、DOM、CSS 与资源链接。"] : [])];
    const nodeCauseDiagnostics = comparison.regionAudit.filter(region => region.status === "measured").map(region => {
      const issues = styles.issues.filter(issue => issue.nodeId === region.nodeId);
      const codes = issues.map(issue => issue.code);
      const causes = [...new Set(issues.flatMap(issue => {
        if (issue.code === "TEXT_MISMATCH") return ["text-content"];
        if (["FONT_UNVERIFIED", "FONT_WEIGHT_REVIEW", "FONT_FACE_SOURCE_MAPPING", "FONT_FAMILY_ALIAS"].includes(issue.code)) return ["font"];
        if (issue.code.startsWith("BACKGROUND_IMAGE")) return ["background-image"];
        if (issue.code.startsWith("VECTOR_ASSET") || issue.code === "VECTOR_NODE_BOUNDS_MISMATCH") return ["vector-icon"];
        if (issue.code === "STYLE_MISMATCH") {
          const keys = Object.keys((issue.expected || {}) as object);
          if (keys.some(key => /font/i.test(key))) return ["font"];
          if (keys.some(key => /width|height|gap|padding|radius|layout|position|align|indent|lineHeight|letterSpacing/i.test(key))) return ["layout-or-text-style"];
          return ["mapped-style"];
        }
        return [];
      }))];
      return { nodeId: region.nodeId, name: region.name, similarity: "similarity" in region ? region.similarity : undefined, changedPixelRatio: "changedPixelRatio" in region ? region.changedPixelRatio : undefined, geometryDelta: region.geometryDelta, boundingBoxIoU: region.boundingBoxIoU, relatedIssueCodes: codes, candidateCauses: causes, interpretation: causes.length ? "deterministic style findings are correlated; visual ROI score remains pixel-only" : "no mapped hard-style finding; inspect highlighted ROI, text lines, and design image layers; pixel comparison cannot infer semantic cause" };
    });
    const mappedIds = new Set([...expected, ...inherited].filter(node => browser?.elements.some(element => element.nodeId === node.nodeId || Boolean(node.selector && element.selector === node.selector))).map(node => node.nodeId).filter(Boolean));
    const unmappedDesignNodes = guide.nodes.filter(node => node.usage === "current-page" && !mappedIds.has(node.nodeId)).map(node => ({ nodeId: node.nodeId, name: node.name, type: node.type }));
    const actualHealth = await inspectImage(implementation);
    const visionJudge = await judgeVisualPair({
      enabled: input.useVisionJudge ?? deps.config.visualJudgeEnabled,
      config: deps.config,
      reference: { bytes: original, mimeType: reference?.mimeType || `image/${health.format === "jpeg" ? "jpeg" : health.format}` },
      implementation: { bytes: implementation, mimeType: `image/${actualHealth.format === "jpeg" ? "jpeg" : actualHealth.format}` },
      comparison: comparison.sideBySide,
      changedRegions: comparison.regions,
    });
    let status = !comparison.passed || !styles.passed || resourceErrors.length || codeAudit.status === "failed" ? "failed" : warnings.length || unmappedDesignNodes.length || styles.issues.some(issue => issue.severity === "warning") || (input.sourceProjectPath && codeAudit.status !== "passed") ? "needs-review" : "passed";
    // The language model can add a review requirement, but it cannot override
    // deterministic failures or certify an otherwise unverified implementation.
    if (!["disabled", "not-needed"].includes(visionJudge.status) && (visionJudge.status !== "completed" || visionJudge.findings?.length) && status === "passed") status = "needs-review";
    const extension = (format: string | undefined) => format === "jpeg" ? "jpg" : format || "bin";
    const files = { reference: join(folder, `reference.${extension(health.format)}`), implementation: join(folder, `implementation.${extension(actualHealth.format)}`), heatmap: join(folder, "heatmap.png"), overlay: join(folder, "overlay.png"), sideBySide: join(folder, "side-by-side.png"), hotspots: join(folder, "spatial-hotspots.png"), viewer: join(folder, "index.html"), report: join(folder, "report.json") };
    // Keep input bytes intact. Visualization PNGs are distinct derived files.
    await writeFile(files.reference, original); await writeFile(files.implementation, implementation);
    for (const key of ["heatmap", "overlay", "sideBySide"] as const) await writeFile(files[key], comparison[key]);
    const annotatedCount = Math.min(12, comparison.regions.length);
    if (annotatedCount) {
      const labels = comparison.regions.slice(0, annotatedCount).map((region, index) => {
        const color = index < 3 ? "#ed2939" : "#ff9d00", label = `R${index + 1} ${region.changedPixels}px`;
        return [0, health.width].map(offset => `<rect x="${region.x + offset}" y="${region.y}" width="${region.width}" height="${region.height}" fill="${color}" fill-opacity=".08" stroke="${color}" stroke-width="2"/><rect x="${region.x + offset}" y="${Math.max(0, region.y - 13)}" width="${Math.max(30, label.length * 6)}" height="12" fill="${color}"/><text x="${region.x + offset + 2}" y="${Math.max(10, region.y - 3)}" font-size="10" font-family="Arial,sans-serif" fill="white">${label}</text>`).join("");
      }).join("");
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${health.width * 2}" height="${health.height}">${labels}</svg>`;
      const annotated = await sharp(comparison.sideBySide).composite([{ input: Buffer.from(svg) }]).png().toBuffer();
      await writeFile(files.hotspots, annotated);
    } else await writeFile(files.hotspots, comparison.sideBySide);
    const { screenshot: _screenshot, ...browserAudit } = browser || { screenshot: undefined };
    const { heatmap: _heatmap, overlay: _overlay, sideBySide: _sideBySide, ...visual } = comparison;
    const report = { schemaVersion: 1, pagePackage: reference?.packageIdentity, status, visualPassed: comparison.passed, scope: "one-page-at-recorded-viewport", elapsedMs: Date.now() - started, ...visual, source: reference ? { origin: reference.packageIdentity ? "recorded-platform-original" : "platform-original", provider: reference.provider, pageId: reference.pageId, pageUrl: reference.pageUrl, sourceUrl: reference.sourceUrl } : { origin: "user-supplied-local-reference", path: input.referencePath, platformIdentityVerified: false }, hashes: { reference: sha(original), implementation: sha(implementation) }, imageHealth: health, codeAudit, styleAudit: { ...styles, unmappedDesignNodes, backgroundSourceChecks, vectorSourceChecks, nodeCauseDiagnostics }, resourceErrors, warnings, browser: browserAudit, implementationGuide: guide, files, visualJudge: visionJudge, unverified: ["视觉模型的差异描述属于辅助复核，不读取 CSS 或真实字体；样式/资源仍以结构化检查为准。", "未映射的元素样式和交互业务逻辑不计通过；SSIM/像素相似度不是正确率概率。"] };
    await writeFile(files.report, JSON.stringify(report, null, 2));
    const hotspotSummary = comparison.spatialHotspots.map(region => ({ ...region, changedPercent: Number((region.changedPixelRatio * 100).toFixed(1)) }));
    const contourSummary = comparison.regions.slice(0, 30).map((region, index) => ({ id: `R${index + 1}`, ...region, areaPixels: region.width * region.height, bboxChangedPercent: Number((region.changedPixels / (region.width * region.height) * 100).toFixed(1)) }));
    const regionSummary = comparison.regionAudit.slice(0, 50).map(region => ({ nodeId: region.nodeId, name: region.name, implementationMapping: region.implementationMapping, similarity: "similarity" in region ? Number(region.similarity.toFixed(2)) : undefined, changedPixelRatio: "changedPixelRatio" in region ? Number((region.changedPixelRatio * 100).toFixed(1)) : undefined, geometryDelta: region.geometryDelta, boundingBoxIoU: region.boundingBoxIoU === undefined ? undefined : Number(region.boundingBoxIoU.toFixed(3)), status: region.status, reason: "reason" in region ? region.reason : undefined }));
    await writeFile(files.viewer, `<!doctype html><html lang="zh"><meta charset="utf-8"><title>设计还原检查</title><style>body{font:15px system-ui;margin:24px;background:#f5f6f8;color:#17202a}nav{display:flex;gap:16px;margin:16px 0;flex-wrap:wrap}img{max-width:100%;border:1px solid #ccc}pre{white-space:pre-wrap}button{padding:8px}section{overflow:auto}table{border-collapse:collapse;width:100%;margin:12px 0}td,th{border:1px solid #d6dbe4;padding:6px;text-align:left;font-size:12px}</style><h1>设计还原检查：${escape(status)}</h1><p>像素相似度 ${visual.metrics.similarity.toFixed(2)}% · SSIM ${visual.metrics.ssim.toFixed(4)} · 最大局部差异 ${(visual.metrics.maxLocalChangedRatio * 100).toFixed(2)}%</p><p>左：参考原图；右：实现图。原图未缩放、替换或裁剪。展示缩放不影响记录的原始像素。</p><nav><a href="side-by-side.png">并排原尺寸</a><a href="spatial-hotspots.png">空间热点标注</a><a href="heatmap.png">差异热图</a><a href="overlay.png">50% 叠加</a><a href="report.json">完整报告与节点/CSS 对应</a></nav><section><img src="spatial-hotspots.png" alt="设计与实现的连通差异区域标注；红色前三处、橙色后续区域"></section><p>编号对应 OpenCV 连通差异轮廓，框标出局部范围；两张图使用同一未缩放坐标。红色为像素差异最多的三个区域，橙色为后续区域。</p><h2>差异连通区域</h2><table><tr><th>编号</th><th>x,y</th><th>宽×高</th><th>变化像素</th><th>框内变化率</th></tr>${contourSummary.map(region => `<tr><td>${region.id}</td><td>${region.x},${region.y}</td><td>${region.width}×${region.height}</td><td>${region.changedPixels}</td><td>${region.bboxChangedPercent}%</td></tr>`).join("")}</table><h2>32×32空间热点网格</h2><p>网格提供固定尺度的局部变化率，可筛选散布的文字像素差别；不直接推断差异原因。</p><table><tr><th>x,y</th><th>宽×高</th><th>变化像素</th><th>局部变化率</th><th>平均颜色误差</th></tr>${hotspotSummary.map(region => `<tr><td>${region.x},${region.y}</td><td>${region.width}×${region.height}</td><td>${region.changedPixels}</td><td>${region.changedPercent}%</td><td>${region.meanAbsoluteError.toFixed(2)}</td></tr>`).join("")}</table><h2>节点和图标视觉检查</h2><p>有 data-design-node-id 时按精确节点核对边界和原素材。Figma 矢量节点没有实现映射时，仍按设计坐标测该位置局部像素；此结果只说明固定区域差异，不能证明实现图标的位置或来源正确。</p><table><tr><th>节点</th><th>映射状态</th><th>相似度</th><th>变化率</th><th>dx,dy,dw,dh</th><th>边框 IoU</th><th>状态</th></tr>${regionSummary.map(region => `<tr><td>${escape(region.name || region.nodeId)}<br>${escape(region.nodeId)}</td><td>${region.implementationMapping === "exact-node" ? "精确节点映射" : region.implementationMapping === "reference-position-unmapped" ? "设计坐标区域；实现未映射" : "其他诊断区域"}</td><td>${region.similarity ?? "—"}</td><td>${region.changedPixelRatio ?? "—"}</td><td>${region.geometryDelta ? `${region.geometryDelta.x.toFixed(1)}, ${region.geometryDelta.y.toFixed(1)}, ${region.geometryDelta.width.toFixed(1)}, ${region.geometryDelta.height.toFixed(1)}` : "—"}</td><td>${region.boundingBoxIoU}</td><td>${region.status}${region.reason ? `: ${escape(region.reason)}` : ""}</td></tr>`).join("")}</table><h2>自动关联的明确检查问题</h2><p>候选原因只来自这个 nodeId 的明确字体、文字、布局、背景或矢量图标检查结果；无结构化问题时不猜故障原因。</p><pre>${escape(JSON.stringify(nodeCauseDiagnostics, null, 2))}</pre><h2>视觉模型辅助评审</h2><pre>${escape(JSON.stringify(visionJudge, null, 2))}</pre><h2>源码写法检查</h2><pre>${escape(JSON.stringify(codeAudit, null, 2))}</pre><h2>待修复与未验证</h2><pre>${escape(JSON.stringify({ resourceErrors, styles: styles.issues, warnings }, null, 2))}</pre></html>`);
    const result = { ...report, browser: browser ? { url: browser.url, viewport: browser.viewport, fullPage: browser.fullPage, selector: browser.selector, browserLaunches: browser.browserLaunches, elements: browser.elements.length, resources: browser.resources.length, detail: files.report } : undefined, implementationGuide: { rules: guide.rules, nodeCount: guide.nodes.length, detail: files.report } };
    const previewKeys = ["sideBySide", "heatmap", "overlay"] as const;
    const inlineImages = previewKeys.reduce((sum, key) => sum + comparison[key].length, 0) <= 4 * 1024 * 1024;
    return { content: [text({ ...result, inlineImages, imageOrder: inlineImages ? previewKeys : [], note: inlineImages ? undefined : "原尺寸视觉制品超过 MCP 消息预算；完整图已保存到 files，不缩图。" }), ...(inlineImages ? previewKeys.map(key => ({ type: "image" as const, data: comparison[key].toString("base64"), mimeType: "image/png" })) : [])] };
  }));
  return { close: capture.close };
}
