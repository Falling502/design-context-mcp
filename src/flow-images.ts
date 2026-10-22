import { createHash } from "node:crypto";
import { imageMatchesMime } from "./image-content.js";
import type { BrowserManager } from "./browser.js";
import { McpError } from "./errors.js";

export type ImageContent = { type: "image"; data: string; mimeType: string };
export type ThumbnailPage = { id: string; name: string; pageUrl: string; thumbnailUrl?: string };
export type ThumbnailInfo = { pageId: string; name: string; source: "thumbnail-url"; sourceUrl: string; bytes: number; sha256: string; mimeType: string; contentIndex: number };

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
  const urlCache = new Map<string, { body: Buffer; mimeType: string }>();
  for (const page of pages) {
    if (!page.thumbnailUrl) {
      throw new McpError("THUMBNAIL_UNAVAILABLE", `页面 ${page.id} 没有平台提供的缩略图 URL。`, "确认左侧页面树返回了 thumbnailUrl 后重试；不会用页面截图或其他图片替代。", page.name);
    }
    if (typeof manager.requestAsset !== "function") {
      throw new McpError("THUMBNAIL_UNAVAILABLE", `页面 ${page.id} 无法下载缩略图。`, "当前浏览器管理器不支持资源下载；不会用页面截图或其他图片替代。", page.name);
    }
    let body: Buffer | undefined;
    let mimeType = "image/png";
    try {
      const cached = urlCache.get(page.thumbnailUrl);
      if (cached) {
        body = cached.body;
        mimeType = cached.mimeType;
      } else {
        const response = await manager.requestAsset(page.thumbnailUrl, referer);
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
        body = response.body;
        mimeType = responseMimeType;
        urlCache.set(page.thumbnailUrl, { body, mimeType });
      }
    } catch (error) {
      if (error instanceof McpError) throw error;
      throw new McpError("THUMBNAIL_UNAVAILABLE", `页面 ${page.id} 缩略图下载失败。`, "确认缩略图 URL、登录态和网络后重试；不会用页面截图或其他图片替代。", error instanceof Error ? error.message : undefined);
    }
    if (!body || body.length === 0) {
      throw new McpError("THUMBNAIL_UNAVAILABLE", `页面 ${page.id} 缩略图为空。`, "确认缩略图接口返回非空图片后重试；不会用页面截图或其他图片替代。", page.name);
    }
    const contentIndex = content.length + 1;
    const image = { type: "image" as const, data: body.toString("base64"), mimeType };
    content.push(image);
    pageImages.set(page.id, image);
    thumbnails.push({ pageId: page.id, name: page.name, source: "thumbnail-url", sourceUrl: page.thumbnailUrl, bytes: body.length, sha256: createHash("sha256").update(body).digest("hex"), mimeType, contentIndex });
  }
  return { content, thumbnails, warnings, pageImages };
}

export async function verifyExtractedThumbnails(manager: BrowserManager, pages: ThumbnailPage[], referer: string, maxBytes: number): Promise<Array<Omit<ThumbnailInfo, "contentIndex">>> {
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
