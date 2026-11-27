import { createHash } from "node:crypto";
import { imageMatchesMime } from "./image-content.js";
import type { BrowserManager } from "./browser.js";
import { McpError } from "./errors.js";

export type ImageContent = { type: "image"; data: string; mimeType: string };
export type ThumbnailPage = { id: string; name: string; pageUrl: string; thumbnailUrl?: string };
export type ThumbnailInfo = { pageId: string; name: string; source: "thumbnail-url"; sourceUrl: string; bytes: number; sha256: string; mimeType: string; contentIndex: number; imageHealth?: Awaited<ReturnType<typeof import("./visual-image.js").inspectImage>>; imageInspectionSkipped?: { reason: string; recovery: string } };

type VerifiedImage = { body: Buffer; mimeType: string; sha256: string };
type ThumbnailCache = {
  inFlight: Map<string, Promise<VerifiedImage>>;
};

// A manager represents one long-lived MCP process. Keeping the cache on that
// manager makes repeated tools and parallel page checks share one verified
// download without leaking data between independent server instances.
const managerCaches = new WeakMap<object, ThumbnailCache>();

function cacheFor(manager: BrowserManager): ThumbnailCache {
  const key = manager as object;
  let cache = managerCaches.get(key);
  if (!cache) {
    cache = { inFlight: new Map() };
    managerCaches.set(key, cache);
  }
  return cache;
}

export interface ThumbnailContentResult {
  content: ImageContent[];
  thumbnails: ThumbnailInfo[];
  warnings: string[];
  pageImages: Map<string, ImageContent>;
}

export async function flowThumbnailContent(manager: BrowserManager, pages: ThumbnailPage[], referer: string, maxBytes: number): Promise<ThumbnailContentResult> {
  const content: ImageContent[] = [];
  const thumbnails: ThumbnailInfo[] = [];
  const warnings: string[] = [];
  const pageImages = new Map<string, ImageContent>();
  const cache = cacheFor(manager);
  // Completed bytes are safe to reuse for every page in this one operation.
  // Across separate MCP calls we deliberately revalidate the origin so a
  // revoked/changed image cannot be hidden by a stale cache entry.
  const completed = new Map<string, VerifiedImage>();
  const loadVerified = async (page: ThumbnailPage): Promise<VerifiedImage> => {
    if (!page.thumbnailUrl) {
      throw new McpError("THUMBNAIL_UNAVAILABLE", `页面 ${page.id} 没有平台提供的缩略图 URL。`, "确认左侧页面树返回了 thumbnailUrl 后重试；不会用页面截图或其他图片替代。", page.name);
    }
    if (typeof manager.requestAsset !== "function") {
      throw new McpError("THUMBNAIL_UNAVAILABLE", `页面 ${page.id} 无法下载缩略图。`, "当前浏览器管理器不支持资源下载；不会用页面截图或其他图片替代。", page.name);
    }
    let verified: VerifiedImage;
    try {
      const cached = completed.get(page.thumbnailUrl);
      if (cached && cached.body.length <= maxBytes) {
        verified = cached;
      } else {
        const pending = cache.inFlight.get(page.thumbnailUrl);
        if (pending) {
          verified = await pending;
        } else {
          const request = (async (): Promise<VerifiedImage> => {
            const response = await manager.requestAsset(page.thumbnailUrl!, referer);
            if (response.body.length > maxBytes) {
              throw new McpError("DOWNLOAD_TOO_LARGE", `页面 ${page.id} 缩略图超过单文件大小限制。`, "选择较小的原始缩略图或提高 LANHU_MAX_DOWNLOAD_BYTES。");
            }
            if (response.status < 200 || response.status >= 300 || response.body.length === 0) {
              throw new McpError("THUMBNAIL_UNAVAILABLE", `页面 ${page.id} 缩略图下载失败。`, "确认缩略图 URL、登录态和网络后重试；不会用页面截图或其他图片替代。", `HTTP ${response.status}`);
            }
            const responseMimeType = response.contentType?.split(";", 1)[0]?.trim().toLowerCase();
            if (!responseMimeType?.startsWith("image/")) {
              throw new McpError("THUMBNAIL_UNAVAILABLE", `页面 ${page.id} 下载内容不是图片。`, "确认缩略图接口返回 image/* 内容后重试；不会用页面截图或其他图片替代。", responseMimeType || "content-type missing");
            }
            if (!imageMatchesMime(response.body, responseMimeType)) {
              throw new McpError("THUMBNAIL_UNAVAILABLE", `页面 ${page.id} 的下载内容与图片格式不符或格式不受支持。`, "检查平台返回的原始图片；不会生成或替换图片。", responseMimeType);
            }
            const result = { body: response.body, mimeType: responseMimeType, sha256: createHash("sha256").update(response.body).digest("hex") };
            completed.set(page.thumbnailUrl!, result);
            return result;
          })();
          cache.inFlight.set(page.thumbnailUrl, request);
          try {
            verified = await request;
          } finally {
            if (cache.inFlight.get(page.thumbnailUrl) === request) cache.inFlight.delete(page.thumbnailUrl);
          }
        }
      }
    } catch (error) {
      if (error instanceof McpError) throw error;
      throw new McpError("THUMBNAIL_UNAVAILABLE", `页面 ${page.id} 缩略图下载失败。`, "确认缩略图 URL、登录态和网络后重试；不会用页面截图或其他图片替代。", error instanceof Error ? error.message : undefined);
    }
    if (verified.body.length > maxBytes) {
      throw new McpError("DOWNLOAD_TOO_LARGE", `页面 ${page.id} 缩略图超过单文件大小限制。`, "选择较小的原始缩略图或提高 LANHU_MAX_DOWNLOAD_BYTES。");
    }
    if (!verified.body || verified.body.length === 0) {
      throw new McpError("THUMBNAIL_UNAVAILABLE", `页面 ${page.id} 缩略图为空。`, "确认缩略图接口返回非空图片后重试；不会用页面截图或其他图片替代。", page.name);
    }
    completed.set(page.thumbnailUrl, verified);
    return verified;
  };
  let next = 0;
  let failed = false;
  const workers = await Promise.allSettled(Array.from({ length: Math.min(4, pages.length) }, async () => {
    while (!failed) {
      const index = next++;
      if (index >= pages.length) return;
      try {
        await loadVerified(pages[index]);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  }));
  for (const outcome of workers) if (outcome.status === "rejected") throw outcome.reason;

  for (const page of pages) {
    const verified = completed.get(page.thumbnailUrl || "");
    // loadVerified stores completed entries only after all format checks. The
    // lookup above is local to this operation, so it cannot hide later source
    // failures while still letting duplicate URLs share bytes and hashes.
    if (!verified) throw new McpError("THUMBNAIL_UNAVAILABLE", `页面 ${page.id} 缩略图下载失败。`, "确认缩略图 URL、登录态和网络后重试；不会用页面截图或其他图片替代。", page.name);
    const contentIndex = content.length + 1;
    const image = { type: "image" as const, data: verified.body.toString("base64"), mimeType: verified.mimeType };
    content.push(image);
    pageImages.set(page.id, image);
    thumbnails.push({ pageId: page.id, name: page.name, source: "thumbnail-url", sourceUrl: page.thumbnailUrl!, bytes: verified.body.length, sha256: verified.sha256, mimeType: verified.mimeType, contentIndex });
  }
  return { content, thumbnails, warnings, pageImages };
}

export async function verifyExtractedThumbnails(manager: BrowserManager, pages: ThumbnailPage[], referer: string, maxBytes: number, visualInspection = false): Promise<Array<Omit<ThumbnailInfo, "contentIndex">>> {
  const checks: Array<Omit<ThumbnailInfo, "contentIndex">> = [];
  let next = 0;
  let failed = false;
  const outcomes = await Promise.allSettled(Array.from({ length: Math.min(4, pages.length) }, async () => {
    while (!failed) {
      const index = next++;
      if (index >= pages.length) return;
      try {
        const verified = await flowThumbnailContent(manager, [pages[index]], referer, maxBytes);
        const { contentIndex: _contentIndex, ...check } = verified.thumbnails[0];
        if (visualInspection) {
          const { inspectImage } = await import("./visual-image.js");
          try { check.imageHealth = await inspectImage(Buffer.from(verified.content[0].data, "base64")); }
          catch (error) {
            if (!(error instanceof McpError) || error.code !== "VISUAL_LIMIT") throw error;
            check.imageInspectionSkipped = { reason: error.message, recovery: error.recovery };
          }
        }
        checks[index] = check;
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  }));
  for (const outcome of outcomes) if (outcome.status === "rejected") throw outcome.reason;
  return checks;
}
