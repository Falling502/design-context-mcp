import { isIP } from "node:net";
import { basename, isAbsolute, relative, resolve } from "node:path";
import { McpError } from "./errors.js";

const PAGE_HOST = "lanhuapp.com";
const MAX_FILENAME_LENGTH = 180;

function hostIsLanhu(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === PAGE_HOST || host.endsWith(`.${PAGE_HOST}`);
}

function hostIsLanhuObjectStorage(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return (
    /^(lanhu|lanhustatic|lanhu-cdn)\.oss-cn-[a-z0-9-]+\.aliyuncs\.com$/.test(host) ||
    host.endsWith(".alipic.lanhuapp.com")
  );
}

function hostIsDesignPlatform(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return host === "figma.com" || host.endsWith(".figma.com") || host === "mockplus.cn" || host.endsWith(".mockplus.cn") || host === "mockplus.com" || host.endsWith(".mockplus.com");
}

function hostIsDesignAsset(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  return hostIsDesignPlatform(host) || /^figma-[a-z0-9-]+\.s3[.-][a-z0-9-]+\.amazonaws\.com$/.test(host) || host.endsWith(".mockpluscdn.com");
}

function isPrivateIp(hostname: string): boolean {
  const normalized = hostname.toLowerCase();
  const kind = isIP(normalized);
  if (kind === 4) {
    const octets = normalized.split(".").map(Number);
    const [a, b] = octets;
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  if (kind === 6) {
    return normalized === "::1" || normalized === "::" || normalized.startsWith("fc") ||
      normalized.startsWith("fd") || normalized.startsWith("fe8") ||
      normalized.startsWith("fe9") || normalized.startsWith("fea") || normalized.startsWith("feb");
  }
  return normalized === "localhost" || normalized.endsWith(".localhost");
}

function parseHttpsUrl(value: string, code: "INVALID_URL" | "ASSET_NOT_ALLOWED"): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new McpError(code, "URL 格式无效。", "请传入完整的 HTTPS 蓝湖 URL。");
  }
  if (url.protocol !== "https:" || !url.hostname || isPrivateIp(url.hostname)) {
    throw new McpError(code, "只允许访问 HTTPS 公网地址。", "请检查 URL 协议和主机名。");
  }
  return url;
}

export function assertTrustedPageUrl(value: string): URL {
  const url = parseHttpsUrl(value, "INVALID_URL");
  if (!hostIsLanhu(url.hostname)) {
    throw new McpError("INVALID_URL", "页面 URL 必须属于蓝湖域名。", "请传入 lanhuapp.com 的分享或页面链接。");
  }
  return url;
}

export function assertTrustedDesignPageUrl(value: string): URL {
  const url = parseHttpsUrl(value, "INVALID_URL");
  if (!hostIsLanhu(url.hostname) && !hostIsDesignPlatform(url.hostname)) {
    throw new McpError("INVALID_URL", "页面 URL 必须属于支持的设计平台。", "请传入 Lanhu、Figma 或 Mockplus 的页面链接。");
  }
  return url;
}

export function assertTrustedAssetUrl(value: string): URL {
  const url = parseHttpsUrl(value, "ASSET_NOT_ALLOWED");
  if (!hostIsLanhu(url.hostname) && !hostIsLanhuObjectStorage(url.hostname) && !hostIsDesignAsset(url.hostname)) {
    throw new McpError("ASSET_NOT_ALLOWED", "资源 URL 不在蓝湖资源 allowlist 中。", "请先通过 lanhu_list_assets 获取页面资源 URL。");
  }
  return url;
}

export function safeFilename(input: string, fallback: string): string {
  const source = input.replace(/^[a-zA-Z]:[\\/]/, "");
  let name = basename(source).replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").trim().replace(/[. ]+$/g, "");
  if (!name || name === "." || name === "..") name = fallback;
  if (/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\..*)?$/i.test(name)) name = `_${name}`;
  return name.slice(0, MAX_FILENAME_LENGTH) || fallback;
}

export function assertInsideDirectory(candidate: string, root: string): string {
  const resolvedRoot = resolve(root);
  const resolvedCandidate = resolve(candidate);
  const rel = relative(resolvedRoot, resolvedCandidate);
  if (isAbsolute(rel) || rel === ".." || rel.startsWith(`..\\`) || rel.startsWith(`../`)) {
    throw new McpError("INVALID_PATH", "目标路径超出下载目录。", "请使用下载目录内的文件名。");
  }
  return resolvedCandidate;
}
