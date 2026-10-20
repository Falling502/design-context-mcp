import { McpError } from "../errors.js";
import { extractLanhuSidebar } from "./lanhu.js";
import { extractFigmaSidebar } from "./figma.js";
import { extractMockplusSidebar } from "./mockplus.js";
import type { DesignProvider, DesignProviderId } from "./types.js";

const providers: Record<DesignProviderId, DesignProvider> = {
  lanhu: { id: "lanhu", matchesUrl: (url) => hostMatches(url, ["lanhuapp.com"]), extractSidebar: extractLanhuSidebar },
  figma: { id: "figma", matchesUrl: (url) => hostMatches(url, ["figma.com"]), extractSidebar: extractFigmaSidebar },
  mockplus: { id: "mockplus", matchesUrl: (url) => hostMatches(url, ["mockplus.cn", "mockplus.com"]), extractSidebar: extractMockplusSidebar },
};

function hostMatches(rawUrl: string, domains: string[]): boolean {
  try {
    const hostname = new URL(rawUrl).hostname.toLowerCase().replace(/\.$/, "");
    return domains.some((domain) => hostname === domain || hostname.endsWith(`.${domain}`));
  } catch {
    return false;
  }
}

export function detectProvider(rawUrl: string): DesignProviderId | undefined {
  return (Object.keys(providers) as DesignProviderId[]).find((id) => providers[id].matchesUrl(rawUrl));
}

export function getProvider(id: DesignProviderId): DesignProvider {
  return providers[id];
}

export function assertProviderUrl(provider: DesignProviderId, rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new McpError("INVALID_URL", "设计平台 URL 格式无效。", "请传入完整的 HTTPS 设计页面 URL。");
  }
  if (url.protocol !== "https:" || !providers[provider]?.matchesUrl(url.toString())) {
    throw new McpError("PROVIDER_MISMATCH", "页面 URL 与所选设计平台不匹配。", "检查 provider 参数或使用 provider=auto。");
  }
  return url;
}

/**
 * Normalizes provider URLs before browser navigation. Some copied Figma links
 * contain a filename segment encoded twice (for example `%25E5...`), which
 * Figma rejects with HTTP 403 even though the equivalent once-encoded URL is
 * valid in the browser.
 */
export function normalizeProviderUrl(provider: DesignProviderId, rawUrl: string): URL {
  const url = assertProviderUrl(provider, rawUrl);
  if (provider === "figma" && url.pathname.includes("%25")) {
    try {
      url.pathname = decodeURIComponent(url.pathname);
    } catch {
      // Keep the validated URL when a malformed escape is present.
    }
  }
  return url;
}

export function navigationWaitUntil(provider: DesignProviderId): "commit" | "domcontentloaded" {
  return provider === "figma" ? "commit" : "domcontentloaded";
}

export function isProviderNavigationApi(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    const hostname = url.hostname.toLowerCase();
    const path = url.pathname;
    if (hostname === "lanhuapp.com" || hostname.endsWith(".lanhuapp.com")) {
      return ["/api/project/project_sectors", "/api/project/images", "/api/project/multi_info"].includes(path);
    }
    if (hostname === "figma.com" || hostname.endsWith(".figma.com")) {
      return /^\/api\/(?:file|files|figma|design|project)\//.test(path) || /^\/api\/figment-proxy\/page$/.test(path) || /^\/file\//.test(path);
    }
    if (hostname === "mockplus.cn" || hostname.endsWith(".mockplus.cn") || hostname === "mockplus.com" || hostname.endsWith(".mockplus.com")) {
      return /^\/api\/v1\/app\/(?:info\/[^/]+|module\/[^/]+\/design)$/.test(path)
        || /^\/api\/(?:app|project|design|page|file)\//.test(path) || /^\/app\/[^/]+\/(?:design|data)/.test(path);
    }
    return false;
  } catch {
    return false;
  }
}
