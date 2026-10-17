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

export function isProviderNavigationApi(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    const hostname = url.hostname.toLowerCase();
    const path = url.pathname;
    if (hostname === "lanhuapp.com" || hostname.endsWith(".lanhuapp.com")) {
      return ["/api/project/project_sectors", "/api/project/images", "/api/project/multi_info"].includes(path);
    }
    if (hostname === "figma.com" || hostname.endsWith(".figma.com")) {
      return /^\/api\/(?:file|figma|design|project)\//.test(path) || /^\/file\//.test(path);
    }
    if (hostname === "mockplus.cn" || hostname.endsWith(".mockplus.cn") || hostname === "mockplus.com" || hostname.endsWith(".mockplus.com")) {
      return /^\/api\/(?:app|project|design|page|file)\//.test(path) || /^\/app\/[^/]+\/(?:design|data)/.test(path);
    }
    return false;
  } catch {
    return false;
  }
}
