import { createHash } from "node:crypto";
import { parseBridgeAsset } from "./figma-bridge-protocol.js";
import type { AssetExtractionInput, AssetKind, AssetResponseRecord, AssetSource, AssetSummary } from "./types.js";

const URL_PATTERN = /https:\/\/[^\s"'<>`)]+/gi;

function shortId(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

function mimeFromUrl(value: string): string | undefined {
  try {
    const path = new URL(value).pathname.toLowerCase();
    const extension = path.split(".").pop();
    if (!extension) return undefined;
    const map: Record<string, string> = {
      png: "image/png",
      jpg: "image/jpeg",
      jpeg: "image/jpeg",
      gif: "image/gif",
      webp: "image/webp",
      avif: "image/avif",
      svg: "image/svg+xml",
      ico: "image/x-icon",
      woff: "font/woff",
      woff2: "font/woff2",
      ttf: "font/ttf",
      otf: "font/otf",
    };
    return map[extension];
  } catch {
    return undefined;
  }
}

function kindFrom(mimeType: string | undefined, value: string, source: AssetSource): AssetKind {
  if (source === "css-background") return "background";
  if (mimeType?.includes("svg") || /\.svg(?:[?#]|$)/i.test(value)) return "svg";
  if (mimeType?.startsWith("image/") || /\.(?:png|jpe?g|gif|webp|avif|ico)(?:[?#]|$)/i.test(value)) return "image";
  if (mimeType?.startsWith("font/") || /\.(?:woff2?|ttf|otf)(?:[?#]|$)/i.test(value)) return "font";
  return "other";
}

function decodeCandidate(value: string): string {
  return value.trim().replace(/^['"]|['"]$/g, "").replace(/[),;]+$/, "");
}

function extractAttributeUrls(html: string, tag: string, attribute: string): string[] {
  const result: string[] = [];
  const tagPattern = new RegExp(`<${tag}\\b[^>]*\\b${attribute}\\s*=\\s*["']([^"']+)["']`, "gi");
  for (const match of html.matchAll(tagPattern)) result.push(decodeCandidate(match[1]));
  return result;
}

function responseByUrl(responses: AssetResponseRecord[]): Map<string, AssetResponseRecord> {
  return new Map(responses.map((response) => [response.url, response]));
}

export function extractAssets(input: AssetExtractionInput): AssetSummary[] {
  const byUrl = new Map<string, AssetSummary>();
  const responseMap = responseByUrl(input.responses);
  const add = (rawUrl: string, source: AssetSource, forcedKind?: AssetKind, inlineValue?: string) => {
    const url = decodeCandidate(rawUrl);
    if (!url) return;
    if (url.startsWith("data:")) {
      const id = shortId(inlineValue || url);
      byUrl.set(`inline:${id}`, {
        id,
        url: `inline-svg:${id}`,
        kind: "svg",
        mimeType: "image/svg+xml",
        source: "svg",
        downloadable: false,
        warnings: ["内联 SVG 没有可直接下载的 URL。"],
      });
      return;
    }
    if (!/^https:\/\//i.test(url)) {
      if (!url.startsWith("figma-plugin:")) return;
      try { parseBridgeAsset(url); } catch { return; }
    }
    const response = responseMap.get(url);
    const mimeType = response?.contentType || input.assetMimeTypes?.[url] || mimeFromUrl(url);
    const kind = forcedKind || kindFrom(mimeType, url, source);
    const key = url.split("#")[0];
    if (byUrl.has(key)) return;
    byUrl.set(key, {
      id: shortId(key),
      url,
      kind,
      mimeType,
      bytes: response?.bytes,
      source,
      downloadable: !(input.assetMetadata?.[url]?.usage === "hidden-reserve" && input.assetMetadata[url].resourceRole !== "image-fill"),
      ...(input.assetMetadata?.[url]?.usage === "hidden-reserve" ? { warnings: [input.assetMetadata[url].resourceRole === "image-fill" ? "隐藏备用填充：仅按明确请求读取原始图片字节，不属于当前页面素材。" : "隐藏备用内容：当前可见状态不自动导出；完整图层和隐藏原因已保留。"] } : {}),
      ...input.assetMetadata?.[url],
    });
  };

  for (const url of extractAttributeUrls(input.html, "img", "(?:src|data-src|data-original)")) add(url, "img");
  for (const url of extractAttributeUrls(input.html, "source", "src")) add(url, "img");
  for (const srcset of extractAttributeUrls(input.html, "source", "srcset")) add(srcset.split(",")[0].trim().split(/\s+/)[0], "img");
  for (const url of extractAttributeUrls(input.html, "link", "href")) add(url, "link");
  for (const cssUrl of input.html.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)) add(cssUrl[1], "css-background");

  for (const svg of input.html.matchAll(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi)) {
    const id = shortId(svg[0]);
    byUrl.set(`inline:${id}`, {
      id,
      url: `inline-svg:${id}`,
      kind: "svg",
      mimeType: "image/svg+xml",
      source: "svg",
      downloadable: false,
      warnings: ["内联 SVG 没有可直接下载的 URL。"],
    });
  }

  for (const url of input.performanceUrls) add(url, "network");
  for (const response of input.responses) {
    if (response.status >= 200 && response.status < 300) add(response.url, "network");
  }

  return [...byUrl.values()];
}

export function extractJsonAssetUrls(value: unknown, limit = 500): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  const visit = (current: unknown, depth: number): void => {
    if (result.length >= limit || depth > 8) return;
    if (typeof current === "string") {
      try {
        const url = new URL(current);
        if (url.protocol !== "https:" || seen.has(url.toString())) return;
        const candidate = url.toString();
        const path = url.pathname.toLowerCase();
        if (mimeFromUrl(candidate) || /(?:image|icon|asset|thumbnail|export|upload|resource)/i.test(path)) {
          seen.add(candidate);
          result.push(candidate);
        }
      } catch {
        // Ignore non-URL JSON strings.
      }
      return;
    }
    if (Array.isArray(current)) {
      for (const item of current) visit(item, depth + 1);
      return;
    }
    if (current && typeof current === "object") {
      for (const item of Object.values(current)) visit(item, depth + 1);
    }
  };
  visit(value, 0);
  return result;
}

export function filterAssets(assets: AssetSummary[], kinds?: AssetKind[]): AssetSummary[] {
  if (!kinds || kinds.length === 0) return assets;
  return assets.filter((asset) => kinds.includes(asset.kind));
}

export function partitionAssets(assets: AssetSummary[], classified = assets.some(asset => asset.usage !== undefined)) {
  if (!classified) return { assets };
  const current = assets.filter(asset => asset.usage !== "hidden-reserve");
  const hiddenAssets = assets.filter(asset => asset.usage === "hidden-reserve");
  return { assets: current, hiddenAssets, assetCounts: { currentPage: current.length, hiddenReserve: hiddenAssets.length, total: assets.length } };
}
