import { McpError } from "./errors.js";
import { figmaRoute } from "./providers/figma.js";

export const BRIDGE_PROTOCOL = "design-context-figma/1";
export const BRIDGE_METHODS = ["GET_FILE_INFO", "GET_DOCUMENT", "GET_NODE", "EXPORT_NODE", "GET_IMAGE"] as const;
export type BridgeMethod = typeof BRIDGE_METHODS[number];
export interface BridgeFile {
  fileKey: string;
  fileName: string;
  session: string;
  revision: number;
  identitySource: "plugin" | "user-confirmed";
}
export interface BridgeAsset {
  fileKey: string;
  nodeId: string;
  session: string;
  revision: number;
  format: "PNG" | "SVG" | "IMAGE";
  imageHash?: string;
}

export function bridgeAssetUrl(asset: BridgeAsset): string {
  const url = new URL(`figma-plugin://export/${asset.fileKey}/${encodeURIComponent(asset.nodeId)}.${asset.format === "SVG" ? "svg" : asset.format === "IMAGE" ? "image" : "png"}`);
  url.searchParams.set("session", asset.session);
  url.searchParams.set("revision", String(asset.revision));
  if (asset.imageHash) url.searchParams.set("hash", asset.imageHash);
  return url.toString();
}

// Internal handles are never fetched as URLs. They can only invoke the paired,
// read-only plugin, with the exact originating file/session/revision.
export function parseBridgeAsset(raw: string, referer?: string): BridgeAsset {
  const fail = (): never => { throw new McpError("ASSET_NOT_ALLOWED", "Figma 插件资源标识无效或不属于当前文件。", "重新读取目标页面，使用返回的原图资源标识。"); };
  let url: URL;
  try { url = new URL(raw); } catch { return fail(); }
  const match = url.pathname.match(/^\/([A-Za-z0-9_-]+)\/((?:I)?\d+%3A\d+(?:%3B\d+%3A\d+)*)\.(png|svg|image)$/i);
  if (url.protocol !== "figma-plugin:" || url.hostname !== "export" || url.port || url.username || url.password || url.hash || !match) return fail();
  const session = url.searchParams.get("session") || "";
  const revision = Number(url.searchParams.get("revision"));
  const imageHash = url.searchParams.get("hash") || undefined;
  if (!/^[a-f0-9-]{36}$/.test(session) || !url.searchParams.has("revision") || !Number.isSafeInteger(revision) || revision < 0 || (imageHash && !/^[a-f0-9]{40,64}$/i.test(imageHash))) return fail();
  if ([...url.searchParams.keys()].some(key => !["session", "revision", "hash"].includes(key)) || [...url.searchParams.keys()].length !== new Set(url.searchParams.keys()).size) return fail();
  if (referer) {
    const origin = new URL(referer);
    if (!(origin.protocol === "https:" && (origin.hostname === "figma.com" || origin.hostname.endsWith(".figma.com"))) || figmaRoute(referer).fileKey !== match[1]) return fail();
  }
  const format = match[3].toLowerCase() === "svg" ? "SVG" : match[3].toLowerCase() === "image" ? "IMAGE" : "PNG";
  if ((format === "IMAGE") !== Boolean(imageHash)) return fail();
  return { fileKey: match[1], nodeId: decodeURIComponent(match[2]), format, session, revision, ...(imageHash ? { imageHash } : {}) };
}
