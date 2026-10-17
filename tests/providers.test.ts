import { describe, expect, it } from "vitest";
import { detectProvider, assertProviderUrl, isProviderNavigationApi } from "../src/providers/registry.js";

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
    expect(isProviderNavigationApi("https://app.mockplus.cn/api/project/app-key")).toBe(true);
    expect(isProviderNavigationApi("https://www.figma.com/api/account/profile")).toBe(false);
    expect(isProviderNavigationApi("https://example.com/api/file/file-key")).toBe(false);
  });
});
