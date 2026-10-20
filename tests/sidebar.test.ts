import { describe, expect, it } from "vitest";
import { extractSidebar } from "../src/sidebar.js";

const pageUrl = "https://lanhuapp.com/web/#/item/project/stage?pid=project-1&tid=team-1&see=all";

const responses = [
  {
    url: "https://lanhuapp.com/api/project/project_sectors?project_id=project-1",
    status: 200,
    json: {
      code: "00000",
      data: { sectors: [{ id: "group-1", parent_id: "", name: "人工智能政策", order: 1, images: ["page-1"] }] },
    },
  },
  {
    url: "https://lanhuapp.com/api/project/images?project_id=project-1",
    status: 200,
    json: {
      code: "00000",
      data: { name: "企业主页", images: [{ id: "page-1", name: "10", url: "https://alipic.lanhuapp.com/10.png", width: 480, height: 270, latest_version: "version-1" }] },
    },
  },
  {
    url: "https://lanhuapp.com/api/project/multi_info?project_id=project-1&team_id=team-1",
    status: 200,
    json: { code: "00000", result: { id: "project-1", team_id: "team-1", name: "企业主页" } },
  },
];

describe("Lanhu sidebar extraction", () => {
  it("maps project sectors and images into the left sidebar model", () => {
    const result = extractSidebar({ pageUrl, responses });

    expect(result.project).toEqual({ id: "project-1", teamId: "team-1", name: "企业主页" });
    expect(result.groups[0].pageIds).toEqual(["page-1"]);
    expect(result.pages[0]).toMatchObject({
      id: "page-1",
      name: "10",
      groupId: "group-1",
      thumbnailUrl: "https://alipic.lanhuapp.com/10.png",
    });
    expect(result.pages[0].pageUrl).toContain("detailDetach");
  });

  it("preserves nested and empty groups, selection, and missing-page warnings", () => {
    const result = extractSidebar({
      pageUrl: "https://lanhuapp.com/web/#/item/project/stage?pid=project-1&tid=team-1&image_id=page-1",
      responses: [
        {
          url: "https://lanhuapp.com/api/project/project_sectors?project_id=project-1",
          status: 200,
          json: { data: { sectors: [
            { id: "parent", parent_id: "", name: "父分组", order: 1, images: [] },
            { id: "child", parent_id: "parent", name: "子分组", order: 1, images: ["page-1", "missing-page"] },
            { id: "empty", parent_id: "", name: "空分组", order: 2, images: [] },
          ] } },
        },
        {
          url: "https://lanhuapp.com/api/project/images?project_id=project-1",
          status: 200,
          json: { data: { images: [{ id: "page-1", name: "首页" }, { id: "page-2", name: "孤立页" }] } },
        },
        {
          url: "https://lanhuapp.com/api/project/multi_info?project_id=project-1",
          status: 200,
          json: { result: { id: "project-1", team_id: "team-1" } },
        },
      ],
    });

    expect(result.groups[0].children[0].name).toBe("子分组");
    expect(result.groups[1].pageIds).toEqual([]);
    expect(result.activePageId).toBe("page-1");
    expect(result.pages.find((page) => page.id === "page-1")?.selected).toBe(true);
    expect(result.pages.find((page) => page.id === "page-1")?.pageUrl).toContain("image_id=page-1");
    expect(result.pages.find((page) => page.id === "page-2")?.groupId).toBe("unassigned");
    expect(result.warnings.join(" ")).toContain("missing");
  });

  it("can omit thumbnails and empty groups", () => {
    const result = extractSidebar({ pageUrl, responses, includeThumbnails: false, includeEmptyGroups: false });
    expect(result.pages[0].thumbnailUrl).toBeUndefined();
    expect(result.groups.every((group) => group.pageIds.length > 0 || group.children.length > 0)).toBe(true);
  });
});
