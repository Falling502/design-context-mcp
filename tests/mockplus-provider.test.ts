import { describe, expect, it } from "vitest";
import { extractMockplusSidebar } from "../src/providers/mockplus.js";

function page(apiResponses: any[] = [], html = ""): any {
  return { url: "https://app.mockplus.cn/app/app-123/design", apiResponses, html };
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

  it("reads the visible page tree from the Mockplus editor DOM", () => {
    const html = [
      '<div id="interaction_target_node_home" class="mp-__tree-node-wrap"><div class="node-name node-name-home">首页</div></div>',
      '<div id="interaction_target_node_detail" class="mp-__tree-node-wrap"><div class="node-name node-name-detail">详情</div></div>',
    ].join("");
    const result = extractMockplusSidebar({ page: page([], html) });
    expect(result.pages.map((item) => item.id)).toEqual(["home", "detail"]);
    expect(result.pages[0].pageUrl).toContain("page_id=home");
    expect(result.warnings).toEqual([]);
  });
});
