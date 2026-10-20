import { describe, expect, it } from "vitest";
import { detectProvider, assertProviderUrl, isProviderNavigationApi, normalizeProviderUrl, navigationWaitUntil } from "../src/providers/registry.js";

describe("design provider routing", () => {
  it("detects Lanhu, Figma, and Mockplus URLs", () => {
    expect(detectProvider("https://lanhuapp.com/web/#/item/project/stage?pid=p")).toBe("lanhu");
    expect(detectProvider("https://www.figma.com/design/file-key/file?node-id=1-2")).toBe("figma");
    expect(detectProvider("https://app.mockplus.cn/app/app-key/design")).toBe("mockplus");
  });

  it("rejects explicit provider mismatches", () => {
    expect(() => assertProviderUrl("figma", "https://app.mockplus.cn/app/app-key/design")).toThrowError(/provider|平台/i);
  });

  it("recognizes only allowlisted provider API paths", () => {
    expect(isProviderNavigationApi("https://www.figma.com/api/file/file-key")).toBe(true);
    expect(isProviderNavigationApi("https://www.figma.com/api/figment-proxy/page")).toBe(true);
    expect(isProviderNavigationApi("https://app.mockplus.cn/api/project/app-key")).toBe(true);
    expect(isProviderNavigationApi("https://app.mockplus.cn/api/v1/app/info/app-key")).toBe(true);
    expect(isProviderNavigationApi("https://app.mockplus.cn/api/v1/app/module/app-key/design")).toBe(true);
    expect(isProviderNavigationApi("https://app.mockplus.cn/api/v1/user/info")).toBe(false);
    expect(isProviderNavigationApi("https://app.mockplus.cn/api/v1/app/auth/app-key")).toBe(false);
    expect(isProviderNavigationApi("https://www.figma.com/api/account/profile")).toBe(false);
    expect(isProviderNavigationApi("https://example.com/api/file/file-key")).toBe(false);
  });

  it("normalizes double-encoded Figma file names before navigation", () => {
    const normalized = normalizeProviderUrl("figma", "https://www.figma.com/design/file-key/%25E5%2592%2596%25E5%2595%25A1%25E5%258D%25B7?node-id=338-4885");
    expect(normalized.pathname).toContain("/%E5%92%96%E5%95%A1%E5%8D%B7");
    expect(normalized.toString()).toContain("node-id=338-4885");
  });

  it("uses commit navigation for Figma's long-lived editor document", () => {
    expect(navigationWaitUntil("figma")).toBe("commit");
    expect(navigationWaitUntil("mockplus")).toBe("domcontentloaded");
  });
});
