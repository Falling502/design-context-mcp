import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile, stat } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { AppConfig } from "./config.js";
import type { BrowserManager } from "./browser.js";
import type { VisualReference } from "./visual-tools.js";
import { downloadAsset } from "./downloads.js";
import { imageMatchesMime } from "./image-content.js";
import { McpError } from "./errors.js";
import { buildImplementationGuide } from "./implementation-guide.js";
import { DEFAULT_VISUAL_THRESHOLDS, inspectImage } from "./visual-image.js";
import { codeRulesPrompt, codeRulesSchema, loadCodeRules, rulesHash } from "./code-rules/config.js";

export type ImplementationTarget = "web" | "wechat-miniprogram" | "uniapp";
const sha = (body: Buffer | string) => createHash("sha256").update(body).digest("hex");
// Keys are canonicalized, but child/fill arrays retain the platform's order.
function canonical(value: any): string {
  return JSON.stringify(value, (_key, child) => child && typeof child === "object" && !Array.isArray(child)
    ? Object.fromEntries(Object.entries(child).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : child);
}
async function imageHealth(body: Buffer) {
  try { return await inspectImage(body); }
  catch (error) {
    if (error instanceof McpError && error.code === "VISUAL_LIMIT") return { status: "not-checked", reason: error.message };
    throw error;
  }
}
const targetRules: Record<ImplementationTarget, string[]> = {
  web: ["使用项目已有框架和组件，语义 HTML 与 CSS Flex/Grid；不把设计层级逐层复制成 DOM。", "关键元素通过 data-design-node-id 或明确 selector 映射；对应样式块保留 design-node 备注。"],
  "wechat-miniprogram": ["使用项目现有 WXML/WXSS/JS/TS 结构与 view/text/image/button；不输出 HTML DOM API。", "按照设计画布宽度与目标设备制定 px/rpx 换算，字号/间距使用同一换算依据；不直接把所有 px 替换为 rpx。", "原图作为 image 或 WXSS 背景，遵守微信实际资源路径与背景图片支持规则；避免为凑效果把整页导图作为背景。", "Figma 多层填充图标可能有 SVG 渲染差异；若资料包包含同 nodeId 官方 PNG，按设计尺寸选择该 PNG，并按 SHA-256 校验。SVG 与 PNG 是可选版本，禁止叠放或自行重绘。", "用开发者工具或真机的同尺寸截图比较；当前 MCP 不检查真实 WXML/WXSS/字体加载，未验证项必须保留。"],
  uniapp: ["使用项目现有 uni-app/Vue 组件和样式约定，view/text/image 等按实际编译目标实现。", "明确 H5 或小程序编译目标与单位换算；不能用 H5 DOM 检查结论冒充小程序真机通过。"],
};

export async function preparePagePackage(input: {
  reference: VisualReference;
  target: ImplementationTarget;
  config: AppConfig;
  manager: Pick<BrowserManager, "requestAsset">;
  sourceProjectPath?: string;
}) {
  const { reference, config, target } = input;
  const loadedRules = await loadCodeRules(input.sourceProjectPath || config.projectRoot);
  const codeRules = { rules: loadedRules.rules, sha256: loadedRules.sha256 };
  const mimeType = reference.mimeType.split(";", 1)[0].trim().toLowerCase();
  if (!reference.body.length || reference.body.length > config.maxDownloadBytes || !mimeType.startsWith("image/") || !imageMatchesMime(reference.body, mimeType)) {
    throw new McpError("DOWNLOAD_FAILED", "页面资料包原图为空、超限或 MIME/文件头不匹配。", "使用该页面自身的原图，不使用截图或其他页面替换。");
  }
  const health = await imageHealth(reference.body);
  const rawNode = reference.node ? JSON.stringify(reference.node) : undefined;
  const downloaded = new Map<string, { sourceUrl: string; bytes: number; sha256: string; mimeType?: string; path?: string }>();
  downloaded.set(reference.sourceUrl, { sourceUrl: reference.sourceUrl, bytes: reference.body.length, sha256: sha(reference.body), mimeType });
  const currentAssets = reference.assets.filter(asset => asset.usage !== "hidden-reserve");
  // Keep the original asset list even when multiple nodes share identical bytes.
  const urls = [...new Set(currentAssets.map(asset => asset.url))];
  let next = 0;
  const errors: Array<{ sourceUrl: string; reason: string }> = [];
  await Promise.all(Array.from({ length: Math.min(4, urls.length) }, async () => {
    while (next < urls.length) {
      const url = urls[next++];
      if (downloaded.has(url)) continue;
      try {
        const saved = await downloadAsset({ manager: input.manager, pageUrl: reference.pageUrl, assetUrl: url, config });
        const imageRequired = currentAssets.some(asset => asset.url === url && ["image", "svg", "background"].includes(asset.kind));
        if (imageRequired && !saved.mimeType?.startsWith("image/")) throw new Error("图片资源未返回图片 MIME");
        const body = await readFile(saved.path);
        if (sha(body) !== saved.sha256 || body.length !== saved.bytes) throw new Error("落盘文件与下载校验不一致");
        if (imageRequired) await imageHealth(body);
        downloaded.set(url, saved);
      } catch (error) { errors.push({ sourceUrl: url, reason: error instanceof Error ? error.message : String(error) }); }
    }
  }));
  if (errors.length) throw new McpError("DOWNLOAD_FAILED", "页面资料包有素材下载失败，未发布部分成功资料包。", "修复失败资源后重新准备；禁止用纯色、占位或其他图片补齐。", JSON.stringify(errors));
  const assets = currentAssets.map(asset => ({ ...asset, ...downloaded.get(asset.url)! }));
  const guide = buildImplementationGuide(reference.node, reference.layerVisibility, assets);
  const content = {
    schemaVersion: 1,
    target,
    source: { provider: reference.provider, pageId: reference.pageId, pageUrl: reference.pageUrl, sourceUrl: reference.sourceUrl },
    original: { bytes: reference.body.length, mimeType, sha256: sha(reference.body) },
    nodeSha256: rawNode ? sha(rawNode) : undefined,
    assetMetadata: currentAssets,
    assetIdentity: assets.map(asset => ({ nodeId: asset.nodeId, sourceUrl: asset.sourceUrl, sha256: asset.sha256, bytes: asset.bytes, mimeType: asset.mimeType })),
    hiddenAssets: reference.hiddenAssets,
    assetExclusions: reference.assetExclusions,
    layerVisibility: reference.layerVisibility,
    targetRules: targetRules[target],
    codeRules,
    guide,
    thresholds: DEFAULT_VISUAL_THRESHOLDS,
  };
  const packageId = sha(canonical(content));
  const folder = join(config.projectRoot, ".lanhu/page-packages", packageId);
  await mkdir(folder, { recursive: true });
  const extension = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/svg+xml": "svg", "image/gif": "gif", "image/avif": "avif" }[mimeType] || "image";
  const originalPath = join(folder, `original.${extension}`);
  await writeFile(originalPath, reference.body);
  const nodePath = rawNode ? join(folder, "full-node.json") : undefined;
  if (nodePath) await writeFile(nodePath, rawNode!);
  const unknown = [
    ...(guide.styleSource === "not-available" ? ["平台没有提供结构化节点样式；先使用元素标注或 expectedElements 明确映射，不能猜测。"] : []),
    "素材完整性仅覆盖本次平台返回的当前资源清单；不以资源清单非空证明设计文件全量完成。",
    ...(target !== "web" ? ["小程序原生字体、WXML/WXSS/原生布局及真机交互尚未由本工具验证。"] : []),
    "同一资料包减少输入差异，不保证不同代码模型输出一致；必须继续比较原图与实际实现。",
  ];
  const manifestPath = join(folder, "page-package.json");
  const manifest = { ...content, packageId, assets, originalPath, nodePath, health, unknown, manifestPath };
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2));
  const instructionsPath = join(folder, "implementation-contract.md");
  await writeFile(instructionsPath, [
    `# 页面实现合同 ${packageId}`, `目标平台：${target}`, `页面 ID：${reference.pageId}`, `资料包：${manifestPath}`, `原图：${originalPath}`,
    ...(nodePath ? [`完整原始节点：${nodePath}`] : []),
    "先读取资料包、节点与原图，再写代码。所有数值和资源使用包内记录，未知项必须标明。", ...targetRules[target], ...guide.rules,
    `代码规则快照 SHA-256：${codeRules.sha256}。项目规则来源：${loadedRules.source}。`, ...codeRulesPrompt(codeRules.rules, target),
    "每个模块完成后运行 design_audit_code 与 design_compare_implementation：pagePackagePath 使用本资料包 manifestPath，同时传入 sourceProjectPath；实现 URL 或截图应与设计画布尺寸一致。不要混用另一版本原图。",
    "固定的视觉评审模型辅助指出可见差异；像素、字体、图片原素材 SHA-256 和资源失败不得被模型意见覆盖。", ...unknown,
  ].join("\n\n"));
  return { manifest, manifestPath, instructionsPath, originalPath, nodePath, packageId };
}

export async function loadPagePackage(path: string, config: AppConfig): Promise<VisualReference> {
  const read = async (file: string) => {
    if (typeof file !== "string" || !isAbsolute(file)) throw new McpError("INVALID_PATH", "页面资料包文件路径必须为绝对路径。", "使用 design_prepare_page 返回的 manifestPath。");
    const info = await stat(file);
    if (!info.isFile() || !info.size || info.size > config.maxDownloadBytes) throw new McpError("VISUAL_INVALID", "资料包文件为空或超限。", "重新准备完整的页面资料包。");
    return readFile(file);
  };
  const manifest = JSON.parse((await read(path)).toString("utf8"));
  if (manifest.schemaVersion !== 1 || !["web", "wechat-miniprogram", "uniapp"].includes(manifest.target) || !Array.isArray(manifest.assets) || !Array.isArray(manifest.assetIdentity) || !Array.isArray(manifest.assetMetadata)) {
    throw new McpError("VISUAL_INVALID", "页面资料包结构不受支持。", "使用当前 design_prepare_page 生成资料包。");
  }
  const { schemaVersion, target, source, original, nodeSha256, assetMetadata, assetIdentity, hiddenAssets, assetExclusions, layerVisibility, targetRules, guide, thresholds, codeRules } = manifest;
  const id = sha(canonical({ schemaVersion, target, source, original, nodeSha256, assetMetadata, assetIdentity, hiddenAssets, assetExclusions, layerVisibility, targetRules, guide, thresholds, ...(codeRules ? { codeRules } : {}) }));
  if (id !== manifest.packageId) throw new McpError("VISUAL_INVALID", "页面资料包合同发生变化。", "重新准备并让各模型使用同一 packageId，不混用手工修改的数据。");
  const parsedRules = codeRules ? codeRulesSchema.parse(codeRules.rules) : undefined;
  if (parsedRules && rulesHash(parsedRules) !== codeRules.sha256) throw new McpError("CODE_RULES_INVALID", "代码规则快照散列不一致。", "重新生成资料包。");
  const body = await read(manifest.originalPath);
  if (sha(body) !== original.sha256 || body.length !== original.bytes || !imageMatchesMime(body, original.mimeType)) throw new McpError("VISUAL_INVALID", "资料包原图与记录的校验值不一致。", "重新准备页面，禁止使用替换后的图片。");
  let node;
  if (nodeSha256) {
    const raw = await read(manifest.nodePath);
    if (sha(raw) !== nodeSha256) throw new McpError("VISUAL_INVALID", "完整节点文件已改变。", "使用同一版本的完整节点和原图。");
    node = JSON.parse(raw.toString("utf8"));
  }
  if (manifest.assets.length !== assetIdentity.length || manifest.assets.length !== assetMetadata.length) throw new McpError("VISUAL_INVALID", "资料包素材数量已改变。", "重新准备完整资料包。");
  const localAssets = [];
  for (let index = 0; index < manifest.assets.length; index++) {
    const asset = manifest.assets[index], expected = assetIdentity[index];
    if (asset.url !== expected.sourceUrl || asset.sourceUrl !== expected.sourceUrl || asset.nodeId !== expected.nodeId || asset.sha256 !== expected.sha256 || asset.bytes !== expected.bytes || asset.mimeType !== expected.mimeType) {
      throw new McpError("VISUAL_INVALID", "资料包素材来源或校验值已改变。", "重新准备资料包，不按名称替换素材。");
    }
    const file = asset.url === source.sourceUrl ? manifest.originalPath : asset.path;
    const bytes = await read(file);
    if (bytes.length !== expected.bytes || sha(bytes) !== expected.sha256) throw new McpError("VISUAL_INVALID", "资料包素材文件丢失或已改变。", "重新准备完整资料包。");
    localAssets.push({ sourceUrl: asset.url, path: file, sha256: expected.sha256, bytes: expected.bytes, mimeType: expected.mimeType });
  }
  return { provider: source.provider, pageUrl: source.pageUrl, pageId: source.pageId, sourceUrl: source.sourceUrl, body, mimeType: original.mimeType, node, layerVisibility, assets: assetMetadata, hiddenAssets, assetExclusions, localAssets, ...(parsedRules ? { codeRules: parsedRules } : {}), packageIdentity: { packageId: manifest.packageId, manifestPath: path, target } };
}
