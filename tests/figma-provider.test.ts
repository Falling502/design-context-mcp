import { describe, expect, it } from "vitest";
import { extractFigmaSidebar } from "../src/providers/figma.js";

function page(apiResponses: any[] = []): any {
  return {
    url: "https://www.figma.com/design/file-123/Coffee?node-id=12-34",
    apiResponses,
  };
}

describe("Figma provider", () => {
  it("keeps a selected Canvas as a group and exposes hidden screen status without dropping it", () => {
    const loaded = page([{ json: { document: { children: [{ id: "0:1", type: "CANVAS", name: "Page 1", children: [
      { id: "1:2", type: "FRAME", name: "Hidden", visible: false },
      { id: "3:4", type: "FRAME", name: "Visible" },
    ] }] } } }]);
    loaded.url = "https://www.figma.com/design/file-123/Coffee?node-id=0-1";
    const sidebar = extractFigmaSidebar({ page: loaded, includeThumbnails: false });
    expect(sidebar.pages.map(p => p.id)).toEqual(["1:2", "3:4"]);
    expect(sidebar.pages[0]).toMatchObject({ visible: false });
    expect(sidebar.groups[0]).toMatchObject({ id: "0:1", pageIds: ["1:2", "3:4"] });
  });
  it("maps canvases to groups and their actual frames to selectable pages", () => {
    const result = extractFigmaSidebar({ page: page([{ url: "https://www.figma.com/api/file/file-123", status: 200, json: { document: { children: [
      { id: "0:0", name: "首页", type: "CANVAS", children: [
        { id: "12:34", name: "咖啡卷", type: "FRAME", absoluteBoundingBox: { width: 390, height: 844 } },
      ] },
    ] } } }]) });
    expect(result.project.id).toBe("file-123");
    expect(result.pages).toHaveLength(1);
    expect(result.groups[0]).toMatchObject({ id: "0:0", pageIds: ["12:34"] });
    expect(result.pages[0]).toMatchObject({ id: "12:34", name: "咖啡卷", selected: true, width: 390, height: 844, groupPath: ["首页"] });
    expect(result.pages[0].pageUrl).toContain("node-id=12-34");
  });

  it("associates official exports by exact node ID and includes a verified nested URL node", () => {
    const result = extractFigmaSidebar({ page: page([
      { json: { name: "File", document: { children: [
        { id: "0:1", name: "Page 1", type: "CANVAS", children: [
          { id: "1:2", name: "Home", type: "FRAME", children: [{ id: "3:4", name: "Nested", type: "INSTANCE" }] },
          { id: "9:9", name: "Empty", type: "SECTION" },
        ] },
      ] } } },
      { json: { nodes: { "12:34": { document: { id: "12:34", type: "INSTANCE", name: "Selected" } } } } },
      { json: { images: { "12:34": "https://s3-alpha.figma.com/selected.png", "1:2": null, "other": "https://s3-alpha.figma.com/other.png" } } },
    ]), includeEmptyGroups: false });
    expect(result.pages.map((item) => item.id)).toEqual(["1:2", "12:34"]);
    expect(result.pages[0].thumbnailUrl).toBeUndefined();
    expect(result.pages[1]).toMatchObject({ selected: true, thumbnailUrl: "https://s3-alpha.figma.com/selected.png" });
    expect(result.groups[0].children).toEqual([]);
    expect(result.warnings.join(" ")).toContain("自身导出图片");
  });

  it("does not substitute a file cover for missing node thumbnails or invent sidebar pages", () => {
    const result = extractFigmaSidebar({ page: page([{ url: "https://www.figma.com/api/files/file-123", status: 200, json: { meta: { name: "咖啡卷", thumbnail_url: "https://s3-alpha.figma.com/thumbnails/file.png" } } }]) });
    expect(result.pages).toEqual([]);
    expect(result.project.thumbnailUrl).toBe("https://s3-alpha.figma.com/thumbnails/file.png");
    expect(result.project.name).toBe("咖啡卷");
    expect(result.warnings.join(" ")).toContain("结构化");
  });

  it("keeps the first artboards inside sidebar groups without listing their implementation layers", () => {
    const result = extractFigmaSidebar({ page: page([{ json: { document: { children: [
      { id: "0:1", name: "Page 1", type: "CANVAS", children: [
        { id: "1:2", name: "Home", type: "FRAME" },
        { id: "2:3", name: "Components", type: "GROUP", children: [
          { id: "2:4", name: "Grouped screen", type: "FRAME", children: [{ id: "2:5", name: "Inner frame", type: "FRAME" }] },
        ] },
      ] },
    ] } } }]) });
    expect(result.pages.map((item) => item.id)).toEqual(["1:2", "2:4"]);
    expect(result.groups[0].children[0].pageIds).toEqual(["2:4"]);
  });
});
