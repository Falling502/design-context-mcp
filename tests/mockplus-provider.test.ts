import { describe, expect, it } from "vitest";
import { extractMockplusSidebar } from "../src/providers/mockplus.js";

function page(apiResponses: any[] = [], html = ""): any {
  return { url: "https://app.mockplus.cn/app/app-123/design", apiResponses, html };
}

describe("Mockplus provider", () => {
  it("reads the real v1 module payload and uses each page's original imageURL", () => {
    const result = extractMockplusSidebar({ page: page([
      { url: "https://app.mockplus.cn/api/v1/app/info/app-123", status: 200, json: { code: 0, payload: { _id: "app-123", name: "企业资讯", cover: "https://img02.mockplus.cn/project-cover.png" } } },
      { url: "https://app.mockplus.cn/api/v1/app/module/app-123/design", status: 200, json: { code: 0, payload: { pages: [
        { _id: "screen-a", type: "image", name: "搜索", imageURL: "https://img02.mockplus.cn/search.png", thumbURL: "", size: { width: 375, height: 812 } },
        { _id: "screen-b", type: "image", name: "线索", imageURL: "https://img02.mockplus.cn/leads.png", thumbURL: "https://img02.mockplus.cn/leads-thumb.png" },
      ], recycle: [{ _id: "deleted-page", imageURL: "https://img02.mockplus.cn/deleted.png" }] } } },
    ]) });
    expect(result.project.name).toBe("企业资讯");
    expect(result.pages).toHaveLength(2);
    expect(result.pages[0]).toMatchObject({ id: "screen-a", name: "搜索", thumbnailUrl: "https://img02.mockplus.cn/search.png", width: 375, height: 812 });
    expect(result.pages[1].thumbnailUrl).toBe("https://img02.mockplus.cn/leads-thumb.png");
    expect(result.warnings).toEqual([]);
  });

  it("maps screen data returned by the app endpoint", () => {
    const result = extractMockplusSidebar({ page: page([{ url: "https://app.mockplus.cn/api/app/app-123", status: 200, json: { data: { screens: [
      { id: "screen-a", name: "首页", thumbnailUrl: "https://cdn.mockplus.cn/a.png" },
      { id: "screen-b", title: "详情" },
    ] } } }]) });
    expect(result.project.id).toBe("app-123");
    expect(result.pages.map((item) => item.id)).toEqual(["screen-a", "screen-b"]);
    expect(result.pages[0].thumbnailUrl).toContain("cdn.mockplus.cn");
  });

  it("does not substitute the app entry for missing sidebar pages", () => {
    const result = extractMockplusSidebar({ page: page() });
    expect(result.pages).toEqual([]);
    expect(result.warnings.join(" ")).toContain("页面树未返回");
  });

  it("reads the visible page tree from the Mockplus editor DOM", () => {
    const html = [
      '<div id="interaction_target_node_home" class="mp-__tree-node-wrap"><div class="node-name node-name-home">首页</div></div>',
      '<div id="interaction_target_node_detail" class="mp-__tree-node-wrap"><div class="node-name node-name-detail">详情</div></div>',
    ].join("");
    const result = extractMockplusSidebar({ page: page([], html) });
    expect(result.pages.map((item) => item.id)).toEqual(["home", "detail"]);
    expect(result.pages[0].pageUrl).toContain("page_id=home");
    expect(result.warnings.join(" ")).toContain("未返回 2 个页面的真实缩略图");
  });
});
