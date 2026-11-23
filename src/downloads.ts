import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, rename, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import type { AppConfig } from "./config.js";
import type { BrowserManager, AssetRequestResult } from "./browser.js";
import { McpError } from "./errors.js";
import { imageMatchesMime } from "./image-content.js";
import { parseBridgeAsset } from "./figma-bridge-protocol.js";
import { assertInsideDirectory, assertTrustedAssetUrl, assertTrustedDesignPageUrl, safeFilename } from "./security.js";

export interface DownloadedAsset {
  path: string;
  filename: string;
  mimeType?: string;
  bytes: number;
  sha256: string;
  sourceUrl: string;
  warnings: string[];
}

export interface DownloadAssetInput {
  manager: Pick<BrowserManager, "requestAsset">;
  pageUrl: string;
  assetUrl: string;
  filename?: string;
  overwrite?: boolean;
  config: Pick<AppConfig, "downloadDir" | "maxDownloadBytes">;
}

function contentTypeOnly(value: string | undefined): string | undefined {
  return value?.split(";", 1)[0].trim().toLowerCase() || undefined;
}

function extensionForMime(value: string | undefined): string {
  const map: Record<string, string> = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/gif": ".gif",
    "image/webp": ".webp",
    "image/avif": ".avif",
    "image/svg+xml": ".svg",
    "image/x-icon": ".ico",
    "font/woff": ".woff",
    "font/woff2": ".woff2",
    "font/ttf": ".ttf",
    "font/otf": ".otf",
  };
  return map[value || ""] || ".bin";
}

async function pathWithSuffix(path: string, overwrite: boolean): Promise<string> {
  if (overwrite) return path;
  try {
    await access(path);
  } catch {
    return path;
  }
  const extension = extname(path);
  const stem = path.slice(0, path.length - extension.length);
  for (let index = 1; index < 10_000; index += 1) {
    const candidate = `${stem}-${index}${extension}`;
    try {
      await access(candidate);
    } catch {
      return candidate;
    }
  }
  throw new McpError("DOWNLOAD_FAILED", "无法生成不重复的文件名。", "清理下载目录后重试。");
}

function filenameFromResponse(assetUrl: string, filename: string | undefined, mimeType: string | undefined): string {
  let candidate = filename;
  if (!candidate) {
    try {
      candidate = basename(new URL(assetUrl).pathname);
      if (assetUrl.startsWith("figma-plugin:") && candidate.endsWith(".image")) candidate = candidate.slice(0, -6);
    } catch {
      candidate = "asset";
    }
  }
  const safe = safeFilename(candidate || "asset", "asset");
  return extname(safe) ? safe : `${safe}${extensionForMime(mimeType)}`;
}

function validateResponse(response: AssetRequestResult, maxBytes: number): void {
  if (response.status < 200 || response.status >= 300) {
    throw new McpError("DOWNLOAD_FAILED", `资源返回 HTTP ${response.status}。`, "确认页面仍可访问后重试。");
  }
  if (response.body.length === 0) {
    throw new McpError("DOWNLOAD_FAILED", "资源下载返回空文件。", "确认原始资源仍可下载后重试。");
  }
  if (response.contentLength !== undefined && response.contentLength > maxBytes) {
    throw new McpError("DOWNLOAD_TOO_LARGE", "资源超过单文件大小限制。", "选择较小的资源或提高 LANHU_MAX_DOWNLOAD_BYTES。");
  }
  if (response.body.length > maxBytes) {
    throw new McpError("DOWNLOAD_TOO_LARGE", "资源超过单文件大小限制。", "选择较小的资源或提高 LANHU_MAX_DOWNLOAD_BYTES。");
  }
}

export async function downloadAsset(input: DownloadAssetInput): Promise<DownloadedAsset> {
  const pageUrl = assertTrustedDesignPageUrl(input.pageUrl).toString();
  const assetUrl = input.assetUrl.startsWith("figma-plugin:")
    ? (parseBridgeAsset(input.assetUrl, pageUrl), input.assetUrl)
    : assertTrustedAssetUrl(input.assetUrl).toString();
  const response = await input.manager.requestAsset(assetUrl, pageUrl);
  validateResponse(response, input.config.maxDownloadBytes);

  const mimeType = contentTypeOnly(response.contentType);
  if (mimeType === "text/html" || mimeType === "application/xhtml+xml" || mimeType === "application/json") {
    throw new McpError("DOWNLOAD_FAILED", "资源接口返回了网页或 JSON，未返回可下载资源。", "确认原始资源地址和登录态后重试。");
  }
  if (mimeType?.startsWith("image/") && !imageMatchesMime(response.body, mimeType)) {
    throw new McpError("DOWNLOAD_FAILED", "资源内容与图片格式不符或格式不受支持。", "检查平台返回的原始图片后重试；不会生成或替换图片。");
  }
  const filename = filenameFromResponse(assetUrl, input.filename, mimeType);
  await mkdir(input.config.downloadDir, { recursive: true });
  const initialPath = assertInsideDirectory(join(input.config.downloadDir, filename), input.config.downloadDir);
  const finalPath = await pathWithSuffix(initialPath, input.overwrite === true);
  const temporaryPath = assertInsideDirectory(join(input.config.downloadDir, `.${filename}.${randomUUID()}.tmp`), input.config.downloadDir);
  const digest = createHash("sha256").update(response.body).digest("hex");
  try {
    await writeFile(temporaryPath, response.body, { flag: "wx" });
    await rename(temporaryPath, finalPath);
  } catch (error) {
    throw new McpError("DOWNLOAD_FAILED", "资源写入本地失败。", "检查下载目录权限后重试。", error instanceof Error ? error.message : undefined);
  }
  return {
    path: finalPath,
    filename: basename(finalPath),
    mimeType,
    bytes: response.body.length,
    sha256: digest,
    sourceUrl: assetUrl,
    warnings: [],
  };
}
