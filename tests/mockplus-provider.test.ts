import { describe, expect, it } from "vitest";
import { extractMockplusSidebar } from "../src/providers/mockplus.js";

function page(apiResponses: any[] = []): any {
  return { url: "https://app.mockplus.cn/app/app-123/design", apiResponses };
}

describe("Mockplus provider", () => {
  it("maps screen data returned by the app endpoint", () => {
    const result = extractMockplusSidebar({ page: page([{ url: "https://app.mockplus.cn/api/app/app-123", status: 200, json: { data: { screens: [
      { id: "screen-a", name: "首页", thumbnailUrl: "https://cdn.mockplus.cn/a.png" },
      { id: "screen-b", title: "详情" },
    ] } } }]) });
    expect(result.project.id).toBe("app-123");
    expect(result.pages.map((item) => item.id)).toEqual(["screen-a", "screen-b"]);
    expect(result.pages[0].thumbnailUrl).toContain("cdn.mockplus.cn");
  });

  it("returns an app fallback and warning when structure is unavailable", () => {
    const result = extractMockplusSidebar({ page: page() });
    expect(result.pages[0].id).toBe("app-123");
    expect(result.warnings.join(" ")).toContain("结构化");
  });
});
